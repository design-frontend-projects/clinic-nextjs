"use server";

import { createServerClient } from "@supabase/ssr";
import { cookies } from "next/headers";
import * as z from "zod";
import { prismaCore } from "@/lib/db/core-prisma";
import { getSupabaseSession, getTenantInfo } from "@/lib/auth";
import { isSecureCookieContext } from "@/lib/cookie-options";
import { getSupabaseEnv } from "@/lib/supabase/env";
import { roleHomePath, DEFAULT_HOME_PATH } from "@/lib/role-routes";
import { canRunClinicOnboarding } from "@/lib/role-resolution";
import { createUserAccountWithPassword, rollbackAuthUser } from "@/lib/invitations";
import { submitTenantRegistration } from "@/lib/provisioning/registration-service";
import { checkTenantOwnerEmailInCore } from "@/lib/provisioning/tenant-existence";
import {
  checkRequestStatusSchema,
  tenantRequestSchema,
  type CheckRequestStatusData,
  type CheckTenantEmailAvailabilityResult,
  type CompleteSignInResult,
  type RequestTenantAccountResult,
  type TenantRequestFormData,
  type TenantRequestStatusResult,
} from "@/types/tenant-request.types";

async function setOnboardingCookieIfEligible(
  tenant: Awaited<ReturnType<typeof getTenantInfo>>,
): Promise<void> {
  if (!tenant) return;

  const skipsOnboarding = !canRunClinicOnboarding(tenant.role);
  if (!skipsOnboarding) {
    if (!tenant.clinicId) return;
    if (tenant.is_owner && !tenant.is_profile_completed) return;
  }

  const cookieStore = await cookies();
  const secure = await isSecureCookieContext();
  cookieStore.set("onboarding_complete", "1", {
    httpOnly: true,
    secure,
    path: "/",
    sameSite: "lax",
  });
}

async function clearSessionCookies(): Promise<void> {
  const cookieStore = await cookies();
  cookieStore.delete("onboarding_complete");
  cookieStore.delete("active_clinic_id");
  cookieStore.delete("active_branch_id");
}

async function signOutServerSession(): Promise<void> {
  try {
    const cookieStore = await cookies();
    const { url, anonKey } = getSupabaseEnv();
    const supabase = createServerClient(url, anonKey, {
      cookies: {
        getAll() {
          return cookieStore.getAll();
        },
        setAll(cookiesToSet) {
          try {
            cookiesToSet.forEach(({ name, value, options }) => {
              cookieStore.set(name, value, options);
            });
          } catch {
            // Ignored in Server Action
          }
        },
      },
    });
    await supabase.auth.signOut();
  } catch (error) {
    console.error("[auth] signOutServerSession failed:", error);
  }
}

async function resolveFallbackRedirectPath(): Promise<string> {
  try {
    const session = await getSupabaseSession();
    const roles = session?.user?.app_metadata?.roles as string[] | undefined;
    const jwtRole = roles?.find((r) => roleHomePath(r) !== DEFAULT_HOME_PATH);
    return jwtRole ? roleHomePath(jwtRole) : DEFAULT_HOME_PATH;
  } catch (error) {
    console.error(
      "[auth] getPostSignInRedirect: getSupabaseSession fallback failed:",
      error,
    );
    return DEFAULT_HOME_PATH;
  }
}

/**
 * Single post-sign-in server action combining tenant access verification
 * (account/clinic status, payment status, subscription dates + grace period),
 * onboarding cookie sync, and authoritative role-based landing route
 * resolution in ONE `getTenantInfo()` round-trip.
 */
export async function completeSignIn(): Promise<CompleteSignInResult> {
  try {
    const tenant = await getTenantInfo();
    if (tenant) {
      if (tenant.access && !tenant.access.allowed) {
        await signOutServerSession();
        await clearSessionCookies();
        return { blocked: true, access: tenant.access };
      }

      await setOnboardingCookieIfEligible(tenant);
      return { blocked: false, redirectPath: roleHomePath(tenant.role) };
    }
  } catch (error) {
    console.error(
      "[auth] completeSignIn: getTenantInfo failed, falling back to JWT role:",
      error,
    );
  }

  return { blocked: false, redirectPath: await resolveFallbackRedirectPath() };
}

/**
 * Clear tenant/onboarding cookies on explicit sign-out so a subsequent user on
 * the same browser never inherits the previous user's clinic/branch/onboarding
 * state.
 */
export async function clearSignOutCookies(): Promise<void> {
  try {
    await clearSessionCookies();
  } catch (error) {
    console.error("[auth] clearSignOutCookies failed:", error);
  }
}

/**
 * After a successful sign-in, mark onboarding as complete for users who
 * already belong to a clinic.
 */
export async function syncOnboardingCookie() {
  try {
    const tenant = await getTenantInfo();
    if (tenant?.access && !tenant.access.allowed) {
      return;
    }
    await setOnboardingCookieIfEligible(tenant);
  } catch (error) {
    console.error("[auth] syncOnboardingCookie failed:", error);
  }
}

/**
 * Resolve the dashboard landing path for the just-signed-in user from their
 * authoritative `profiles.role`.
 */
export async function getPostSignInRedirect(): Promise<string> {
  try {
    const tenant = await getTenantInfo();
    if (tenant) {
      return roleHomePath(tenant.role);
    }
  } catch (error) {
    console.error(
      "[auth] getPostSignInRedirect: getTenantInfo failed, falling back to JWT role:",
      error,
    );
  }

  return resolveFallbackRedirectPath();
}

function mapZodFieldErrors(
  issues: z.ZodIssue[],
): Partial<Record<keyof TenantRequestFormData, string>> {
  const fieldErrors: Partial<Record<keyof TenantRequestFormData, string>> = {};
  for (const issue of issues) {
    const field = issue.path[0];
    if (typeof field === "string" && !(field in fieldErrors)) {
      fieldErrors[field as keyof TenantRequestFormData] = issue.message;
    }
  }
  return fieldErrors;
}

function sanitizeActionErrorMessage(raw: unknown, fallback: string): string {
  if (raw instanceof Error) {
    const msg = raw.message.trim();
    if (msg && msg !== "{}" && msg !== "[object Object]") {
      return msg;
    }
  }
  return fallback;
}

/**
 * Read-only availability check against `clinic_core` used on `/sign-up`
 * email blur. Never exposes clinic names or request references.
 */
export async function checkTenantEmailAvailabilityAction(
  email: string,
): Promise<CheckTenantEmailAvailabilityResult> {
  try {
    const parsed = z
      .string()
      .trim()
      .email("Please enter a valid email address")
      .max(254, "Email address must be 254 characters or fewer")
      .safeParse(email);
    if (!parsed.success) {
      return {
        available: null,
        error: parsed.error.issues[0]?.message || "Please enter a valid email address",
      };
    }

    const res = await checkTenantOwnerEmailInCore(parsed.data, {
      cleanupOrphan: false,
    });
    if (res.exists) {
      return {
        available: false,
        conflictCode: res.conflictCode,
        message: res.message,
      };
    }
    return { available: true };
  } catch (error) {
    console.error("[auth] checkTenantEmailAvailabilityAction error:", error);
    return {
      available: null,
      error: "Unable to verify email availability right now.",
    };
  }
}

/**
 * Submit a new self-service tenant account request backed by `clinic_core`.
 * Checks owner email existence in `clinic_core` (auto-cleaning verified
 * orphaned `clinic_core.users` rows), creates the Supabase Auth user with the
 * applicant's password, provisions the unprovisioned tenant + registration +
 * `pending_approval` subscription in `clinic_core`, and notifies platform
 * administrators.
 */
export async function requestTenantAccountAction(
  data: TenantRequestFormData,
): Promise<RequestTenantAccountResult> {
  try {
    const parsed = tenantRequestSchema.safeParse(data);
    if (!parsed.success) {
      return {
        error: parsed.error.issues[0]?.message || "Validation error",
        fieldErrors: mapZodFieldErrors(parsed.error.issues),
      };
    }
    const input = parsed.data;
    const normalizedEmail = input.email.trim().toLowerCase();

    const [emailCheck, plan, specialty, country, currency] = await Promise.all([
      checkTenantOwnerEmailInCore(normalizedEmail, { cleanupOrphan: true }),
      prismaCore.subscription_plans.findFirst({
        where: {
          id: input.planId,
          status: "active",
          is_public: true,
          deleted_at: null,
        },
        select: { id: true },
      }),
      prismaCore.specialties.findFirst({
        where: { id: input.specialtyId, is_active: true },
        select: { id: true },
      }),
      prismaCore.countries.findFirst({
        where: { id: input.countryId, is_active: true, deleted_at: null },
        select: { id: true },
      }),
      prismaCore.currencies.findFirst({
        where: { id: input.currencyId, is_active: true, deleted_at: null },
        select: { id: true },
      }),
    ]);

    if (emailCheck.exists) {
      return {
        error: emailCheck.message,
        fieldErrors: { email: emailCheck.message },
        conflictCode: emailCheck.conflictCode,
      };
    }

    if (!plan) {
      const msg = "Selected subscription plan is not available.";
      return { error: msg, fieldErrors: { planId: msg } };
    }

    if (!specialty) {
      const msg = "Selected clinic specialty is not available.";
      return { error: msg, fieldErrors: { specialtyId: msg } };
    }

    if (!country) {
      const msg = "Selected country is not available.";
      return { error: msg, fieldErrors: { countryId: msg } };
    }

    if (!currency) {
      const msg = "Selected currency is not available.";
      return { error: msg, fieldErrors: { currencyId: msg } };
    }

    let authUserId: string;
    try {
      const created = await createUserAccountWithPassword({
        email: normalizedEmail,
        password: input.password,
        metadata: { full_name: input.fullName, role: "owner" },
      });
      authUserId = created.user.id;
    } catch (error) {
      const message = sanitizeActionErrorMessage(
        error,
        "Failed to create account request.",
      );
      const isDuplicate = message.toLowerCase().includes("already exists");
      return isDuplicate
        ? {
            error: message,
            fieldErrors: { email: message },
            conflictCode: "active_account",
          }
        : { error: message };
    }

    try {
      const result = await submitTenantRegistration({
        authUserId,
        ownerEmail: normalizedEmail,
        ownerName: input.fullName,
        ownerPhone: input.phone,
        clinicName: input.clinicName,
        registrationNumber: input.registrationNumber || null,
        clinicEmail: input.clinicEmail || null,
        clinicPhone: input.clinicPhone || null,
        countryId: input.countryId,
        currencyId: input.currencyId,
        requestedPlanId: input.planId,
        specialtyId: input.specialtyId,
      });

      return {
        success: true,
        tenantCode: result.tenantCode,
        requestRef: result.requestRef,
        clinicName: input.clinicName,
        email: normalizedEmail,
        subscription: result.subscription,
        profile: result.profile,
      };
    } catch (error) {
      console.error("Tenant request transaction failed, rolling back:", error);
      try {
        await rollbackAuthUser(authUserId);
      } catch (rollbackError) {
        console.error(
          `Rollback failed — orphan auth user ${authUserId}:`,
          rollbackError,
        );
      }
      return {
        error: "Failed to submit account request. Please try again.",
      };
    }
  } catch (error) {
    if (error instanceof z.ZodError) {
      return {
        error: error.issues[0]?.message || "Validation error",
        fieldErrors: mapZodFieldErrors(error.issues),
      };
    }
    console.error("Request tenant account error:", error);
    return {
      error: "An unexpected error occurred while submitting your request.",
    };
  }
}

/**
 * Public status lookup by reference number + owner email backed by `clinic_core`.
 * Requires both fields to match so external callers cannot enumerate tenants.
 */
export async function checkTenantRequestStatusAction(
  data: CheckRequestStatusData,
): Promise<TenantRequestStatusResult> {
  try {
    const parsed = checkRequestStatusSchema.safeParse(data);
    if (!parsed.success) {
      return { error: parsed.error.issues[0]?.message || "Invalid input" };
    }

    const normalizedRef = parsed.data.requestRef.trim().toUpperCase();
    const normalizedEmail = parsed.data.email.trim().toLowerCase();

    const registration = await prismaCore.tenant_registrations.findFirst({
      where: {
        request_ref: { equals: normalizedRef, mode: "insensitive" },
      },
      include: {
        requested_plan: { select: { name: true } },
        tenant: {
          select: {
            tenant_name: true,
            status: true,
            owner: { select: { email: true } },
            subscription: {
              select: {
                payment_status: true,
                start_date: true,
                end_date: true,
                plan: { select: { name: true } },
              },
            },
            billing_invoices: {
              orderBy: { issue_date: "desc" },
              take: 1,
              select: {
                invoice_number: true,
                status: true,
                total_amount: true,
                amount_paid: true,
                currency: true,
                due_date: true,
                paid_at: true,
              },
            },
          },
        },
      },
    });

    const applicantEmail = registration?.applicant_email?.trim().toLowerCase();
    const ownerEmail = registration?.tenant?.owner?.email?.trim().toLowerCase();
    const emailMatches =
      Boolean(registration) &&
      (applicantEmail === normalizedEmail || ownerEmail === normalizedEmail);

    if (!registration || !emailMatches) {
      return {
        error:
          "No matching request found for that reference number and email.",
      };
    }

    const subscription = registration.tenant.subscription;
    const rawInvoice = registration.tenant.billing_invoices[0] ?? null;

    return {
      success: true,
      request: {
        requestRef: registration.request_ref,
        clinicName: registration.clinic_name || registration.tenant.tenant_name,
        status: registration.tenant.status,
        planName:
          subscription?.plan?.name ?? registration.requested_plan?.name ?? null,
        submittedAt: registration.created_at.toISOString(),
        reviewedAt: registration.reviewed_at?.toISOString() ?? null,
        rejectionReason: registration.rejection_reason ?? null,
        paymentStatus: subscription?.payment_status ?? null,
        startDate: subscription?.start_date?.toISOString() ?? null,
        endDate: subscription?.end_date?.toISOString() ?? null,
        latestInvoice: rawInvoice
          ? {
              invoiceNumber: rawInvoice.invoice_number,
              status: String(rawInvoice.status),
              totalAmount: Number(rawInvoice.total_amount),
              amountPaid: Number(rawInvoice.amount_paid),
              currency: rawInvoice.currency,
              dueDate: rawInvoice.due_date.toISOString(),
              paidAt: rawInvoice.paid_at?.toISOString() ?? null,
            }
          : null,
      },
    };
  } catch (error) {
    console.error("checkTenantRequestStatusAction error:", error);
    return { error: "Unable to check request status right now." };
  }
}
