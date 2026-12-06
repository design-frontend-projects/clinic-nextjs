import { createClient, type User } from "@supabase/supabase-js";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { getSupabaseEnv } from "@/lib/supabase/env";
import { generateTempPassword } from "@/lib/user-creation";
import { routing } from "@/i18n/routing";

/**
 * Account-creation + credential-delivery helpers built on Supabase Auth admin.
 *
 * New users are created directly via `auth.admin.createUser` with their email
 * pre-confirmed and a generated **temporary password** that the caller surfaces
 * to the inviting admin (no dependency on Supabase SMTP). Existing users can be
 * (re-)sent a recovery link via `auth.resetPasswordForEmail`.
 *
 * IMPORTANT: the DB has an active `on_auth_user_created` trigger that syncs
 * `clinic_core.users` and inserts a `public.profiles` row (`tenant_id` is left
 * NULL for isolated schema-per-tenant clinics whose UUIDs are not in
 * `public.clinics`, and populated for legacy shared-schema clinics). Callers
 * must (a) UPSERT the operational profile in `getTenantDb(schemaName).profiles`
 * keyed on `auth_user_id` and (b) roll back via `rollbackAuthUser(userId,
 * schemaName)` so tenant-schema, `clinic_core.users`, `public.profiles`, and
 * `auth.users` rows are all cleaned up on failure.
 */

export interface AccountMetadata {
  full_name?: string | null;
  role?: string | null;
  tenant_id?: string | null;
}

/** Base site URL used to build absolute email redirect targets. */
function getSiteUrl(): string {
  // Dynamic lookup prevents Webpack DefinePlugin from statically inlining ""
  // when NEXT_PUBLIC_SITE_URL is supplied only at runtime (e.g. Coolify).
  const publicKey = "NEXT_PUBLIC_SITE_URL";
  const runtimeUrl =
    process.env[publicKey]?.trim() ||
    process.env["SITE_URL"]?.trim() ||
    process.env.NEXT_PUBLIC_SITE_URL?.trim();

  return runtimeUrl ? runtimeUrl.replace(/\/$/, "") : "http://localhost:4000";
}

/**
 * Absolute URL the recovery email should return the user to. Routes the Supabase
 * auth code through the existing `/auth/callback` handler, which then forwards to
 * the localized set-password screen (`(auth)/reset-password`).
 */
function buildRedirectTo(locale: string = routing.defaultLocale): string {
  const next = `/${locale}/reset-password`;
  return `${getSiteUrl()}/auth/callback?next=${encodeURIComponent(next)}`;
}

/** Anon client for public auth flows (no cookies needed for email dispatch). */
function createAnonClient() {
  const { url, anonKey } = getSupabaseEnv();
  return createClient(
    url,
    anonKey,
    { auth: { autoRefreshToken: false, persistSession: false } },
  );
}

function formatAdminCreateUserError(
  error: { message?: string; status?: number; code?: string } | null,
): Error {
  const rawMessage = typeof error?.message === "string" ? error.message.trim() : "";
  const isOpaque =
    !rawMessage || rawMessage === "{}" || rawMessage === "[object Object]";
  const lowerMsg = rawMessage.toLowerCase();

  console.error("[invitations] Supabase admin.createUser failed:", {
    status: error?.status,
    code: error?.code,
    message: rawMessage || undefined,
  });

  if (
    error?.code === "email_exists" ||
    lowerMsg.includes("already been registered") ||
    lowerMsg.includes("already exists") ||
    lowerMsg.includes("duplicate")
  ) {
    return new Error(
      "An account with this email already exists. Please sign in or track your existing request.",
    );
  }

  if (
    lowerMsg.includes("user not allowed") ||
    error?.status === 401 ||
    error?.status === 403
  ) {
    return new Error(
      `Supabase Auth admin rejected user creation (${rawMessage || "unauthorized"}). Verify that SUPABASE_SERVICE_ROLE_KEY is set to your project's service_role or sb_secret_ key (not the anon/publishable key).`,
    );
  }

  if (
    isOpaque ||
    error?.code === "unexpected_failure" ||
    (typeof error?.status === "number" && error.status >= 500)
  ) {
    return new Error(
      "Unable to create your account right now due to an authentication service error. Please try again.",
    );
  }

  return new Error(rawMessage);
}

/**
 * Create a confirmed Supabase auth user with a generated temporary password.
 * Returns the created user plus the plaintext temp password so the caller can
 * display it to the inviting admin. Throws on failure (also surfaces Supabase's
 * own "email already registered" as a fallback duplicate guard) so callers can
 * run their `rollbackAuthUser` cleanup.
 */
export async function createUserAccount({
  email,
  metadata,
}: {
  email: string;
  metadata: AccountMetadata;
}): Promise<{ user: User; tempPassword: string }> {
  const supabaseAdmin = createSupabaseServerClient();
  const tempPassword = generateTempPassword();

  const { data, error } = await supabaseAdmin.auth.admin.createUser({
    email,
    password: tempPassword,
    email_confirm: true,
    user_metadata: { ...metadata },
  });

  if (error || !data.user) {
    throw formatAdminCreateUserError(error);
  }

  return { user: data.user, tempPassword };
}

/**
 * Create a Supabase auth user with a user-chosen password (self-service account
 * request flow). Email is pre-confirmed so the user can sign in as soon as the
 * platform `app_owner` approves the tenant request; access remains gated by the
 * clinic/profile/subscription status in Postgres.
 */
export async function createUserAccountWithPassword({
  email,
  password,
  metadata,
}: {
  email: string;
  password: string;
  metadata: AccountMetadata;
}): Promise<{ user: User }> {
  const supabaseAdmin = createSupabaseServerClient();

  const { data, error } = await supabaseAdmin.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
    user_metadata: { ...metadata },
  });

  if (error || !data.user) {
    throw formatAdminCreateUserError(error);
  }

  return { user: data.user };
}

/** Low-level rollback: delete the auth user only. */
export async function deleteAuthUser(userId: string): Promise<void> {
  const supabaseAdmin = createSupabaseServerClient();
  await supabaseAdmin.auth.admin.deleteUser(userId);
}

/**
 * Full rollback for a failed creation: removes any orphaned profile row in the
 * isolated tenant schema (when `schemaName` is provided), `clinic_core.users`,
 * `public.profiles`, and finally the auth user, avoiding orphaned records.
 */
export async function rollbackAuthUser(
  userId: string,
  schemaName?: string | null,
): Promise<void> {
  if (schemaName) {
    try {
      const { getTenantDb } = await import("@/lib/db/tenant-context");
      await getTenantDb(schemaName).profiles.deleteMany({
        where: { auth_user_id: userId },
      });
    } catch (error) {
      console.error(
        "Failed to clean up orphaned tenant profile during rollback:",
        error,
      );
    }
  }
  try {
    const { prismaCore } = await import("@/lib/db/core-prisma");
    await prismaCore.users.deleteMany({ where: { auth_user_id: userId } });
  } catch (error) {
    console.error("Failed to clean up orphaned core user during rollback:", error);
  }
  try {
    const { prisma } = await import("@/lib/prisma");
    await prisma.profiles.deleteMany({ where: { auth_user_id: userId } });
  } catch (error) {
    console.error("Failed to clean up orphaned profile during rollback:", error);
  }
  await deleteAuthUser(userId);
}

/**
 * (Re-)send a set-password / recovery link to an existing user via Supabase's
 * email system. Used by app-owner "email this user" and invite re-sends.
 */
export async function sendSetPasswordLink({
  email,
  locale,
}: {
  email: string;
  locale?: string;
}): Promise<void> {
  const supabase = createAnonClient();
  const { error } = await supabase.auth.resetPasswordForEmail(email, {
    redirectTo: buildRedirectTo(locale),
  });
  if (error) {
    throw new Error(error.message || "Failed to send set-password link");
  }
}
