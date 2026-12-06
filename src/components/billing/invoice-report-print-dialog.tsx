"use client";

import { useEffect, useState } from "react";
import { format } from "date-fns";
import { Printer } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";

import { computeInvoiceFinancials } from "@/lib/billing-analytics";
import { useTenantCurrency } from "@/hooks/use-tenant-currency";
import { useBillingAnalyticsStore } from "@/stores/billing-analytics-store";
import type {
  BillingPageMode,
  InvoiceAnalyticsResponse,
} from "@/types/billing-analytics.types";
import { InvoiceAggregationBuilder } from "@/components/billing/invoice-aggregation-builder";
import { InvoiceAnalyticsCharts } from "@/components/billing/invoice-analytics-charts";
import { InvoiceKpiStrip } from "@/components/billing/invoice-kpi-strip";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Separator } from "@/components/ui/separator";

interface InvoiceReportPrintDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  mode: BillingPageMode;
  clinicName?: string | null;
  branchName?: string | null;
  branchCount: number;
  analytics?: InvoiceAnalyticsResponse;
}

export function InvoiceReportPrintDialog({
  open,
  onOpenChange,
  mode,
  clinicName,
  branchName,
  branchCount,
  analytics,
}: InvoiceReportPrintDialogProps) {
  const t = useTranslations("admin.billing");
  const locale = useLocale();
  const { formatMoney } = useTenantCurrency();
  const filters = useBillingAnalyticsStore();

  const [includeKpis, setIncludeKpis] = useState(true);
  const [includeCharts, setIncludeCharts] = useState(true);
  const [includeAggregations, setIncludeAggregations] = useState(true);
  const [includeInvoices, setIncludeInvoices] = useState(true);

  useEffect(() => {
    return () => {
      delete document.body.dataset.printingInvoiceReport;
    };
  }, []);

  const handlePrint = () => {
    document.body.dataset.printingInvoiceReport = "true";
    const cleanup = () => {
      delete document.body.dataset.printingInvoiceReport;
      window.removeEventListener("afterprint", cleanup);
    };
    window.addEventListener("afterprint", cleanup);
    window.print();
  };

  const activeFilterBadges: string[] = [
    `${t("filters.dateRange")}: ${t(`filters.presets.${filters.datePreset}`)}`,
  ];
  if (filters.statuses.length > 0) {
    activeFilterBadges.push(
      `${t("filters.status")}: ${filters.statuses.join(", ")}`,
    );
  }
  if (filters.paymentMethods.length > 0) {
    activeFilterBadges.push(
      `${t("filters.paymentMethod")}: ${filters.paymentMethods.map((m) => t(`paymentMethods.${m}`)).join(", ")}`,
    );
  }
  if (filters.categories.length > 0) {
    activeFilterBadges.push(
      `${t("filters.category")}: ${filters.categories.map((c) => t(`categories.${c}`)).join(", ")}`,
    );
  }
  if (filters.onlyMine) {
    activeFilterBadges.push(t("filters.myInvoices"));
  }
  if (filters.search) {
    activeFilterBadges.push(`"${filters.search}"`);
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[92vh] max-w-5xl overflow-y-auto print:max-h-none print:max-w-none print:border-0 print:shadow-none">
        <DialogHeader className="print:hidden">
          <DialogTitle>{t("reportPrint.title")}</DialogTitle>
          <DialogDescription>{t("reportPrint.subtitle")}</DialogDescription>
        </DialogHeader>

        {/* Section Toggles */}
        <div className="flex flex-wrap items-center gap-4 rounded-md border border-hairline bg-muted/30 px-3 py-2 text-xs print:hidden">
          <label className="flex cursor-pointer items-center gap-2">
            <Checkbox
              checked={includeKpis}
              onCheckedChange={(v) => setIncludeKpis(Boolean(v))}
            />
            <span>{t("reportPrint.includeKpis")}</span>
          </label>
          <label className="flex cursor-pointer items-center gap-2">
            <Checkbox
              checked={includeCharts}
              onCheckedChange={(v) => setIncludeCharts(Boolean(v))}
            />
            <span>{t("reportPrint.includeCharts")}</span>
          </label>
          <label className="flex cursor-pointer items-center gap-2">
            <Checkbox
              checked={includeAggregations}
              onCheckedChange={(v) => setIncludeAggregations(Boolean(v))}
            />
            <span>{t("reportPrint.includeAggregations")}</span>
          </label>
          <label className="flex cursor-pointer items-center gap-2">
            <Checkbox
              checked={includeInvoices}
              onCheckedChange={(v) => setIncludeInvoices(Boolean(v))}
            />
            <span>{t("reportPrint.includeInvoices")}</span>
          </label>
        </div>

        {analytics && (
          <div
            id="printable-invoice-report"
            dir={locale === "ar" ? "rtl" : "ltr"}
            className="space-y-5 rounded-lg border border-hairline bg-background p-5 print:border-0 print:p-0"
          >
            {/* Report Header */}
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div>
                <h2 className="text-xl font-bold tracking-tight">
                  {clinicName || t("title")}
                </h2>
                {branchName && (
                  <p className="text-xs text-muted-foreground">{branchName}</p>
                )}
                <p className="mt-1 text-sm font-semibold text-primary">
                  {t("reportPrint.reportHeading")}
                </p>
              </div>
              <div className="text-end text-xs text-muted-foreground">
                <p>
                  {t("reportPrint.generatedAt")}:{" "}
                  {format(new Date(), "MMM d, yyyy HH:mm")}
                </p>
                <p>
                  {t("reportPrint.matchingCount", {
                    count: analytics.totalMatchingCount,
                  })}
                </p>
              </div>
            </div>

            <div className="flex flex-wrap gap-1.5">
              {activeFilterBadges.map((label, idx) => (
                <Badge key={idx} variant="secondary" className="text-[11px]">
                  {label}
                </Badge>
              ))}
            </div>

            <Separator />

            {includeKpis && (
              <InvoiceKpiStrip
                kpis={analytics.kpis}
                cancelledExcludedByDefault={analytics.cancelledExcludedByDefault}
              />
            )}

            {includeCharts && (
              <InvoiceAnalyticsCharts
                trendSeries={analytics.trendSeries}
                trendGranularity={analytics.trendGranularity}
                statusBreakdown={analytics.statusBreakdown}
                paymentMethodBreakdown={analytics.paymentMethodBreakdown}
                categoryBreakdown={analytics.categoryBreakdown}
                printMode
              />
            )}

            {includeAggregations && (
              <InvoiceAggregationBuilder
                mode={mode}
                branchCount={branchCount}
                groupedRows={analytics.groupedRows}
                groupedTotals={analytics.groupedTotals}
                printMode
              />
            )}

            {includeInvoices && (
              <div className="space-y-2 print-avoid-break">
                <h3 className="text-sm font-semibold">
                  {t("reportPrint.invoiceListHeading")}
                </h3>
                <div className="overflow-hidden rounded-md border border-hairline">
                  <table className="w-full text-xs">
                    <thead className="bg-muted/50 text-muted-foreground">
                      <tr>
                        <th className="px-2.5 py-2 text-start">
                          {t("table.invoice")}
                        </th>
                        <th className="px-2.5 py-2 text-start">
                          {t("table.patient")}
                        </th>
                        <th className="px-2.5 py-2 text-start">
                          {t("table.date")}
                        </th>
                        <th className="px-2.5 py-2 text-start">
                          {t("table.status")}
                        </th>
                        <th className="px-2.5 py-2 text-end">
                          {t("analytics.kpiGross")}
                        </th>
                        <th className="px-2.5 py-2 text-end">
                          {t("table.insurance")}
                        </th>
                        <th className="px-2.5 py-2 text-end">
                          {t("table.patientPays")}
                        </th>
                        <th className="px-2.5 py-2 text-end">
                          {t("table.paid")}
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y">
                      {analytics.invoices.map((inv) => {
                        const fin = computeInvoiceFinancials(inv);
                        const patientName = inv.patients
                          ? `${inv.patients.first_name ?? ""} ${inv.patients.last_name ?? ""}`.trim() ||
                            t("table.walkIn")
                          : t("table.walkIn");
                        return (
                          <tr key={inv.id} className="print-avoid-break">
                            <td className="px-2.5 py-1.5 font-mono">
                              {inv.invoice_number ||
                                inv.id.slice(0, 8).toUpperCase()}
                            </td>
                            <td className="px-2.5 py-1.5">{patientName}</td>
                            <td className="px-2.5 py-1.5">
                              {format(new Date(inv.created_at), "MMM d, yyyy")}
                            </td>
                            <td className="px-2.5 py-1.5 capitalize">
                              {inv.status}
                            </td>
                            <td className="px-2.5 py-1.5 text-end font-mono tabular-nums">
                              {formatMoney(fin.gross)}
                            </td>
                            <td className="px-2.5 py-1.5 text-end font-mono tabular-nums">
                              {formatMoney(fin.insurance)}
                            </td>
                            <td className="px-2.5 py-1.5 text-end font-mono tabular-nums">
                              {formatMoney(fin.net)}
                            </td>
                            <td className="px-2.5 py-1.5 text-end font-mono tabular-nums">
                              {formatMoney(fin.paid)}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </div>
        )}

        <DialogFooter className="print:hidden">
          <Button
            type="button"
            variant="outline"
            onClick={() => onOpenChange(false)}
          >
            {t("reportPrint.close")}
          </Button>
          <Button
            type="button"
            disabled={!analytics}
            onClick={handlePrint}
          >
            <Printer className="me-2 h-4 w-4" />
            {t("actions.printPdf")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
