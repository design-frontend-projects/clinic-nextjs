"use server";

import { Prisma } from "@prisma/client";
import { z } from "zod";
import { prismaCore } from "@/lib/db/core-prisma";
import {
  getTenantDb,
  runWithTenantSchema,
  syncCoreTenantMembership,
  type TenantDbClient,
} from "@/lib/db/tenant-context";
import { requireTenantInfo } from "@/lib/auth";
import { requirePermission } from "@/lib/permissions";
import { revalidatePath } from "next/cache";
import {
  profileSchema,
  doctorAvailabilitySchema,
  invitableRoleEnum,
  isBranchLockedRole,
  isMultiBranchRole,
  rolesForPersonnelPage,
  type Profile,
  type DoctorAvailabilityInput,
  type DoctorBranchAssignment,
  type CreateAccountResult,
} from "@/types/clinic.types";
import { createUserAccount, rollbackAuthUser } from "@/lib/invitations";
import {
  findClinicDuplicate,
  duplicateMessage,
  findRbacRoleForProfileRole,
} from "@/lib/user-creation";
import { rbacService } from "@/features/rbac/services/rbac.service";

function formatPersonnelError(error: unknown, fallback: string): string {
  if (error instanceof z.ZodError) {
    return error.issues[0]?.message || fallback;
  }
  if (error instanceof Prisma.PrismaClientKnownRequestError) {
    if (error.code === "P2002") {
      return "A record with these details already exists.";
    }
    if (error.code === "P2003") {
      return "This profile cannot be deleted because it is linked to existing clinic records. Set its status to inactive or blocked instead.";
    }
    if (error.code === "P2025") {
      return "Profile not found in this clinic.";
    }
  }
  if (error instanceof Error && error.message.trim().length > 0) {
    return error.message;
  }
  return fallback;
}

const personnelInclude = {
  branches: { select: { id: true, name: true } },
  // Multi-clinic/branch assignments (doctors) so the edit form can preload
  // the current clinic/branch set.
  profile_branches: {
    select: { clinic_id: true, branch_id: true, is_primary: true },
  },
} as const;

export async function getPersonnel(page: "doctor" | "staff") {
  const tenant = await requireTenantInfo();
  const db = getTenantDb(tenant.schemaName);

  return db.profiles.findMany({
    where: {
      tenant_id: tenant.clinicId,
      role: { in: [...rolesForPersonnelPage(page)] },
    },
    include: personnelInclude,
    orderBy: { created_at: "desc" },
  });
}

/**
 * Consolidated loader for the `/admin/staff` and `/admin/doctors` pages.
 * Fetches tenant info, personnel rows, owner clinics, clinics+branches,
 * clinic branches, and (for doctors) specialties in a single Server Action
 * round-trip instead of fanning out 5-6 parallel actions on mount.
 */
export async function getPersonnelPageData(page: "doctor" | "staff") {
  const tenant = await requireTenantInfo();
  const db = getTenantDb(tenant.schemaName);

  const currentClinic = await db.clinics.findUnique({
    where: { id: tenant.clinicId },
    select: { auth_user_id: true },
  });
  const ownerAuthId =
    currentClinic?.auth_user_id ?? (tenant.is_owner ? tenant.auth_user_id : null);
  const ownerClinicWhere = ownerAuthId
    ? { auth_user_id: ownerAuthId }
    : { id: tenant.clinicId };

  const [
    personnel,
    ownerClinics,
    ownerClinicsWithBranchesRaw,
    branchLinks,
    specialties,
  ] = await Promise.all([
    db.profiles.findMany({
      where: {
        tenant_id: tenant.clinicId,
        role: { in: [...rolesForPersonnelPage(page)] },
      },
      include: personnelInclude,
      orderBy: { created_at: "desc" },
    }),
    db.clinics.findMany({
      where: ownerClinicWhere,
      select: { id: true, name: true, is_primary: true },
      orderBy: [{ is_primary: "desc" }, { created_at: "asc" }],
    }),
    db.clinics.findMany({
      where: ownerClinicWhere,
      select: {
        id: true,
        name: true,
        is_primary: true,
        clinic_branches: {
          where: { branches: { status: "active" as const } },
          select: {
            is_primary: true,
            branches: { select: { id: true, name: true, address: true } },
          },
          orderBy: [{ is_primary: "desc" }, { created_at: "asc" }],
        },
      },
      orderBy: [{ is_primary: "desc" }, { created_at: "asc" }],
    }),
    db.clinic_branches.findMany({
      where: { clinic_id: tenant.clinicId },
      include: { branches: true },
      orderBy: [{ is_primary: "desc" }, { created_at: "asc" }],
    }),
    page === "doctor"
      ? prismaCore.specialties.findMany({
          where: { is_active: true },
          select: { id: true, name: true, name_ar: true, diagram_key: true },
          orderBy: [{ display_order: "asc" }, { name: "asc" }],
        })
      : Promise.resolve([]),
  ]);

  return {
    tenant,
    personnel,
    ownerClinics,
    ownerClinicsWithBranches: ownerClinicsWithBranchesRaw.map((c) => ({
      id: c.id,
      name: c.name,
      is_primary: c.is_primary,
      branches: c.clinic_branches.map((cb) => cb.branches),
    })),
    branches: branchLinks.map((link) => ({
      id: link.branches.id,
      clinic_id: tenant.clinicId,
      name: link.branches.name,
      address: link.branches.address,
      phone: link.branches.phone,
      status: link.branches.status,
      is_primary: link.is_primary,
      created_at: link.branches.created_at,
    })),
    specialties,
  };
}

/**
 * Ensure the assigned branch exists and belongs to the acting tenant's clinic.
 * Prevents cross-tenant branch assignment via forged form payloads. `requireActive`
 * is enforced only when the branch is newly assigned/changed, so editing an
 * unrelated field on a profile whose branch was later deactivated still works.
 */
async function assertBranchInClinic(
  db: TenantDbClient,
  branchId: string,
  clinicId: string,
  requireActive = true,
) {
  const link = await db.clinic_branches.findFirst({
    where: {
      branch_id: branchId,
      clinic_id: clinicId,
      ...(requireActive && { branches: { status: "active" } }),
    },
    select: { id: true },
  });
  if (!link) {
    throw new Error("The selected branch does not belong to this clinic");
  }
}

/**
 * Resolve the set of clinics owned by the same owner as the acting clinic.
 * Multi-branch assignments may only span these clinics — never another owner's.
 */
async function getOwnerClinicIds(
  db: TenantDbClient,
  clinicId: string,
): Promise<Set<string>> {
  const current = await db.clinics.findUnique({
    where: { id: clinicId },
    select: { auth_user_id: true },
  });
  const ownerAuthId = current?.auth_user_id ?? null;
  if (!ownerAuthId) return new Set([clinicId]);

  const clinics = await db.clinics.findMany({
    where: { auth_user_id: ownerAuthId },
    select: { id: true },
  });
  return new Set(clinics.map((c) => c.id));
}

interface DoctorPlan {
  rows: { clinic_id: string; branch_id: string; is_primary: boolean }[];
  homeClinicId: string;
  homeBranchId: string;
}

/**
 * Validate doctor (clinic, branch) assignments against the owner's clinics and
 * their active branches, and pick the home/primary branch. Returns the rows to
 * persist into `profile_branches` plus the home clinic/branch to stamp onto the
 * profile (so single-clinic code paths and the first-login default keep working).
 */
async function resolveDoctorAssignments(
  db: TenantDbClient,
  assignments: DoctorBranchAssignment[] | undefined,
  primaryBranchId: string | null | undefined,
  ownerClinicIds: Set<string>,
): Promise<DoctorPlan> {
  if (!assignments || assignments.length === 0) {
    throw new Error("Select at least one clinic and branch for this doctor");
  }

  // Dedupe by (clinic_id, branch_id) — shared physical branches may appear under
  // multiple clinics (DB unique key is (profile_id, clinic_id, branch_id)).
  const byPair = new Map<string, { clinic_id: string; branch_id: string }>();
  for (const a of assignments) {
    if (!ownerClinicIds.has(a.clinic_id)) {
      throw new Error("A selected clinic is not available to you");
    }
    byPair.set(`${a.clinic_id}:${a.branch_id}`, {
      clinic_id: a.clinic_id,
      branch_id: a.branch_id,
    });
  }

  // Every (clinic, branch) pair must be linked in clinic_branches with an active branch.
  const pairs = [...byPair.values()];
  const uniqueClinicIds = Array.from(new Set(pairs.map((p) => p.clinic_id)));
  const uniqueBranchIds = Array.from(new Set(pairs.map((p) => p.branch_id)));

  const validLinks = await db.clinic_branches.findMany({
    where: {
      clinic_id: { in: uniqueClinicIds },
      branch_id: { in: uniqueBranchIds },
      branches: { status: "active" },
    },
    select: { clinic_id: true, branch_id: true },
  });
  const validPairKeys = new Set(
    validLinks.map((l) => `${l.clinic_id}:${l.branch_id}`),
  );
  for (const key of byPair.keys()) {
    if (!validPairKeys.has(key)) {
      throw new Error("A selected branch does not belong to its clinic");
    }
  }

  // Primary must be one of the assigned pairs; otherwise default to the first.
  const primaryPair =
    (primaryBranchId
      ? pairs.find((p) => p.branch_id === primaryBranchId)
      : undefined) ?? pairs[0];

  const rows = pairs.map((p) => ({
    clinic_id: p.clinic_id,
    branch_id: p.branch_id,
    is_primary:
      p.clinic_id === primaryPair.clinic_id &&
      p.branch_id === primaryPair.branch_id,
  }));

  return {
    rows,
    homeClinicId: primaryPair.clinic_id,
    homeBranchId: primaryPair.branch_id,
  };
}

/**
 * Grant the tenant's "Doctor" RBAC role in every assigned clinic, so the doctor
 * has their permissions in whichever clinic they switch to. `assignUserRoles`
 * uses set-semantics scoped per clinic, so this is idempotent per clinic.
 * Clinics without a matching seeded role are skipped (permissions can be granted
 * later from the RBAC settings screens).
 */
async function syncDoctorRoles(
  schemaName: string | null | undefined,
  profileId: string,
  clinicIds: string[],
  actor: { id: string; email: string },
) {
  await runWithTenantSchema(schemaName, async () => {
    for (const clinicId of clinicIds) {
      const tenantRoles = await rbacService.getRoles(clinicId);
      const rbacRole = findRbacRoleForProfileRole(tenantRoles, "doctor");
      if (rbacRole) {
        await rbacService.assignUserRoles(
          clinicId,
          { profileId, roleIds: [rbacRole.id] },
          actor,
        );
      }
    }
  });
}

/**
 * Create (invite) or update a doctor/staff profile.
 *
 * New records: block duplicates (email/phone within the clinic), create a
 * confirmed Supabase auth user with a temp password, upsert the profile (the
 * `on_auth_user_created` trigger pre-creates the row), and assign the tenant
 * RBAC role matching the selected profile role (skipped when the tenant has no
 * matching role, e.g. RBAC seeding was skipped). Returns the temp password to
 * surface to the inviting admin/owner.
 *
 * Doctors are multi-clinic/multi-branch: the payload carries `assignments`
 * (clinic+branch pairs) and `primary_branch_id`. Their home clinic/branch is
 * stamped onto the profile from the primary, `profile_branches` records the full
 * set, and the RBAC role is granted in every assigned clinic.
 */
function resolveAvailabilityPayload(validatedData: Profile) {
  const availableFrom = validatedData.available_from || "09:00";
  const availableTo = validatedData.available_to || "17:00";
  const slotDurationMinutes =
    validatedData.slot_duration_minutes === 15 ? 15 : 30;
  const availableDays =
    validatedData.available_days && validatedData.available_days.length > 0
      ? Array.from(new Set(validatedData.available_days)).sort((a, b) => a - b)
      : [0, 1, 2, 3, 4];

  return {
    available_from: availableFrom,
    available_to: availableTo,
    slot_duration_minutes: slotDurationMinutes,
    available_days: availableDays,
  };
}

function revalidatePersonnelAndBookingPaths(): void {
  revalidatePath("/admin/doctors");
  revalidatePath("/admin/staff");
  revalidatePath("/booking");
  revalidatePath("/staff/booking");
}

export async function upsertPersonnel(
  data: Profile,
): Promise<CreateAccountResult | { success: true }> {
  try {
    const tenant = await requireTenantInfo();
  const db = getTenantDb(tenant.schemaName);
    await requirePermission("settings.users.manage");
    const validatedData = profileSchema.parse(data);

    const isNewRecord = !validatedData.id;
    const actor = {
      id: tenant.profileId,
      email: tenant.email || "system@clinicpro.com",
    };

    if (!isNewRecord) {
      // Scope the target profile to the acting tenant — never trust the id from
      // the client payload (prevents cross-tenant profile takeover).
      const existing = await db.profiles.findFirst({
        where: { id: validatedData.id, tenant_id: tenant.clinicId },
        select: { id: true, branch_id: true, role: true },
      });
      if (!existing) {
        return { error: "Profile not found in this clinic" };
      }

      // Doctor edit: replace the (clinic, branch) assignment set + schedule.
      if (isMultiBranchRole(existing.role) && validatedData.assignments) {
        const ownerClinicIds = await getOwnerClinicIds(db, tenant.clinicId);
        const plan = await resolveDoctorAssignments(
          db,
          validatedData.assignments,
          validatedData.primary_branch_id,
          ownerClinicIds,
        );
        const availability = resolveAvailabilityPayload(validatedData);

        await db.$transaction(async (tx) => {
          await tx.profiles.update({
            where: { id: existing.id },
            data: {
              full_name: validatedData.full_name,
              email: validatedData.email,
              phone: validatedData.phone ?? null,
              specialty: validatedData.specialty ?? null,
              status: validatedData.status,
              tenant_id: plan.homeClinicId,
              clinic_id: plan.homeClinicId,
              branch_id: plan.homeBranchId,
              ...availability,
            },
          });
          await tx.profile_branches.deleteMany({
            where: { profile_id: existing.id },
          });
          await tx.profile_branches.createMany({
            data: plan.rows.map((r) => ({ profile_id: existing.id, ...r })),
          });
        });

        await syncDoctorRoles(
          tenant.schemaName,
          existing.id,
          [...new Set(plan.rows.map((r) => r.clinic_id))],
          actor,
        );

        revalidatePersonnelAndBookingPaths();
        return { success: true };
      }

      // Non-doctor edit: single-branch update (unchanged behavior).
      if (validatedData.branch_id) {
        await assertBranchInClinic(
          db,
          validatedData.branch_id,
          tenant.clinicId,
          validatedData.branch_id !== existing.branch_id,
        );
      }

      await db.profiles.update({
        where: { id: existing.id },
        data: {
          full_name: validatedData.full_name,
          email: validatedData.email,
          phone: validatedData.phone ?? null,
          specialty: validatedData.specialty ?? null,
          status: validatedData.status,
          ...(validatedData.branch_id !== undefined && {
            branch_id: validatedData.branch_id,
          }),
        },
      });

      revalidatePersonnelAndBookingPaths();
      return { success: true };
    }

    if (!validatedData.email) {
      return { error: "Email is required to invite a new user" };
    }

    const roleResult = invitableRoleEnum.safeParse(validatedData.role);
    if (!roleResult.success) {
      return { error: "A valid role is required to invite a new user" };
    }
    const profileRole = roleResult.data;

    let doctorPlan: DoctorPlan | null = null;
    if (isMultiBranchRole(profileRole)) {
      const ownerClinicIds = await getOwnerClinicIds(db, tenant.clinicId);
      doctorPlan = await resolveDoctorAssignments(
        db,
        validatedData.assignments,
        validatedData.primary_branch_id,
        ownerClinicIds,
      );
    } else {
      if (isBranchLockedRole(profileRole) && !validatedData.branch_id) {
        return { error: "A branch is required to invite a new user" };
      }
      if (validatedData.branch_id) {
        await assertBranchInClinic(db, validatedData.branch_id, tenant.clinicId);
      }
    }

    const homeClinicId = doctorPlan ? doctorPlan.homeClinicId : tenant.clinicId;
    const homeBranchId = doctorPlan
      ? doctorPlan.homeBranchId
      : (validatedData.branch_id ?? null);
    const doctorAvailability = isMultiBranchRole(profileRole)
      ? resolveAvailabilityPayload(validatedData)
      : {};

    // Block duplicates within the home clinic (by email or phone).
    const duplicate = await findClinicDuplicate({
      clinicId: homeClinicId,
      email: validatedData.email,
      phone: validatedData.phone,
      db,
    });
    if (duplicate) {
      return { error: duplicateMessage(duplicate) };
    }

    // Create the confirmed auth user + temp password (Supabase admin).
    const { user, tempPassword } = await createUserAccount({
      email: validatedData.email,
      metadata: {
        full_name: validatedData.full_name,
        role: profileRole,
        tenant_id: homeClinicId,
      },
    });

    let createdProfileId: string;
    try {
      const profile = await db.profiles.upsert({
        where: { auth_user_id: user.id },
        update: {
          tenant_id: homeClinicId,
          clinic_id: homeClinicId,
          full_name: validatedData.full_name,
          email: validatedData.email,
          phone: validatedData.phone ?? null,
          role: profileRole,
          specialty: validatedData.specialty ?? null,
          status: validatedData.status || "active",
          is_owner: false,
          is_profile_completed: false,
          branch_id: homeBranchId,
          ...doctorAvailability,
        },
        create: {
          auth_user_id: user.id,
          tenant_id: homeClinicId,
          clinic_id: homeClinicId,
          full_name: validatedData.full_name,
          email: validatedData.email,
          phone: validatedData.phone ?? null,
          role: profileRole,
          specialty: validatedData.specialty ?? null,
          status: validatedData.status || "active",
          is_owner: false,
          is_profile_completed: false,
          branch_id: homeBranchId,
          ...doctorAvailability,
        },
      });
      createdProfileId = profile.id;

      if (doctorPlan) {
        await db.profile_branches.deleteMany({
          where: { profile_id: profile.id },
        });
        await db.profile_branches.createMany({
          data: doctorPlan.rows.map((r) => ({ profile_id: profile.id, ...r })),
        });
        await syncDoctorRoles(
          tenant.schemaName,
          profile.id,
          [...new Set(doctorPlan.rows.map((r) => r.clinic_id))],
          actor,
        );
      } else {
        await runWithTenantSchema(tenant.schemaName, async () => {
          const tenantRoles = await rbacService.getRoles(tenant.clinicId);
          const rbacRole = findRbacRoleForProfileRole(tenantRoles, profileRole);
          if (rbacRole) {
            await rbacService.assignUserRoles(
              tenant.clinicId,
              { profileId: profile.id, roleIds: [rbacRole.id] },
              actor,
            );
          }
        });
      }
    } catch (error) {
      console.error("Personnel creation failed, rolling back auth user:", error);
      await rollbackAuthUser(user.id).catch((rollbackError) => {
        console.error("Rollback auth user failed:", rollbackError);
      });
      return {
        error: "Failed to create the profile. The invitation was rolled back.",
      };
    }

    await syncCoreTenantMembership({
      authUserId: user.id,
      email: validatedData.email,
      fullName: validatedData.full_name,
      phone: validatedData.phone ?? null,
      coreTenantId: tenant.coreTenantId,
      tenantProfileId: createdProfileId,
      role: profileRole,
      status: validatedData.status === "blocked" ? "blocked" : "active",
    }).catch((err) => {
      console.error("[personnel] syncCoreTenantMembership failed:", err);
    });

    revalidatePersonnelAndBookingPaths();
    return { success: true, tempPassword, fullName: validatedData.full_name };
  } catch (error) {
    console.error("[personnel] upsertPersonnel failed:", error);
    return {
      error: formatPersonnelError(error, "Failed to save personnel profile."),
    };
  }
}

/**
 * Allows the clinic owner (who may practice as a doctor on /admin/doctors)
 * to configure their own availability hours, working days, and slot duration.
 */
export async function updateOwnerDoctorAvailability(
  input: DoctorAvailabilityInput,
): Promise<{ success: true } | { error: string }> {
  try {
    const tenant = await requireTenantInfo();
  const db = getTenantDb(tenant.schemaName);
    if (!tenant.is_owner && tenant.role !== "owner") {
      return { error: "Only the clinic owner can update the owner schedule" };
    }

    const parsed = doctorAvailabilitySchema.parse(input);
    const availableDays = Array.from(new Set(parsed.available_days)).sort(
      (a, b) => a - b,
    );

    await db.profiles.update({
      where: { id: tenant.profileId },
      data: {
        available_from: parsed.available_from,
        available_to: parsed.available_to,
        slot_duration_minutes: parsed.slot_duration_minutes,
        available_days: availableDays,
      },
    });

    revalidatePersonnelAndBookingPaths();
    return { success: true };
  } catch (error) {
    console.error("[personnel] updateOwnerDoctorAvailability failed:", error);
    return {
      error: formatPersonnelError(error, "Failed to update owner schedule."),
    };
  }
}

export async function deletePersonnel(
  id: string,
): Promise<{ success: true } | { error: string }> {
  try {
    const tenant = await requireTenantInfo();
  const db = getTenantDb(tenant.schemaName);
    await requirePermission("settings.users.manage");

    const existing = await db.profiles.findFirst({
      where: { id, tenant_id: tenant.clinicId },
      select: { id: true, role: true, is_owner: true },
    });

    if (!existing) {
      return { error: "Profile not found in this clinic." };
    }

    if (
      existing.id === tenant.profileId ||
      existing.is_owner ||
      existing.role === "owner"
    ) {
      return { error: "Clinic owner profiles cannot be deleted." };
    }

    await db.profiles.delete({
      where: { id: existing.id },
    });

    revalidatePersonnelAndBookingPaths();
    return { success: true };
  } catch (error) {
    console.error("[personnel] deletePersonnel failed:", error);
    return {
      error: formatPersonnelError(error, "Failed to delete personnel profile."),
    };
  }
}
