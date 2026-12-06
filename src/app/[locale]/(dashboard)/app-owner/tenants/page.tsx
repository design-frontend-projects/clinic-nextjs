import { getTenants } from "@/app/actions/app-owner/tenants";
import { requireAppOwner } from "@/lib/app-owner-auth";
import {
  TenantsView,
  type SerializedTenantRow,
  type TenantTabFilter,
} from "@/components/app-owner/tenants-view";

export default async function TenantsPage({
  searchParams,
}: {
  searchParams: Promise<{ tab?: string }>;
}) {
  await requireAppOwner();
  const [{ tab: rawTab }, tenants] = await Promise.all([
    searchParams,
    getTenants(),
  ]);

  const activeTab: TenantTabFilter =
    rawTab === "requests" || rawTab === "active" || rawTab === "closed"
      ? rawTab
      : "all";

  const matchesTab = (status: string, tab: TenantTabFilter) => {
    if (tab === "requests") {
      return (
        status === "pending_approval" ||
        status === "under_review" ||
        status === "provisioning" ||
        status === "rejected"
      );
    }
    if (tab === "active") {
      return status === "active" || status === "trial";
    }
    if (tab === "closed") {
      return (
        status === "suspended" ||
        status === "rejected" ||
        status === "archived"
      );
    }
    return true;
  };

  const tabCounts: Record<TenantTabFilter, number> = {
    all: tenants.length,
    requests: tenants.filter((t) => matchesTab(t.status, "requests")).length,
    active: tenants.filter((t) => matchesTab(t.status, "active")).length,
    closed: tenants.filter((t) => matchesTab(t.status, "closed")).length,
  };

  const filteredTenants: SerializedTenantRow[] = tenants
    .filter((item) => matchesTab(item.status, activeTab))
    .map((tenant) => {
      const reg = tenant.registration;
      const sub = tenant.subscription;
      const requestedPlan = reg?.requested_plan ?? null;
      const owner = tenant.owner;
      const latestJob = tenant.provisioning_jobs[0] ?? null;
      const resolvedSchemaName = reg?.schema_name ?? tenant.schema_name ?? null;

      return {
        id: tenant.id,
        name: reg?.clinic_name || tenant.tenant_name,
        status: tenant.status,
        approval_status: tenant.approval_status,
        provisioning_status: tenant.provisioning_status,
        schema_name: resolvedSchemaName,
        last_provisioning_error: latestJob?.last_error ?? null,
        request_ref: reg?.request_ref ?? null,
        created_at: tenant.created_at.toISOString(),
        email: tenant.contact_email ?? reg?.applicant_email ?? null,
        phone: tenant.contact_phone ?? reg?.applicant_phone ?? null,
        auth_user_id: owner?.auth_user_id ?? null,
        staffCount: tenant._count.memberships,
        patientsCount: 0,
        owner: owner
          ? {
              id: owner.id,
              auth_user_id: owner.auth_user_id,
              full_name: owner.full_name ?? reg?.applicant_name ?? null,
              email: owner.email ?? reg?.applicant_email ?? null,
              phone: owner.phone ?? reg?.applicant_phone ?? null,
              status: owner.status,
            }
          : null,
        subscription: sub
          ? {
              plan_id: sub.plan_id,
              plan_name: sub.plan?.name ?? requestedPlan?.name ?? null,
              billing_cycle: String(sub.billing_cycle),
              price: Number(sub.price),
              currency: sub.currency,
              status: String(sub.status),
              payment_status:
                sub.payment_status === "succeeded"
                  ? "paid"
                  : String(sub.payment_status),
              payment_reference: sub.payment_reference,
              start_date: sub.start_date.toISOString(),
              end_date: sub.end_date?.toISOString() ?? null,
              grace_period_days: sub.grace_period_days,
            }
          : requestedPlan
            ? {
                plan_id: requestedPlan.id,
                plan_name: requestedPlan.name,
                billing_cycle: String(requestedPlan.billing_period),
                price: Number(requestedPlan.price),
                currency: requestedPlan.currency,
                status: String(tenant.subscription_status),
                payment_status: "pending",
                payment_reference: null,
                start_date: tenant.created_at.toISOString(),
                end_date: null,
                grace_period_days: requestedPlan.default_grace_days,
              }
            : null,
      };
    });

  return (
    <TenantsView
      tenants={filteredTenants}
      activeTab={activeTab}
      tabCounts={tabCounts}
    />
  );
}
