"use client";

import { useMemo, useState } from "react";
import { ArrowDown, ArrowUp, ArrowUpDown, Info, SlidersHorizontal } from "lucide-react";
import { useTranslations } from "next-intl";

import { useTenantCurrency } from "@/hooks/use-tenant-currency";
import { useBillingAnalyticsStore } from "@/stores/billing-analytics-store";
import {
  INVOICE_AGGREGATION_METRICS,
  INVOICE_GROUP_BY_DIMENSIONS,
  type BillingPageMode,
  type InvoiceAggregationMetric,
  type InvoiceGroupByDimension,
  type InvoiceGroupedRow,
} from "@/types/billing-analytics.types";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableFooter,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { cn } from "@/lib/utils";

interface InvoiceAggregationBuilderProps {
  mode: BillingPageMode;
  branchCount: number;
  groupedRows: InvoiceGroupedRow[];
  groupedTotals: InvoiceGroupedRow;
  printMode?: boolean;
}

type SortKey = "label" | InvoiceAggregationMetric;

const METRIC_LABEL_KEYS: Record<InvoiceAggregationMetric, string> = {
  count: "metricCount",
  gross: "metricGross",
  insurance: "metricInsurance",
  net: "metricNet",
  paid: "metricPaid",
  outstanding: "metricOutstanding",
  average: "metricAverage",
  collection_rate: "metricCollectionRate",
};

function getMetricNumericValue(
  row: InvoiceGroupedRow,
  metric: InvoiceAggregationMetric,
): number {
  switch (metric) {
    case "count":
      return row.count;
    case "gross":
      return row.gross;
    case "insurance":
      return row.insurance;
    case "net":
      return row.net;
    case "paid":
      return row.paid;
    case "outstanding":
      return row.outstanding;
    case "average":
      return row.average;
    case "collection_rate":
      return row.collectionRate;
  }
}

export function InvoiceAggregationBuilder({
  mode,
  branchCount,
  groupedRows,
  groupedTotals,
  printMode = false,
}: InvoiceAggregationBuilderProps) {
  const t = useTranslations("admin.billing");
  const { formatMoney } = useTenantCurrency();
  const { groupBy, selectedMetrics, setGroupBy, toggleMetric } =
    useBillingAnalyticsStore();

  const [sortKey, setSortKey] = useState<SortKey | null>(null);
  const [sortDir, setSortDir] = useState<"asc" | "desc">("desc");

  const availableDimensions = useMemo(() => {
    return INVOICE_GROUP_BY_DIMENSIONS.filter((dim) => {
      if (dim === "branch" && (mode === "staff" || branchCount <= 1)) {
        return false;
      }
      return true;
    });
  }, [mode, branchCount]);

  const resolveRowLabel = (row: InvoiceGroupedRow): string => {
    if (row.labelKind === "status") {
      return t(`filters.status${capitalize(row.key)}` as never);
    }
    if (row.labelKind === "category") {
      return t(`categories.${row.key}` as never);
    }
    if (row.labelKind === "payment_method") {
      return t(`paymentMethods.${row.key}` as never);
    }
    if (row.labelKind === "unassigned") return t("aggregations.unassigned");
    if (row.labelKind === "self_pay") return t("aggregations.selfPay");
    if (row.labelKind === "unpaid") return t("charts.unpaid");
    return row.label;
  };

  const sortedRows = useMemo(() => {
    if (!sortKey) return groupedRows;
    const copy = [...groupedRows];
    copy.sort((a, b) => {
      if (sortKey === "label") {
        const cmp = a.label.localeCompare(b.label);
        return sortDir === "asc" ? cmp : -cmp;
      }
      const va = getMetricNumericValue(a, sortKey);
      const vb = getMetricNumericValue(b, sortKey);
      return sortDir === "asc" ? va - vb : vb - va;
    });
    return copy;
  }, [groupedRows, sortKey, sortDir]);

  const handleSort = (key: SortKey) => {
    if (printMode) return;
    if (sortKey === key) {
      setSortDir((prev) => (prev === "asc" ? "desc" : "asc"));
    } else {
      setSortKey(key);
      setSortDir(key === "label" ? "asc" : "desc");
    }
  };

  const formatMetricCell = (
    row: InvoiceGroupedRow,
    metric: InvoiceAggregationMetric,
  ): string => {
    const val = getMetricNumericValue(row, metric);
    if (metric === "count") return val.toLocaleString();
    if (metric === "collection_rate") return `${val.toFixed(1)}%`;
    return formatMoney(val);
  };

  const renderSortIcon = (key: SortKey) => {
    if (printMode) return null;
    if (sortKey !== key) {
      return <ArrowUpDown className="ms-1 inline h-3 w-3 opacity-40" />;
    }
    return sortDir === "asc" ? (
      <ArrowUp className="ms-1 inline h-3 w-3" />
    ) : (
      <ArrowDown className="ms-1 inline h-3 w-3" />
    );
  };

  return (
    <Card elevated className="py-0 print-avoid-break">
      <CardHeader className="flex flex-wrap items-center justify-between gap-3 px-4 pt-4 pb-3">
        <div>
          <CardTitle className="text-sm font-semibold">
            {t("aggregations.title")}
          </CardTitle>
          {groupBy === "category" && (
            <p className="mt-1 flex items-center gap-1.5 text-[11px] text-muted-foreground">
              <Info className="h-3.5 w-3.5 shrink-0 text-primary" />
              <span>{t("aggregations.categoryAllocationHint")}</span>
            </p>
          )}
        </div>

        {!printMode && (
          <div className="flex flex-wrap items-center gap-2">
            {/* Group By Selector */}
            <div className="flex items-center gap-2">
              <span className="text-xs text-muted-foreground">
                {t("aggregations.groupByLabel")}
              </span>
              <Select
                value={groupBy}
                onValueChange={(val) => {
                  setGroupBy(val as InvoiceGroupByDimension);
                  setSortKey(null);
                }}
              >
                <SelectTrigger className="h-8 w-[180px] text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {availableDimensions.map((dim) => (
                    <SelectItem key={dim} value={dim}>
                      {t(`aggregations.dimensions.${dim}`)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            {/* Metrics Multi-Toggle */}
            <Popover>
              <PopoverTrigger asChild>
                <Button variant="outline" size="sm" className="h-8 gap-1.5 text-xs">
                  <SlidersHorizontal className="h-3.5 w-3.5" />
                  <span>{t("aggregations.metricsLabel")}</span>
                  <Badge variant="secondary" className="px-1.5 py-0 text-[10px]">
                    {selectedMetrics.length}
                  </Badge>
                </Button>
              </PopoverTrigger>
              <PopoverContent className="w-56 p-2" align="end">
                <div className="space-y-1">
                  {INVOICE_AGGREGATION_METRICS.map((metric) => {
                    const checked = selectedMetrics.includes(metric);
                    const disabled = checked && selectedMetrics.length <= 1;
                    return (
                      <label
                        key={metric}
                        className={cn(
                          "flex items-center gap-2 rounded-sm px-2 py-1.5 text-sm",
                          disabled
                            ? "cursor-not-allowed opacity-60"
                            : "cursor-pointer hover:bg-accent",
                        )}
                      >
                        <Checkbox
                          checked={checked}
                          disabled={disabled}
                          onCheckedChange={() => toggleMetric(metric)}
                        />
                        <span>
                          {t(`aggregations.${METRIC_LABEL_KEYS[metric]}`)}
                        </span>
                      </label>
                    );
                  })}
                </div>
              </PopoverContent>
            </Popover>
          </div>
        )}
      </CardHeader>

      <CardContent className="px-4 pb-4">
        <div className="overflow-x-auto rounded-md border border-hairline">
          <Table>
            <TableHeader>
              <TableRow className="bg-muted/40">
                <TableHead
                  className={cn(
                    "whitespace-nowrap text-xs font-semibold",
                    !printMode && "cursor-pointer select-none",
                  )}
                  onClick={() => handleSort("label")}
                >
                  {t(`aggregations.dimensions.${groupBy}`)}
                  {renderSortIcon("label")}
                </TableHead>
                {selectedMetrics.map((metric) => (
                  <TableHead
                    key={metric}
                    className={cn(
                      "whitespace-nowrap text-end text-xs font-semibold",
                      !printMode && "cursor-pointer select-none",
                    )}
                    onClick={() => handleSort(metric)}
                  >
                    {t(`aggregations.${METRIC_LABEL_KEYS[metric]}`)}
                    {renderSortIcon(metric)}
                  </TableHead>
                ))}
              </TableRow>
            </TableHeader>
            <TableBody>
              {sortedRows.length === 0 ? (
                <TableRow>
                  <TableCell
                    colSpan={1 + selectedMetrics.length}
                    className="h-20 text-center text-xs text-muted-foreground"
                  >
                    {t("analytics.noData")}
                  </TableCell>
                </TableRow>
              ) : (
                sortedRows.map((row) => (
                  <TableRow key={row.key}>
                    <TableCell className="font-medium text-sm">
                      {resolveRowLabel(row)}
                    </TableCell>
                    {selectedMetrics.map((metric) => (
                      <TableCell
                        key={metric}
                        className={cn(
                          "text-end font-mono text-xs tabular-nums",
                          metric === "outstanding" &&
                            row.outstanding > 0 &&
                            "text-amber-600 dark:text-accent-yellow",
                          metric === "paid" &&
                            row.paid > 0 &&
                            "text-emerald-600 dark:text-accent-green",
                        )}
                      >
                        {formatMetricCell(row, metric)}
                      </TableCell>
                    ))}
                  </TableRow>
                ))
              )}
            </TableBody>
            {sortedRows.length > 0 && (
              <TableFooter>
                <TableRow className="bg-muted/60 font-bold">
                  <TableCell className="text-sm">
                    {t("aggregations.totalsRow")}
                  </TableCell>
                  {selectedMetrics.map((metric) => (
                    <TableCell
                      key={metric}
                      className="text-end font-mono text-xs font-bold tabular-nums"
                    >
                      {formatMetricCell(groupedTotals, metric)}
                    </TableCell>
                  ))}
                </TableRow>
              </TableFooter>
            )}
          </Table>
        </div>
      </CardContent>
    </Card>
  );
}

function capitalize(value: string): string {
  if (!value) return "";
  return value.charAt(0).toUpperCase() + value.slice(1);
}
