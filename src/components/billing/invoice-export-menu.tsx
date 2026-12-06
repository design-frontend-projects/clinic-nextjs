"use client";

import { useState } from "react";
import { FileSpreadsheet, Loader2, Printer } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { toast } from "sonner";

import { useBillingAnalyticsStore } from "@/stores/billing-analytics-store";
import type { BillingPageMode } from "@/types/billing-analytics.types";
import { Button } from "@/components/ui/button";

interface InvoiceExportMenuProps {
  mode: BillingPageMode;
  onOpenPrintReport: () => void;
  disabled?: boolean;
}

export function InvoiceExportMenu({
  mode,
  onOpenPrintReport,
  disabled = false,
}: InvoiceExportMenuProps) {
  const t = useTranslations("admin.billing.export");
  const locale = useLocale();
  const [isExporting, setIsExporting] = useState(false);

  const handleExportExcel = async () => {
    const state = useBillingAnalyticsStore.getState();
    setIsExporting(true);
    try {
      const response = await fetch("/api/billing/export", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode,
          search: state.search,
          datePreset: state.datePreset,
          dateFrom: state.dateFrom,
          dateTo: state.dateTo,
          statuses: state.statuses,
          paymentMethods: state.paymentMethods,
          categories: state.categories,
          insuranceMode: state.insuranceMode,
          insuranceProviderId: state.insuranceProviderId,
          creatorId: state.creatorId,
          onlyMine: state.onlyMine,
          branchId: state.branchId,
          minAmount: state.minAmount,
          maxAmount: state.maxAmount,
          groupBy: state.groupBy,
          metrics: state.selectedMetrics,
          locale: locale === "ar" ? "ar" : "en",
          includeLineItems: true,
        }),
      });

      if (!response.ok) {
        const errBody = await response.json().catch(() => null);
        throw new Error(errBody?.error || t("error"));
      }

      const blob = await response.blob();
      const disposition = response.headers.get("Content-Disposition") || "";
      const filenameMatch = disposition.match(/filename="?([^"]+)"?/i);
      const filename = filenameMatch?.[1] || "invoices-report.xlsx";

      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = filename;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);
      toast.success(t("success"));
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t("error"));
    } finally {
      setIsExporting(false);
    }
  };

  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={disabled || isExporting}
        onClick={handleExportExcel}
      >
        {isExporting ? (
          <Loader2 className="me-2 h-4 w-4 animate-spin" />
        ) : (
          <FileSpreadsheet className="me-2 h-4 w-4 text-emerald-600" />
        )}
        {isExporting ? t("exporting") : t("exportExcel")}
      </Button>

      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={disabled}
        onClick={onOpenPrintReport}
      >
        <Printer className="me-2 h-4 w-4" />
        {t("printPdf")}
      </Button>
    </div>
  );
}
