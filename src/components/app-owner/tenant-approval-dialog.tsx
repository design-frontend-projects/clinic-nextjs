"use client";

import { useEffect, useId, useRef, useState, useTransition } from "react";
import { useQuery } from "@tanstack/react-query";
import { useForm, useWatch } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { motion, useReducedMotion } from "framer-motion";
import { toast } from "sonner";
import {
  AlertTriangle,
  Building2,
  CalendarClock,
  CalendarRange,
  Check,
  CheckCircle2,
  ClipboardCheck,
  Clock,
  Copy,
  CreditCard,
  Layers,
  Loader2,
  Mail,
  Package,
  Phone,
  ShieldCheck,
  User,
  XCircle,
} from "lucide-react";

import {
  approveTenantRequest,
  rejectTenantRequest,
} from "@/app/actions/app-owner/tenants";
import { getSubscriptionPlans } from "@/app/actions/app-owner/plans";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DatePicker } from "@/components/ui/date-picker";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { StatusBadge } from "@/components/ui/status-badge";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  BILLING_CYCLES,
  REJECTION_REASON_MAX_LENGTH,
  computeAutoEndDate,
  computePricingSummary,
  computeSubscriptionDays,
  formatCurrencyAmount,
  formatLocalDateInput,
  parseLocalDateInput,
  tenantApprovalFormSchema,
  tenantRejectionFormSchema,
  type BillingCycle,
  type ClinicActivationStatus,
  type PaymentStatusOption,
  type TenantApprovalFormValues,
  type TenantRejectionFormValues,
} from "@/components/app-owner/tenant-approval-helpers";

export interface TenantApprovalDialogProps {
  tenant: {
    id: string;
    name: string;
    status: string;
    request_ref: string | null;
    created_at: string;
    email: string | null;
    phone: string | null;
  };
  owner: {
    full_name: string | null;
    email: string | null;
    phone: string | null;
  } | null;
  initialSubscription: {
    plan_id: string;
    plan_name: string | null;
    billing_cycle: string;
    price: number;
    currency: string;
    grace_period_days: number;
  } | null;
}

type DecisionTab = "approve" | "reject";

function buildDefaultApprovalValues(
  initialSubscription: TenantApprovalDialogProps["initialSubscription"],
): TenantApprovalFormValues {
  const defaultStart = formatLocalDateInput(new Date());
  const defaultCycle = (
    BILLING_CYCLES.includes(initialSubscription?.billing_cycle as BillingCycle)
      ? initialSubscription?.billing_cycle
      : "monthly"
  ) as BillingCycle;

  return {
    planId: initialSubscription?.plan_id ?? "",
    clinicStatus: "active",
    billingCycle: defaultCycle,
    price: String(initialSubscription?.price ?? 0),
    discount: "",
    currency: initialSubscription?.currency ?? "USD",
    startDate: defaultStart,
    endDate: computeAutoEndDate(defaultStart, defaultCycle),
    gracePeriodDays: String(initialSubscription?.grace_period_days ?? 7),
    paymentStatus: "succeeded",
    paymentReference: "",
    notes: "",
  };
}

function formatSubmittedDate(isoString: string, locale: string): string | null {
  if (!isoString) return null;
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) return null;
  try {
    return new Intl.DateTimeFormat(locale, { dateStyle: "medium" }).format(date);
  } catch {
    return date.toISOString().slice(0, 10);
  }
}

export function TenantApprovalDialog({
  tenant,
  owner,
  initialSubscription,
}: TenantApprovalDialogProps) {
  const router = useRouter();
  const locale = useLocale();
  const t = useTranslations("appOwner.approvalDialog");
  const tPeriods = useTranslations("appOwner.planEditor.periods");
  const tCommon = useTranslations("common");
  const prefersReduced = useReducedMotion();

  const uid = useId();
  const approveFormId = `${uid}-approve-form`;
  const rejectFormId = `${uid}-reject-form`;
  const planSelectId = `${uid}-plan`;
  const cycleSelectId = `${uid}-cycle`;
  const priceInputId = `${uid}-price`;
  const discountInputId = `${uid}-discount`;
  const startDateId = `${uid}-start-date`;
  const endDateId = `${uid}-end-date`;
  const graceInputId = `${uid}-grace-days`;
  const paymentRefId = `${uid}-payment-ref`;
  const notesId = `${uid}-notes`;
  const rejectReasonId = `${uid}-reject-reason`;

  const [open, setOpen] = useState(false);
  const [activeTab, setActiveTab] = useState<DecisionTab>("approve");
  const [copiedField, setCopiedField] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const approveForm = useForm<TenantApprovalFormValues>({
    resolver: zodResolver(tenantApprovalFormSchema),
    defaultValues: buildDefaultApprovalValues(initialSubscription),
    mode: "onBlur",
  });

  const rejectForm = useForm<TenantRejectionFormValues>({
    resolver: zodResolver(tenantRejectionFormSchema),
    defaultValues: { reason: "" },
    mode: "onChange",
  });

  const { data: plans = [], isLoading: plansLoading } = useQuery({
    queryKey: ["subscription-plans"],
    queryFn: () => getSubscriptionPlans(),
    enabled: open,
  });

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) {
        clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!open || plans.length === 0) return;
    const currentPlanId = approveForm.getValues("planId");
    if (currentPlanId) return;

    const fallbackPlan = plans[0];
    if (!fallbackPlan) return;
    approveForm.setValue("planId", fallbackPlan.id, { shouldValidate: true });

    if (!initialSubscription) {
      const nextCycle = (
        BILLING_CYCLES.includes(fallbackPlan.billing_period as BillingCycle)
          ? fallbackPlan.billing_period
          : "monthly"
      ) as BillingCycle;
      const currentStart =
        approveForm.getValues("startDate") || formatLocalDateInput(new Date());
      approveForm.setValue("billingCycle", nextCycle);
      approveForm.setValue("price", String(Number(fallbackPlan.price)));
      approveForm.setValue("currency", fallbackPlan.currency || "USD");
      approveForm.setValue(
        "endDate",
        computeAutoEndDate(currentStart, nextCycle),
      );
    }
  }, [open, plans, initialSubscription, approveForm]);

  const watchedPlanId = useWatch({
    control: approveForm.control,
    name: "planId",
  });
  const watchedClinicStatus = useWatch({
    control: approveForm.control,
    name: "clinicStatus",
  });
  const watchedBillingCycle = useWatch({
    control: approveForm.control,
    name: "billingCycle",
  });
  const watchedPrice = useWatch({
    control: approveForm.control,
    name: "price",
  });
  const watchedDiscount = useWatch({
    control: approveForm.control,
    name: "discount",
  });
  const watchedCurrency = useWatch({
    control: approveForm.control,
    name: "currency",
  });
  const watchedStartDate = useWatch({
    control: approveForm.control,
    name: "startDate",
  });
  const watchedEndDate = useWatch({
    control: approveForm.control,
    name: "endDate",
  });
  const watchedPaymentStatus = useWatch({
    control: approveForm.control,
    name: "paymentStatus",
  });
  const watchedRejectionReason = useWatch({
    control: rejectForm.control,
    name: "reason",
  });

  const resolvedPlanId = watchedPlanId || plans[0]?.id || "";
  const activeCurrency = watchedCurrency || "USD";
  const pricingSummary = computePricingSummary(watchedPrice, watchedDiscount);
  const durationDays = computeSubscriptionDays(
    watchedStartDate,
    watchedEndDate,
    watchedBillingCycle,
  );
  const startDateObj = parseLocalDateInput(watchedStartDate);
  const submittedDate = formatSubmittedDate(tenant.created_at, locale);

  const contactEmail = owner?.email || tenant.email || null;
  const contactPhone = owner?.phone || tenant.phone || null;

  const isPlanChangedFromRequest = Boolean(
    initialSubscription?.plan_id &&
      initialSubscription?.plan_name &&
      resolvedPlanId &&
      resolvedPlanId !== initialSubscription.plan_id,
  );

  const resolveFieldError = (code?: string): string | undefined => {
    if (!code) return undefined;
    switch (code) {
      case "selectPlanRequired":
        return t("selectPlanRequired");
      case "startDateRequired":
        return t("startDateRequired");
      case "invalidPrice":
        return t("invalidPrice");
      case "invalidDiscount":
        return t("invalidDiscount");
      case "discountExceedsPrice":
        return t("discountExceedsPrice");
      case "invalidEndDate":
        return t("invalidEndDate");
      case "invalidGraceDays":
        return t("invalidGraceDays");
      case "rejectionReasonTooLong":
        return t("rejectionReasonTooLong");
      default:
        return code;
    }
  };

  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen && isPending) return;
    setOpen(nextOpen);
    if (nextOpen) {
      setActiveTab("approve");
      setCopiedField(null);
      approveForm.reset(buildDefaultApprovalValues(initialSubscription));
      rejectForm.reset({ reason: "" });
    }
  };

  const handleCopy = async (field: string, value: string) => {
    if (!value) return;
    try {
      await navigator.clipboard.writeText(value);
      setCopiedField(field);
      toast.success(t("copiedToast"));
      if (copyTimerRef.current) {
        clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = setTimeout(() => {
        setCopiedField((prev) => (prev === field ? null : prev));
      }, 1500);
    } catch {
      // Clipboard API unavailable in restricted contexts
    }
  };

  const handlePlanChange = (nextPlanId: string) => {
    approveForm.setValue("planId", nextPlanId, { shouldValidate: true });
    const matched = plans.find((p) => p.id === nextPlanId);
    if (!matched) return;

    const nextCycle = (
      BILLING_CYCLES.includes(matched.billing_period as BillingCycle)
        ? matched.billing_period
        : "monthly"
    ) as BillingCycle;
    const currentStart = approveForm.getValues("startDate");

    approveForm.setValue("billingCycle", nextCycle, { shouldValidate: true });
    approveForm.setValue("price", String(Number(matched.price)), {
      shouldValidate: true,
    });
    approveForm.setValue("currency", matched.currency || "USD");
    approveForm.setValue(
      "endDate",
      computeAutoEndDate(currentStart, nextCycle),
      { shouldValidate: true },
    );
  };

  const handleCycleChange = (nextCycle: BillingCycle) => {
    approveForm.setValue("billingCycle", nextCycle, { shouldValidate: true });
    const currentStart = approveForm.getValues("startDate");
    approveForm.setValue(
      "endDate",
      computeAutoEndDate(currentStart, nextCycle),
      { shouldValidate: true },
    );
  };

  const handleStartDateChange = (selectedDate: Date | undefined) => {
    if (!selectedDate) return;
    const nextStart = formatLocalDateInput(selectedDate);
    approveForm.setValue("startDate", nextStart, { shouldValidate: true });
    approveForm.setValue(
      "endDate",
      computeAutoEndDate(nextStart, approveForm.getValues("billingCycle")),
      { shouldValidate: true },
    );
  };

  const handleEndDateChange = (selectedDate: Date | undefined) => {
    approveForm.setValue(
      "endDate",
      selectedDate ? formatLocalDateInput(selectedDate) : "",
      { shouldValidate: true },
    );
  };

  const handleQuickReason = (preset: string) => {
    const current = rejectForm.getValues("reason").trim();
    if (!current) {
      rejectForm.setValue("reason", preset, {
        shouldValidate: true,
        shouldDirty: true,
      });
      return;
    }
    if (current.includes(preset)) return;
    const next = `${current}\n• ${preset}`;
    if (next.length <= REJECTION_REASON_MAX_LENGTH) {
      rejectForm.setValue("reason", next, {
        shouldValidate: true,
        shouldDirty: true,
      });
    }
  };

  const onApproveSubmit = (values: TenantApprovalFormValues) => {
    const planIdToUse = values.planId || resolvedPlanId;
    if (!planIdToUse) {
      toast.error(t("selectPlanRequired"));
      return;
    }

    startTransition(async () => {
      const res = await approveTenantRequest({
        tenantId: tenant.id,
        planId: planIdToUse,
        clinicStatus: values.clinicStatus,
        billingCycle: values.billingCycle,
        price: Number(values.price || 0),
        discount: values.discount.trim() ? Number(values.discount) : null,
        currency: values.currency || "USD",
        startDate: values.startDate,
        endDate:
          values.billingCycle === "lifetime" ? null : values.endDate || null,
        gracePeriodDays: Number(values.gracePeriodDays || 0),
        paymentStatus: values.paymentStatus,
        paymentReference: values.paymentReference.trim() || null,
        notes: values.notes.trim() || null,
      });

      if ("error" in res) {
        toast.error(res.error);
        return;
      }

      if (
        res.provisioningError ||
        (res.provisioningStatus && res.provisioningStatus !== "completed")
      ) {
        toast.warning(
          res.provisioningError
            ? t("provisioningWarningToast", { error: res.provisioningError })
            : t("approvedToast"),
        );
      } else {
        toast.success(t("approvedToast"));
      }

      setOpen(false);
      router.refresh();
    });
  };

  const onRejectSubmit = (values: TenantRejectionFormValues) => {
    startTransition(async () => {
      const res = await rejectTenantRequest({
        tenantId: tenant.id,
        reason: values.reason.trim() || null,
      });

      if ("error" in res) {
        toast.error(res.error);
        return;
      }

      toast.success(t("rejectedToast"));
      setOpen(false);
      router.refresh();
    });
  };

  const quickReasons = [
    t("quickReasons.incomplete"),
    t("quickReasons.duplicate"),
    t("quickReasons.unverified"),
    t("quickReasons.unpaid"),
  ];

  const approveErrors = approveForm.formState.errors;
  const rejectErrors = rejectForm.formState.errors;
  const reasonLength = watchedRejectionReason?.length ?? 0;

  const panelMotion = prefersReduced
    ? {}
    : {
        initial: { opacity: 0, y: 6 },
        animate: { opacity: 1, y: 0 },
        transition: { duration: 0.16, ease: "easeOut" as const },
      };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogTrigger asChild>
        <Button size="sm" variant="default" className="gap-1.5">
          <ClipboardCheck className="h-3.5 w-3.5" />
          {t("reviewButton")}
        </Button>
      </DialogTrigger>

      <DialogContent
        onInteractOutside={(e) => {
          if (isPending) e.preventDefault();
        }}
        onEscapeKeyDown={(e) => {
          if (isPending) e.preventDefault();
        }}
        className="flex max-h-[92dvh] w-[calc(100%-1rem)] flex-col gap-0 overflow-hidden p-0 sm:max-h-[88vh] sm:w-full sm:max-w-2xl"
      >
        {/* Sticky Header */}
        <DialogHeader className="shrink-0 border-b border-hairline bg-surface px-4 py-4 pe-12 text-start sm:px-6">
          <div className="flex items-start gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[var(--radius-button)] bg-accent-blue-soft text-accent-blue dark:bg-accent-green-soft dark:text-accent-green">
              <Building2 className="h-5 w-5" />
            </div>
            <div className="min-w-0 flex-1 space-y-1.5">
              <div className="flex flex-wrap items-center gap-2">
                <DialogTitle className="truncate text-base sm:text-lg">
                  {tenant.name}
                </DialogTitle>
                <StatusBadge status={tenant.status} className="shrink-0" />
              </div>
              <DialogDescription asChild>
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                  {tenant.request_ref ? (
                    <span className="inline-flex items-center gap-1 rounded-[var(--radius-input)] border border-hairline bg-canvas-soft px-2 py-0.5 font-mono text-[11px] text-foreground dark:bg-surface-elevated">
                      <span dir="ltr">{tenant.request_ref}</span>
                      <button
                        type="button"
                        aria-label={t("copyLabel", { field: t("refLabel") })}
                        onClick={() =>
                          handleCopy("ref", tenant.request_ref ?? "")
                        }
                        className="inline-flex h-4 w-4 items-center justify-center rounded-sm text-muted-foreground transition-colors hover:text-foreground"
                      >
                        {copiedField === "ref" ? (
                          <Check className="h-3 w-3 text-accent-green" />
                        ) : (
                          <Copy className="h-3 w-3" />
                        )}
                      </button>
                    </span>
                  ) : (
                    <span>{t("description")}</span>
                  )}
                  {submittedDate && (
                    <span className="inline-flex items-center gap-1">
                      <CalendarClock className="h-3.5 w-3.5 shrink-0 opacity-70" />
                      <span>{t("submittedOn", { date: submittedDate })}</span>
                    </span>
                  )}
                </div>
              </DialogDescription>
            </div>
          </div>
        </DialogHeader>

        {/* Scrollable Body */}
        <div className="flex-1 space-y-4 overflow-y-auto px-4 py-4 sm:space-y-5 sm:px-6 sm:py-5">
          {/* Applicant Context Summary */}
          <div className="grid grid-cols-1 gap-3 rounded-[var(--radius-card)] border border-hairline bg-canvas-soft/70 p-3.5 sm:grid-cols-2 dark:bg-surface-elevated/60">
            <div className="flex min-w-0 items-start gap-2.5">
              <User className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted-foreground" />
              <div className="min-w-0 flex-1">
                <span className="block text-[11px] text-muted-foreground">
                  {t("ownerLabel")}
                </span>
                <span className="block truncate text-xs font-medium text-foreground">
                  {owner?.full_name || "—"}
                </span>
              </div>
            </div>

            <div className="flex min-w-0 items-start gap-2.5">
              <Mail className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted-foreground" />
              <div className="min-w-0 flex-1">
                <span className="block text-[11px] text-muted-foreground">
                  {t("emailLabel")}
                </span>
                <div className="flex items-center gap-1.5">
                  <span
                    dir="ltr"
                    title={contactEmail ?? undefined}
                    className="truncate text-xs font-medium text-foreground"
                  >
                    {contactEmail || "—"}
                  </span>
                  {contactEmail && (
                    <button
                      type="button"
                      aria-label={t("copyLabel", { field: t("emailLabel") })}
                      onClick={() => handleCopy("email", contactEmail)}
                      className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-sm text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                    >
                      {copiedField === "email" ? (
                        <Check className="h-3 w-3 text-accent-green" />
                      ) : (
                        <Copy className="h-3 w-3" />
                      )}
                    </button>
                  )}
                </div>
              </div>
            </div>

            <div className="flex min-w-0 items-start gap-2.5">
              <Phone className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted-foreground" />
              <div className="min-w-0 flex-1">
                <span className="block text-[11px] text-muted-foreground">
                  {t("phoneLabel")}
                </span>
                <div className="flex items-center gap-1.5">
                  <span
                    dir="ltr"
                    className="truncate text-xs font-medium tabular-nums text-foreground"
                  >
                    {contactPhone || "—"}
                  </span>
                  {contactPhone && (
                    <button
                      type="button"
                      aria-label={t("copyLabel", { field: t("phoneLabel") })}
                      onClick={() => handleCopy("phone", contactPhone)}
                      className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-sm text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                    >
                      {copiedField === "phone" ? (
                        <Check className="h-3 w-3 text-accent-green" />
                      ) : (
                        <Copy className="h-3 w-3" />
                      )}
                    </button>
                  )}
                </div>
              </div>
            </div>

            <div className="flex min-w-0 items-start gap-2.5">
              <Package className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted-foreground" />
              <div className="min-w-0 flex-1">
                <span className="block text-[11px] text-muted-foreground">
                  {t("requestedPlanLabel")}
                </span>
                <div className="mt-0.5">
                  {initialSubscription?.plan_name ? (
                    <Badge variant="outline" className="text-xs font-medium">
                      {initialSubscription.plan_name}
                    </Badge>
                  ) : (
                    <span className="text-xs font-medium text-foreground">—</span>
                  )}
                </div>
              </div>
            </div>
          </div>

          {/* Decision Tabs */}
          <Tabs
            value={activeTab}
            onValueChange={(v) => setActiveTab(v as DecisionTab)}
            className="w-full"
          >
            <TabsList className="grid h-11 w-full grid-cols-2">
              <TabsTrigger value="approve" className="gap-1.5">
                <CheckCircle2 className="h-4 w-4" />
                <span>{t("approveTab")}</span>
              </TabsTrigger>
              <TabsTrigger
                value="reject"
                disabled={tenant.status === "rejected" || isPending}
                className="gap-1.5 data-[state=active]:text-destructive dark:data-[state=active]:bg-destructive dark:data-[state=active]:text-destructive-foreground"
              >
                <XCircle className="h-4 w-4" />
                <span>{t("rejectTab")}</span>
              </TabsTrigger>
            </TabsList>

            {/* Approve & Activate Panel */}
            <TabsContent value="approve" className="mt-4">
              <motion.form
                id={approveFormId}
                onSubmit={approveForm.handleSubmit(onApproveSubmit)}
                noValidate
                className="space-y-4"
                {...panelMotion}
              >
                {/* Section 1: Subscription & Activation */}
                <section className="space-y-3.5 rounded-[var(--radius-card)] border border-hairline bg-canvas-soft/40 p-4 dark:bg-surface-elevated/40">
                  <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                    <Layers className="h-3.5 w-3.5 text-primary" />
                    <span>{t("sectionSubscription")}</span>
                  </div>

                  <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
                    <div className="space-y-1.5">
                      <Label htmlFor={planSelectId}>{t("planLabel")}</Label>
                      <Select
                        value={resolvedPlanId}
                        onValueChange={handlePlanChange}
                        disabled={plansLoading || isPending}
                      >
                        <SelectTrigger
                          id={planSelectId}
                          className="w-full"
                          aria-invalid={Boolean(approveErrors.planId)}
                        >
                          <SelectValue
                            placeholder={
                              plansLoading
                                ? t("loadingPlans")
                                : t("selectPlanPlaceholder")
                            }
                          />
                        </SelectTrigger>
                        <SelectContent>
                          {plans.map((p) => {
                            const periodKey = BILLING_CYCLES.includes(
                              p.billing_period as BillingCycle,
                            )
                              ? (p.billing_period as BillingCycle)
                              : "monthly";
                            return (
                              <SelectItem key={p.id} value={p.id}>
                                {p.name} —{" "}
                                {formatCurrencyAmount(
                                  Number(p.price),
                                  p.currency,
                                  locale,
                                )}{" "}
                                / {tPeriods(periodKey)}
                              </SelectItem>
                            );
                          })}
                        </SelectContent>
                      </Select>
                      {approveErrors.planId && (
                        <p className="text-xs text-destructive">
                          {resolveFieldError(approveErrors.planId.message)}
                        </p>
                      )}
                      {isPlanChangedFromRequest && initialSubscription?.plan_name && (
                        <p className="text-[11px] text-accent-blue dark:text-primary">
                          {t("planChangedHint", {
                            plan: initialSubscription.plan_name,
                          })}
                        </p>
                      )}
                    </div>

                    <div className="space-y-1.5">
                      <Label>{t("activationStatusLabel")}</Label>
                      <div
                        role="radiogroup"
                        aria-label={t("activationStatusLabel")}
                        className="grid h-10 grid-cols-2 gap-1 rounded-[var(--radius-input)] border border-input bg-muted/60 p-1"
                      >
                        {(
                          [
                            {
                              value: "active",
                              label: t("statusActive"),
                              icon: ShieldCheck,
                            },
                            {
                              value: "trial",
                              label: t("statusTrial"),
                              icon: Clock,
                            },
                          ] as const
                        ).map((option) => {
                          const Icon = option.icon;
                          const selected = watchedClinicStatus === option.value;
                          return (
                            <button
                              key={option.value}
                              type="button"
                              role="radio"
                              aria-checked={selected}
                              disabled={isPending}
                              onClick={() =>
                                approveForm.setValue(
                                  "clinicStatus",
                                  option.value as ClinicActivationStatus,
                                  { shouldValidate: true },
                                )
                              }
                              className={cn(
                                "inline-flex items-center justify-center gap-1.5 rounded-[var(--radius-input)] px-2.5 text-xs font-medium transition-all cursor-pointer disabled:pointer-events-none disabled:opacity-50",
                                selected
                                  ? "bg-surface text-foreground shadow-[var(--shadow-soft)] dark:bg-primary dark:text-primary-foreground dark:font-bold"
                                  : "text-muted-foreground hover:text-foreground",
                              )}
                            >
                              <Icon className="h-3.5 w-3.5 shrink-0" />
                              <span>{option.label}</span>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  </div>
                </section>

                {/* Section 2: Pricing & Billing */}
                <section className="space-y-3.5 rounded-[var(--radius-card)] border border-hairline bg-canvas-soft/40 p-4 dark:bg-surface-elevated/40">
                  <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                    <CreditCard className="h-3.5 w-3.5 text-primary" />
                    <span>{t("sectionPricing")}</span>
                  </div>

                  <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-3">
                    <div className="space-y-1.5">
                      <Label htmlFor={cycleSelectId}>
                        {t("billingCycleLabel")}
                      </Label>
                      <Select
                        value={watchedBillingCycle}
                        onValueChange={(v) =>
                          handleCycleChange(v as BillingCycle)
                        }
                        disabled={isPending}
                      >
                        <SelectTrigger id={cycleSelectId} className="w-full">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {BILLING_CYCLES.map((c) => (
                            <SelectItem key={c} value={c}>
                              {tPeriods(c)}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>

                    <div className="space-y-1.5">
                      <Label htmlFor={priceInputId}>{t("priceLabel")}</Label>
                      <div className="relative">
                        <Input
                          id={priceInputId}
                          type="number"
                          step="0.01"
                          min="0"
                          inputMode="decimal"
                          dir="ltr"
                          disabled={isPending}
                          aria-invalid={Boolean(approveErrors.price)}
                          className="pe-14 tabular-nums"
                          {...approveForm.register("price")}
                        />
                        <span className="pointer-events-none absolute inset-y-0 end-3 flex items-center text-[11px] font-medium uppercase text-muted-foreground">
                          {activeCurrency}
                        </span>
                      </div>
                      {approveErrors.price && (
                        <p className="text-xs text-destructive">
                          {resolveFieldError(approveErrors.price.message)}
                        </p>
                      )}
                    </div>

                    <div className="space-y-1.5">
                      <Label htmlFor={discountInputId}>
                        {t("discountLabel")}
                      </Label>
                      <div className="relative">
                        <Input
                          id={discountInputId}
                          type="number"
                          step="0.01"
                          min="0"
                          inputMode="decimal"
                          dir="ltr"
                          placeholder="0.00"
                          disabled={isPending}
                          aria-invalid={Boolean(
                            approveErrors.discount ||
                              pricingSummary.isDiscountExceedingPrice,
                          )}
                          className="pe-14 tabular-nums"
                          {...approveForm.register("discount")}
                        />
                        <span className="pointer-events-none absolute inset-y-0 end-3 flex items-center text-[11px] font-medium uppercase text-muted-foreground">
                          {activeCurrency}
                        </span>
                      </div>
                      {approveErrors.discount && (
                        <p className="text-xs text-destructive">
                          {resolveFieldError(approveErrors.discount.message)}
                        </p>
                      )}
                    </div>
                  </div>

                  {/* Live Pricing Breakdown Strip */}
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-button)] border border-hairline bg-surface px-3.5 py-2.5 text-xs dark:bg-surface-elevated">
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-muted-foreground">
                      <span>
                        {t("subtotalLabel")}:{" "}
                        <strong className="font-medium tabular-nums text-foreground">
                          {formatCurrencyAmount(
                            pricingSummary.subtotal,
                            activeCurrency,
                            locale,
                          )}
                        </strong>
                      </span>
                      {pricingSummary.discount > 0 && (
                        <span className="inline-flex items-center gap-1">
                          <span>{t("discountLabel")}:</span>
                          <span className="font-medium tabular-nums text-accent-green">
                            -
                            {formatCurrencyAmount(
                              pricingSummary.discount,
                              activeCurrency,
                              locale,
                            )}
                          </span>
                          {pricingSummary.discountPercent > 0 && (
                            <Badge
                              variant="secondary"
                              className="h-4 border-0 bg-accent-green-soft px-1.5 text-[10px] font-semibold tabular-nums text-accent-green"
                            >
                              -{pricingSummary.discountPercent}%
                            </Badge>
                          )}
                        </span>
                      )}
                    </div>

                    <div className="flex items-baseline gap-1.5">
                      <span className="text-muted-foreground">
                        {t("netTotalLabel")}:
                      </span>
                      <span className="text-sm font-semibold tabular-nums text-foreground">
                        {formatCurrencyAmount(
                          pricingSummary.netTotal,
                          activeCurrency,
                          locale,
                        )}
                      </span>
                      <span className="text-[11px] text-muted-foreground">
                        / {tPeriods(watchedBillingCycle)}
                      </span>
                    </div>
                  </div>
                </section>

                {/* Section 3: Schedule & Payment */}
                <section className="space-y-3.5 rounded-[var(--radius-card)] border border-hairline bg-canvas-soft/40 p-4 dark:bg-surface-elevated/40">
                  <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                    <CalendarRange className="h-3.5 w-3.5 text-primary" />
                    <span>{t("sectionSchedulePayment")}</span>
                  </div>

                  <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-3">
                    <div className="space-y-1.5">
                      <Label htmlFor={startDateId}>{t("startDateLabel")}</Label>
                      <DatePicker
                        id={startDateId}
                        value={startDateObj}
                        onChange={handleStartDateChange}
                        disabled={isPending}
                        dateFormat="PP"
                        showTodayButton
                        todayLabel={tCommon("today")}
                        placeholder={t("pickDatePlaceholder")}
                      />
                      {approveErrors.startDate && (
                        <p className="text-xs text-destructive">
                          {resolveFieldError(approveErrors.startDate.message)}
                        </p>
                      )}
                    </div>

                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between gap-2">
                        <Label htmlFor={endDateId}>{t("endDateLabel")}</Label>
                        {durationDays !== null && (
                          <Badge
                            variant="secondary"
                            className="h-4 px-1.5 text-[10px] font-medium tabular-nums"
                          >
                            {t("durationDays", { days: durationDays })}
                          </Badge>
                        )}
                      </div>
                      <DatePicker
                        id={endDateId}
                        value={
                          watchedBillingCycle === "lifetime"
                            ? undefined
                            : parseLocalDateInput(watchedEndDate)
                        }
                        onChange={handleEndDateChange}
                        disabled={
                          isPending || watchedBillingCycle === "lifetime"
                        }
                        disabledDates={
                          startDateObj ? { before: startDateObj } : undefined
                        }
                        dateFormat="PP"
                        placeholder={
                          watchedBillingCycle === "lifetime"
                            ? t("lifetimeNoExpiry")
                            : t("pickDatePlaceholder")
                        }
                      />
                      {approveErrors.endDate && (
                        <p className="text-xs text-destructive">
                          {resolveFieldError(approveErrors.endDate.message)}
                        </p>
                      )}
                    </div>

                    <div className="space-y-1.5">
                      <Label htmlFor={graceInputId}>
                        {t("graceDaysLabel")}
                      </Label>
                      <div className="relative">
                        <Input
                          id={graceInputId}
                          type="number"
                          min="0"
                          max="365"
                          inputMode="numeric"
                          dir="ltr"
                          disabled={isPending}
                          aria-invalid={Boolean(approveErrors.gracePeriodDays)}
                          className="pe-14 tabular-nums"
                          {...approveForm.register("gracePeriodDays")}
                        />
                        <span className="pointer-events-none absolute inset-y-0 end-3 flex items-center text-[11px] font-medium text-muted-foreground">
                          {t("daysUnit")}
                        </span>
                      </div>
                      {approveErrors.gracePeriodDays && (
                        <p className="text-xs text-destructive">
                          {resolveFieldError(
                            approveErrors.gracePeriodDays.message,
                          )}
                        </p>
                      )}
                    </div>
                  </div>

                  <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
                    <div className="space-y-1.5">
                      <Label>{t("paymentStatusLabel")}</Label>
                      <div
                        role="radiogroup"
                        aria-label={t("paymentStatusLabel")}
                        className="grid h-10 grid-cols-2 gap-1 rounded-[var(--radius-input)] border border-input bg-muted/60 p-1"
                      >
                        {(
                          [
                            {
                              value: "succeeded",
                              label: t("paymentPaid"),
                              dotClass: "bg-accent-green",
                            },
                            {
                              value: "pending",
                              label: t("paymentPending"),
                              dotClass: "bg-accent-yellow",
                            },
                          ] as const
                        ).map((option) => {
                          const selected =
                            watchedPaymentStatus === option.value;
                          return (
                            <button
                              key={option.value}
                              type="button"
                              role="radio"
                              aria-checked={selected}
                              disabled={isPending}
                              onClick={() =>
                                approveForm.setValue(
                                  "paymentStatus",
                                  option.value as PaymentStatusOption,
                                  { shouldValidate: true },
                                )
                              }
                              className={cn(
                                "inline-flex items-center justify-center gap-2 rounded-[var(--radius-input)] px-2.5 text-xs font-medium transition-all cursor-pointer disabled:pointer-events-none disabled:opacity-50",
                                selected
                                  ? "bg-surface text-foreground shadow-[var(--shadow-soft)] dark:bg-primary dark:text-primary-foreground dark:font-bold"
                                  : "text-muted-foreground hover:text-foreground",
                              )}
                            >
                              <span
                                className={cn(
                                  "h-2 w-2 shrink-0 rounded-full",
                                  option.dotClass,
                                  selected && "dark:bg-primary-foreground",
                                )}
                              />
                              <span>{option.label}</span>
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    <div className="space-y-1.5">
                      <Label htmlFor={paymentRefId}>
                        {t("paymentReferenceLabel")}
                      </Label>
                      <Input
                        id={paymentRefId}
                        dir="auto"
                        disabled={isPending}
                        placeholder={t("paymentReferencePlaceholder")}
                        {...approveForm.register("paymentReference")}
                      />
                    </div>
                  </div>

                  <div className="space-y-1.5">
                    <Label htmlFor={notesId}>{t("notesLabel")}</Label>
                    <Textarea
                      id={notesId}
                      rows={2}
                      disabled={isPending}
                      className="resize-none"
                      placeholder={t("notesPlaceholder")}
                      {...approveForm.register("notes")}
                    />
                  </div>
                </section>
              </motion.form>
            </TabsContent>

            {/* Reject Panel */}
            <TabsContent value="reject" className="mt-4">
              <motion.form
                id={rejectFormId}
                onSubmit={rejectForm.handleSubmit(onRejectSubmit)}
                noValidate
                className="space-y-4"
                {...panelMotion}
              >
                <div
                  role="alert"
                  className="flex items-start gap-3 rounded-[var(--radius-card)] border border-destructive/30 bg-accent-red-soft/70 p-3.5 text-sm"
                >
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-destructive" />
                  <div className="space-y-1">
                    <p className="font-semibold text-foreground">
                      {t("rejectWarningTitle")}
                    </p>
                    <p className="text-xs leading-relaxed text-muted-foreground">
                      {t("rejectWarningBody", { clinic: tenant.name })}
                    </p>
                  </div>
                </div>

                <div className="space-y-2">
                  <span className="block text-xs font-medium text-muted-foreground">
                    {t("quickReasonsLabel")}
                  </span>
                  <div className="flex flex-wrap gap-1.5">
                    {quickReasons.map((preset) => (
                      <Button
                        key={preset}
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={isPending}
                        onClick={() => handleQuickReason(preset)}
                        className="h-auto whitespace-normal py-1.5 text-start text-xs font-normal"
                      >
                        {preset}
                      </Button>
                    ))}
                  </div>
                </div>

                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <Label htmlFor={rejectReasonId}>
                      {t("rejectionReasonLabel")}
                    </Label>
                    <span
                      className={cn(
                        "text-[11px] tabular-nums",
                        reasonLength >= REJECTION_REASON_MAX_LENGTH
                          ? "font-medium text-destructive"
                          : "text-muted-foreground",
                      )}
                    >
                      {reasonLength} / {REJECTION_REASON_MAX_LENGTH}
                    </span>
                  </div>
                  <Textarea
                    id={rejectReasonId}
                    rows={4}
                    maxLength={REJECTION_REASON_MAX_LENGTH}
                    disabled={isPending}
                    aria-invalid={Boolean(rejectErrors.reason)}
                    className="resize-none"
                    placeholder={t("rejectionReasonPlaceholder")}
                    {...rejectForm.register("reason")}
                  />
                  {rejectErrors.reason && (
                    <p className="text-xs text-destructive">
                      {resolveFieldError(rejectErrors.reason.message)}
                    </p>
                  )}
                </div>
              </motion.form>
            </TabsContent>
          </Tabs>
        </div>

        {/* Sticky Footer */}
        <DialogFooter className="shrink-0 flex-col gap-3 border-t border-hairline bg-surface px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between sm:px-6">
          {activeTab === "approve" ? (
            <>
              <div className="flex items-baseline justify-between gap-2 sm:flex-col sm:items-start sm:justify-center sm:gap-0">
                <span className="text-xs text-muted-foreground">
                  {t("netTotalLabel")}
                </span>
                <span className="text-base font-semibold tabular-nums text-foreground">
                  {formatCurrencyAmount(
                    pricingSummary.netTotal,
                    activeCurrency,
                    locale,
                  )}
                </span>
              </div>

              <div className="flex flex-col-reverse gap-2 sm:flex-row sm:items-center">
                <Button
                  type="button"
                  variant="outline"
                  disabled={isPending}
                  onClick={() => handleOpenChange(false)}
                  className="w-full sm:w-auto"
                >
                  {t("cancelButton")}
                </Button>
                <Button
                  type="submit"
                  form={approveFormId}
                  disabled={isPending}
                  className="w-full sm:w-auto"
                >
                  {isPending ? (
                    <>
                      <Loader2 className="me-2 h-4 w-4 animate-spin" />
                      {t("approvingButton")}
                    </>
                  ) : (
                    <>
                      <CheckCircle2 className="me-2 h-4 w-4" />
                      {t("approveButton")}
                    </>
                  )}
                </Button>
              </div>
            </>
          ) : (
            <div className="flex w-full flex-col-reverse gap-2 sm:flex-row sm:items-center sm:justify-end">
              <Button
                type="button"
                variant="outline"
                disabled={isPending}
                onClick={() => handleOpenChange(false)}
                className="w-full sm:w-auto"
              >
                {t("cancelButton")}
              </Button>
              <Button
                type="submit"
                form={rejectFormId}
                variant="destructive"
                disabled={isPending}
                className="w-full sm:w-auto"
              >
                {isPending ? (
                  <>
                    <Loader2 className="me-2 h-4 w-4 animate-spin" />
                    {t("rejectingButton")}
                  </>
                ) : (
                  <>
                    <XCircle className="me-2 h-4 w-4" />
                    {t("rejectButton")}
                  </>
                )}
              </Button>
            </div>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
