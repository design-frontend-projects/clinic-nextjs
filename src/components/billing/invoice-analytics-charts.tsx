"use client";

import { useMemo } from "react";
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Pie,
  PieChart,
  XAxis,
  YAxis,
} from "recharts";
import { useTranslations } from "next-intl";

import { useTenantCurrency } from "@/hooks/use-tenant-currency";
import { useBillingAnalyticsStore } from "@/stores/billing-analytics-store";
import type {
  InvoiceBreakdownSlice,
  InvoiceCategorySlice,
  InvoiceTrendPoint,
} from "@/types/billing-analytics.types";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
  type ChartConfig,
} from "@/components/ui/chart";
import { Skeleton } from "@/components/ui/skeleton";

interface InvoiceAnalyticsChartsProps {
  trendSeries: InvoiceTrendPoint[];
  trendGranularity: "day" | "week" | "month";
  statusBreakdown: InvoiceBreakdownSlice[];
  paymentMethodBreakdown: InvoiceBreakdownSlice[];
  categoryBreakdown: InvoiceCategorySlice[];
  isLoading?: boolean;
  printMode?: boolean;
}

const PALETTE = [
  "var(--chart-1)",
  "var(--chart-4)",
  "var(--chart-2)",
  "var(--chart-3)",
  "var(--chart-5)",
  "var(--muted-foreground)",
];

const STATUS_COLORS: Record<string, string> = {
  paid: "var(--chart-4)",
  issued: "var(--chart-1)",
  draft: "var(--chart-3)",
  cancelled: "var(--destructive)",
};

export function InvoiceAnalyticsCharts({
  trendSeries,
  trendGranularity,
  statusBreakdown,
  paymentMethodBreakdown,
  categoryBreakdown,
  isLoading = false,
  printMode = false,
}: InvoiceAnalyticsChartsProps) {
  const t = useTranslations("admin.billing");
  const { formatMoney } = useTenantCurrency();
  const { donutMode, setDonutMode } = useBillingAnalyticsStore();

  const trendConfig: ChartConfig = useMemo(
    () => ({
      gross: {
        label: t("charts.grossBilled"),
        color: "var(--chart-1)",
      },
      paid: {
        label: t("charts.collected"),
        color: "var(--chart-4)",
      },
    }),
    [t],
  );

  const categoryConfig: ChartConfig = useMemo(
    () => ({
      gross: {
        label: t("charts.revenue"),
        color: "var(--chart-2)",
      },
    }),
    [t],
  );

  const donutData = useMemo(() => {
    const source =
      donutMode === "status" ? statusBreakdown : paymentMethodBreakdown;
    return source.map((slice, index) => {
      const displayName =
        donutMode === "status"
          ? t(`filters.status${capitalize(slice.key)}` as never)
          : slice.key === "unpaid"
            ? t("charts.unpaid")
            : t(`paymentMethods.${slice.key}` as never);
      const fill =
        donutMode === "status"
          ? STATUS_COLORS[slice.key] ?? PALETTE[index % PALETTE.length]
          : slice.key === "unpaid"
            ? "var(--chart-3)"
            : PALETTE[index % PALETTE.length];
      return {
        ...slice,
        displayName,
        fill,
        metricValue: donutMode === "status" ? slice.count : slice.amount,
      };
    });
  }, [donutMode, statusBreakdown, paymentMethodBreakdown, t]);

  const categoryData = useMemo(
    () =>
      categoryBreakdown.slice(0, 6).map((item) => ({
        ...item,
        label: t(`categories.${item.category}`),
      })),
    [categoryBreakdown, t],
  );

  const donutConfig: ChartConfig = useMemo(() => {
    const cfg: ChartConfig = {};
    for (const item of donutData) {
      cfg[item.key] = { label: item.displayName, color: item.fill };
    }
    return cfg;
  }, [donutData]);

  if (isLoading) {
    return (
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        {Array.from({ length: 3 }).map((_, idx) => (
          <Card key={idx} className="py-0">
            <CardContent className="space-y-3 p-4">
              <Skeleton className="h-4 w-36" />
              <Skeleton className="h-[190px] w-full" />
            </CardContent>
          </Card>
        ))}
      </div>
    );
  }

  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
      {/* 1. Revenue & Collection Trend */}
      <Card elevated className="py-0 print-avoid-break">
        <CardHeader className="flex flex-row items-center justify-between space-y-0 px-4 pt-4 pb-2">
          <CardTitle className="text-sm font-semibold">
            {t("charts.trendTitle")}
          </CardTitle>
          <span className="text-[11px] capitalize text-muted-foreground">
            {t(`charts.granularity.${trendGranularity}`)}
          </span>
        </CardHeader>
        <CardContent className="px-4 pb-4">
          {trendSeries.length === 0 ? (
            <div className="flex h-[195px] items-center justify-center text-xs text-muted-foreground">
              {t("analytics.noData")}
            </div>
          ) : (
            <ChartContainer config={trendConfig} className="h-[195px] w-full">
              <AreaChart
                data={trendSeries}
                margin={{ top: 8, right: 8, left: 0, bottom: 0 }}
              >
                <defs>
                  <linearGradient id="fillGross" x1="0" y1="0" x2="0" y2="1">
                    <stop
                      offset="5%"
                      stopColor="var(--color-gross)"
                      stopOpacity={0.32}
                    />
                    <stop
                      offset="95%"
                      stopColor="var(--color-gross)"
                      stopOpacity={0.02}
                    />
                  </linearGradient>
                  <linearGradient id="fillPaid" x1="0" y1="0" x2="0" y2="1">
                    <stop
                      offset="5%"
                      stopColor="var(--color-paid)"
                      stopOpacity={0.35}
                    />
                    <stop
                      offset="95%"
                      stopColor="var(--color-paid)"
                      stopOpacity={0.02}
                    />
                  </linearGradient>
                </defs>
                <CartesianGrid vertical={false} strokeDasharray="3 3" />
                <XAxis
                  dataKey="label"
                  tickLine={false}
                  axisLine={false}
                  tickMargin={6}
                  minTickGap={18}
                  fontSize={11}
                />
                <ChartTooltip
                  content={
                    <ChartTooltipContent
                      formatter={(val, name) => (
                        <div className="flex w-full items-center justify-between gap-3">
                          <span className="text-muted-foreground">
                            {name === "gross"
                              ? t("charts.grossBilled")
                              : t("charts.collected")}
                          </span>
                          <span className="font-mono font-semibold tabular-nums">
                            {formatMoney(Number(val))}
                          </span>
                        </div>
                      )}
                    />
                  }
                />
                <Area
                  type="monotone"
                  dataKey="gross"
                  stroke="var(--color-gross)"
                  fill="url(#fillGross)"
                  strokeWidth={2}
                  isAnimationActive={!printMode}
                />
                <Area
                  type="monotone"
                  dataKey="paid"
                  stroke="var(--color-paid)"
                  fill="url(#fillPaid)"
                  strokeWidth={2}
                  isAnimationActive={!printMode}
                />
              </AreaChart>
            </ChartContainer>
          )}
        </CardContent>
      </Card>

      {/* 2. Status / Payment Method Donut */}
      <Card elevated className="py-0 print-avoid-break">
        <CardHeader className="flex flex-row items-center justify-between gap-2 space-y-0 px-4 pt-4 pb-2">
          <CardTitle className="text-sm font-semibold">
            {donutMode === "status"
              ? t("charts.byStatus")
              : t("charts.byPaymentMethod")}
          </CardTitle>
          {!printMode && (
            <div className="flex items-center rounded-md border border-hairline bg-canvas-soft p-0.5">
              <Button
                type="button"
                variant={donutMode === "status" ? "default" : "ghost"}
                size="sm"
                className="h-6 px-2 text-[11px]"
                onClick={() => setDonutMode("status")}
              >
                {t("charts.toggleStatus")}
              </Button>
              <Button
                type="button"
                variant={donutMode === "payment_method" ? "default" : "ghost"}
                size="sm"
                className="h-6 px-2 text-[11px]"
                onClick={() => setDonutMode("payment_method")}
              >
                {t("charts.togglePayment")}
              </Button>
            </div>
          )}
        </CardHeader>
        <CardContent className="px-4 pb-4">
          {donutData.length === 0 ? (
            <div className="flex h-[195px] items-center justify-center text-xs text-muted-foreground">
              {t("analytics.noData")}
            </div>
          ) : (
            <div className="grid grid-cols-1 items-center gap-2 sm:grid-cols-2">
              <ChartContainer
                config={donutConfig}
                className="mx-auto h-[175px] w-full max-w-[180px]"
              >
                <PieChart>
                  <ChartTooltip
                    content={
                      <ChartTooltipContent
                        hideLabel
                        formatter={(val, _name, item) => (
                          <div className="flex w-full items-center justify-between gap-3">
                            <span className="text-muted-foreground">
                              {item?.payload?.displayName}
                            </span>
                            <span className="font-mono font-semibold tabular-nums">
                              {donutMode === "status"
                                ? `${val} (${item?.payload?.share}%)`
                                : formatMoney(Number(val))}
                            </span>
                          </div>
                        )}
                      />
                    }
                  />
                  <Pie
                    data={donutData}
                    dataKey="metricValue"
                    nameKey="displayName"
                    innerRadius={44}
                    outerRadius={70}
                    paddingAngle={2}
                    isAnimationActive={!printMode}
                  >
                    {donutData.map((entry) => (
                      <Cell key={entry.key} fill={entry.fill} />
                    ))}
                  </Pie>
                </PieChart>
              </ChartContainer>

              <div className="space-y-1.5 text-xs">
                {donutData.slice(0, 5).map((entry) => (
                  <div
                    key={entry.key}
                    className="flex items-center justify-between gap-2"
                  >
                    <div className="flex min-w-0 items-center gap-1.5">
                      <span
                        className="h-2.5 w-2.5 shrink-0 rounded-[2px]"
                        style={{ backgroundColor: entry.fill }}
                      />
                      <span className="truncate text-muted-foreground">
                        {entry.displayName}
                      </span>
                    </div>
                    <span className="shrink-0 font-mono font-medium tabular-nums">
                      {donutMode === "status"
                        ? `${entry.count} (${entry.share}%)`
                        : formatMoney(entry.amount)}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      {/* 3. Service Categories Horizontal Bar */}
      <Card elevated className="py-0 print-avoid-break">
        <CardHeader className="px-4 pt-4 pb-2">
          <CardTitle className="text-sm font-semibold">
            {t("charts.byCategory")}
          </CardTitle>
        </CardHeader>
        <CardContent className="px-4 pb-4">
          {categoryData.length === 0 ? (
            <div className="flex h-[195px] items-center justify-center text-xs text-muted-foreground">
              {t("analytics.noData")}
            </div>
          ) : (
            <ChartContainer config={categoryConfig} className="h-[195px] w-full">
              <BarChart
                data={categoryData}
                layout="vertical"
                margin={{ top: 4, right: 12, left: 4, bottom: 4 }}
              >
                <CartesianGrid horizontal={false} strokeDasharray="3 3" />
                <XAxis type="number" hide />
                <YAxis
                  dataKey="label"
                  type="category"
                  width={92}
                  tickLine={false}
                  axisLine={false}
                  fontSize={11}
                />
                <ChartTooltip
                  content={
                    <ChartTooltipContent
                      hideLabel
                      formatter={(val, _name, item) => (
                        <div className="flex w-full items-center justify-between gap-3">
                          <span className="text-muted-foreground">
                            {item?.payload?.label}
                          </span>
                          <span className="font-mono font-semibold tabular-nums">
                            {formatMoney(Number(val))}
                          </span>
                        </div>
                      )}
                    />
                  }
                />
                <Bar
                  dataKey="gross"
                  fill="var(--color-gross)"
                  radius={[0, 4, 4, 0]}
                  barSize={18}
                  isAnimationActive={!printMode}
                />
              </BarChart>
            </ChartContainer>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

function capitalize(value: string): string {
  if (!value) return "";
  return value.charAt(0).toUpperCase() + value.slice(1);
}
