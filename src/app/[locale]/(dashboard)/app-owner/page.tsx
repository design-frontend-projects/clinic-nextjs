import { prismaCore } from "@/lib/db/core-prisma";
import { requireAppOwner } from "@/lib/app-owner-auth";
import {
  AppOwnerDashboardClient,
  type DashboardPendingTenant,
  type DashboardPlanAdoption,
} from "@/components/app-owner/dashboard-client";

export default async function AppOwnerDashboard() {
  await requireAppOwner();

  const [
    totalTenants,
    pendingRequests,
    activeTenants,
    suspendedOrRejected,
    totalUsers,
    activeSubscriptions,
    plansCount,
    pendingTenants,
    plansWithCounts,
  ] = await Promise.all([
    prismaCore.tenants.count(),
    prismaCore.tenants.count({
      where: { status: { in: ["pending_approval", "provisioning"] } },
    }),
    prismaCore.tenants.count({ where: { status: "active" } }),
    prismaCore.tenants.count({
      where: { status: { in: ["suspended", "rejected", "archived"] } },
    }),
    prismaCore.users.count(),
    prismaCore.tenant_subscriptions.count({
      where: { status: { in: ["active", "trial"] } },
    }),
    prismaCore.subscription_plans.count({
      where: { status: "active", deleted_at: null },
    }),
    prismaCore.tenants.findMany({
      where: { status: "pending_approval" },
      include: {
        owner: {
          select: {
            full_name: true,
            email: true,
            phone: true,
          },
        },
        registration: {
          include: {
            requested_plan: {
              select: {
                id: true,
                name: true,
                billing_period: true,
                price: true,
                currency: true,
                default_grace_days: true,
              },
            },
          },
        },
        subscription: {
          include: {
            plan: { select: { id: true, name: true } },
          },
        },
      },
      orderBy: { created_at: "desc" },
      take: 5,
    }),
    prismaCore.subscription_plans.findMany({
      where: { deleted_at: null, status: "active" },
      select: {
        id: true,
        name: true,
        _count: {
          select: {
            tenant_subscriptions: {
              where: { status: { not: "cancelled" } },
            },
          },
        },
      },
      orderBy: { display_order: "asc" },
    }),
  ]);

  const pendingQueue: DashboardPendingTenant[] = pendingTenants.map((tenant) => {
    const reg = tenant.registration;
    const sub = tenant.subscription;
    const requestedPlan = reg?.requested_plan ?? null;

    return {
      id: tenant.id,
      name: reg?.clinic_name || tenant.tenant_name,
      status: tenant.status,
      request_ref: reg?.request_ref ?? null,
      created_at: tenant.created_at.toISOString(),
      email: tenant.contact_email ?? reg?.applicant_email ?? null,
      phone: tenant.contact_phone ?? reg?.applicant_phone ?? null,
      owner: tenant.owner
        ? {
            full_name: tenant.owner.full_name ?? reg?.applicant_name ?? null,
            email: tenant.owner.email ?? reg?.applicant_email ?? null,
            phone: tenant.owner.phone ?? reg?.applicant_phone ?? null,
          }
        : reg
          ? {
              full_name: reg.applicant_name,
              email: reg.applicant_email,
              phone: reg.applicant_phone,
            }
          : null,
      initialSubscription: sub
        ? {
            plan_id: sub.plan_id,
            plan_name: sub.plan?.name ?? requestedPlan?.name ?? null,
            billing_cycle: String(sub.billing_cycle),
            price: Number(sub.price),
            currency: sub.currency,
            grace_period_days: sub.grace_period_days,
          }
        : requestedPlan
          ? {
              plan_id: requestedPlan.id,
              plan_name: requestedPlan.name,
              billing_cycle: String(requestedPlan.billing_period),
              price: Number(requestedPlan.price),
              currency: requestedPlan.currency,
              grace_period_days: requestedPlan.default_grace_days,
            }
          : null,
    };
  });

  const planAdoption: DashboardPlanAdoption[] = plansWithCounts.map((p) => ({
    id: p.id,
    name: p.name,
    subscribers: p._count.tenant_subscriptions,
  }));

  return (
    <AppOwnerDashboardClient
      metrics={{
        totalTenants,
        pendingRequests,
        activeTenants,
        suspendedOrRejected,
        totalUsers,
        activeSubscriptions,
        plansCount,
      }}
      pendingQueue={pendingQueue}
      planAdoption={planAdoption}
    />
  );
}
