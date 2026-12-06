"use client";

import {
  AlertCircle,
  Calculator,
  CheckCircle2,
  Receipt,
  ShieldCheck,
} from "lucide-react";
import { useTranslations } from "next-intl";

import { useTenantCurrency } from "@/hooks/use-tenant-currency";
import type { InvoiceKpiSummary } from "@/types/billing-analytics.types";
import { Card, CardContent } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

interface InvoiceKpiStripProps {
  kpis?: InvoiceKpiSummary;
  cancelledExcludedByDefault?: boolean;
  isLoading?: boolean;
}

export function InvoiceKpiStrip({
  kpis,
  cancelledExcludedByDefault = true,
  isLoading = false,
}: InvoiceKpiStripProps) {
  const t = useTranslations("admin.billing.analytics");
  const { formatMoney } = useTenantCurrency();

  if (isLoading || !kpis) {
    return (
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
        {Array.from({ length: 5 }).map((_, idx) => (
          <Card key={idx} elevated className="py-0">
            <CardContent className="space-y-2 p-4">
              <Skeleton className="h-3.5 w-24" />
              <Skeleton className="h-7 w-28" />
              <Skeleton className="h-3 w-32" />
            </CardContent>
          </Card>
        ))}
      </div>
    );
  }

  const insurancePct =
    kpis.totalGross > 0
      ? Math.round((kpis.totalInsurance / kpis.totalGross) * 1000) / 10
      : 0;

  const cards = [
    {
      key: "gross",
      title: t("kpiGross"),
      value: formatMoney(kpis.totalGross),
      subtitle:
        cancelledExcludedByDefault && kpis.cancelledCount > 0
          ? t("kpiInvoicesWithCancelled", {
              count: kpis.activeInvoices,
              cancelled: kpis.cancelledCount,
            })
          : t("kpiInvoiceCount", { count: kpis.activeInvoices }),
      icon: Receipt,
      tone: "text-primary",
    },
    {
      key: "insurance",
      title: t("kpiInsurance"),
      value: formatMoney(kpis.totalInsurance),
      subtitle: t("kpiShareOfGross", { percent: insurancePct }),
      icon: ShieldCheck,
      tone: "text-emerald-600 dark:text-accent-green",
    },
    {
      key: "collected",
      title: t("kpiCollected"),
      value: formatMoney(kpis.totalPaid),
      subtitle: t("kpiCollectionRate", { rate: kpis.collectionRate }),
      icon: CheckCircle2,
      tone: "text-accent-green",
    },
    {
      key: "outstanding",
      title: t("kpiOutstanding"),
      value: formatMoney(kpis.totalOutstanding),
      subtitle: t("kpiUnpaidCount", { count: kpis.unpaidCount }),
      icon: AlertCircle,
      tone:
        kpis.totalOutstanding > 0
          ? "text-amber-600 dark:text-accent-yellow"
          : "text-muted-foreground",
    },
    {
      key: "average",
      title: t("kpiAverage"),
      value: formatMoney(kpis.averageInvoice),
      subtitle: t("kpiStatusBreakdown", {
        paid: kpis.paidCount,
        issued: kpis.issuedCount,
        draft: kpis.draftCount,
      }),
      icon: Calculator,
      tone: "text-sky-600 dark:text-accent-blue",
    },
  ];

  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
      {cards.map((card) => {
        const Icon = card.icon;
        return (
          <Card
            key={card.key}
            elevated
            className="relative overflow-hidden py-0 print-avoid-break"
          >
            <CardContent className="p-4">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0 space-y-1">
                  <p className="text-xs font-medium text-muted-foreground">
                    {card.title}
                  </p>
                  <p className="truncate text-xl font-bold tracking-tight tabular-nums text-foreground">
                    {card.value}
                  </p>
                  <p className="truncate text-[11px] text-muted-foreground">
                    {card.subtitle}
                  </p>
                </div>
                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[var(--radius-button)] border border-hairline-soft bg-canvas-soft dark:border-hairline dark:bg-surface-elevated">
                  <Icon className={cn("h-4 w-4", card.tone)} />
                </div>
              </div>
            </CardContent>
          </Card>
        );
      })}
    </div>
  );
}
