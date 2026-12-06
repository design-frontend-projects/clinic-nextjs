"use client";

import { useEffect, useMemo, useState } from "react";
import { format } from "date-fns";
import { AnimatePresence, motion } from "framer-motion";
import {
  CalendarDays,
  ChevronDown,
  Filter,
  RotateCcw,
  Search,
  UserCheck,
  X,
} from "lucide-react";
import { useTranslations } from "next-intl";
import type { DateRange } from "react-day-picker";

import {
  BILLING_ITEM_CATEGORIES,
  PAYMENT_METHODS,
} from "@/types/billing.types";
import {
  INSURANCE_FILTER_MODES,
  INVOICE_DATE_PRESETS,
  INVOICE_STATUSES,
  type BillingPageMode,
  type InvoiceAnalyticsFilterOptions,
  type InvoiceDatePreset,
  type InsuranceFilterMode,
} from "@/types/billing-analytics.types";
import {
  DEFAULT_INVOICE_FILTERS,
  useBillingAnalyticsStore,
} from "@/stores/billing-analytics-store";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Calendar } from "@/components/ui/calendar";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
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
import { cn } from "@/lib/utils";

interface InvoiceFilterBarProps {
  mode: BillingPageMode;
  options?: InvoiceAnalyticsFilterOptions;
}

export function InvoiceFilterBar({ mode, options }: InvoiceFilterBarProps) {
  const t = useTranslations("admin.billing");
  const {
    search,
    datePreset,
    dateFrom,
    dateTo,
    statuses,
    paymentMethods,
    categories,
    insuranceMode,
    insuranceProviderId,
    creatorId,
    onlyMine,
    branchId,
    minAmount,
    maxAmount,
    moreFiltersOpen,
    setFilter,
    resetFilters,
    toggleStatus,
    togglePaymentMethod,
    toggleCategory,
    setMoreFiltersOpen,
  } = useBillingAnalyticsStore();

  const [searchDraft, setSearchDraft] = useState(search);

  useEffect(() => {
    setSearchDraft(search);
  }, [search]);

  useEffect(() => {
    const timer = setTimeout(() => {
      if (searchDraft !== search) {
        setFilter("search", searchDraft);
      }
    }, 250);
    return () => clearTimeout(timer);
  }, [searchDraft, search, setFilter]);

  const dateRangeValue: DateRange | undefined = useMemo(() => {
    if (!dateFrom && !dateTo) return undefined;
    return {
      from: dateFrom ? new Date(dateFrom) : undefined,
      to: dateTo ? new Date(dateTo) : undefined,
    };
  }, [dateFrom, dateTo]);

  const secondaryCount = useMemo(() => {
    let count = 0;
    if (paymentMethods.length > 0) count += 1;
    if (categories.length > 0) count += 1;
    if (insuranceMode !== "all" || insuranceProviderId) count += 1;
    if (creatorId) count += 1;
    if (branchId) count += 1;
    if (minAmount !== null || maxAmount !== null) count += 1;
    return count;
  }, [
    paymentMethods.length,
    categories.length,
    insuranceMode,
    insuranceProviderId,
    creatorId,
    branchId,
    minAmount,
    maxAmount,
  ]);

  const isModified = useMemo(() => {
    return (
      search !== DEFAULT_INVOICE_FILTERS.search ||
      datePreset !== DEFAULT_INVOICE_FILTERS.datePreset ||
      dateFrom !== null ||
      dateTo !== null ||
      statuses.length > 0 ||
      onlyMine ||
      secondaryCount > 0
    );
  }, [search, datePreset, dateFrom, dateTo, statuses.length, onlyMine, secondaryCount]);

  const statusLabels: Record<string, string> = {
    draft: t("filters.statusDraft"),
    issued: t("filters.statusIssued"),
    paid: t("filters.statusPaid"),
    cancelled: t("filters.statusCancelled"),
  };

  const handleDatePresetChange = (value: string) => {
    const next = value as InvoiceDatePreset;
    setFilter("datePreset", next);
    if (next !== "custom") {
      setFilter("dateFrom", null);
      setFilter("dateTo", null);
    }
  };

  const handleCustomRangeSelect = (range: DateRange | undefined) => {
    setFilter("datePreset", "custom");
    setFilter("dateFrom", range?.from ? format(range.from, "yyyy-MM-dd") : null);
    setFilter("dateTo", range?.to ? format(range.to, "yyyy-MM-dd") : null);
  };

  return (
    <div className="space-y-3 rounded-[var(--radius-card)] border border-hairline bg-surface p-3 sm:p-4 shadow-[var(--shadow-soft)]">
      {/* Primary Compact Row */}
      <div className="flex flex-wrap items-center gap-2">
        {/* Search */}
        <div className="relative min-w-[210px] flex-1">
          <Search className="pointer-events-none absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={searchDraft}
            onChange={(e) => setSearchDraft(e.target.value)}
            placeholder={t("filters.searchPlaceholder")}
            className="ps-9 pe-8"
          />
          {searchDraft && (
            <button
              type="button"
              onClick={() => {
                setSearchDraft("");
                setFilter("search", "");
              }}
              aria-label={t("filters.clearSearch")}
              className="absolute end-2.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>

        {/* Date Preset */}
        <Select value={datePreset} onValueChange={handleDatePresetChange}>
          <SelectTrigger className="w-[165px]">
            <CalendarDays className="me-2 h-4 w-4 text-muted-foreground" />
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {INVOICE_DATE_PRESETS.map((preset) => (
              <SelectItem key={preset} value={preset}>
                {t(`filters.presets.${preset}`)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>

        {/* Custom Range Picker */}
        {datePreset === "custom" && (
          <Popover>
            <PopoverTrigger asChild>
              <Button variant="outline" size="sm" className="h-9 gap-2">
                <CalendarDays className="h-3.5 w-3.5" />
                {dateFrom || dateTo
                  ? `${dateFrom ?? "..."} → ${dateTo ?? "..."}`
                  : t("filters.pickRange")}
              </Button>
            </PopoverTrigger>
            <PopoverContent className="w-auto p-0" align="start">
              <Calendar
                mode="range"
                selected={dateRangeValue}
                onSelect={handleCustomRangeSelect}
                numberOfMonths={2}
                initialFocus
              />
            </PopoverContent>
          </Popover>
        )}

        {/* Status Multi-Select */}
        <Popover>
          <PopoverTrigger asChild>
            <Button variant="outline" size="sm" className="h-9 gap-1.5">
              <span>{t("filters.status")}</span>
              {statuses.length > 0 && (
                <Badge variant="secondary" className="px-1.5 py-0 text-[11px]">
                  {statuses.length}
                </Badge>
              )}
              <ChevronDown className="h-3.5 w-3.5 opacity-60" />
            </Button>
          </PopoverTrigger>
          <PopoverContent className="w-48 p-2" align="start">
            <div className="space-y-1">
              {INVOICE_STATUSES.map((status) => {
                const checked = statuses.includes(status);
                return (
                  <label
                    key={status}
                    className="flex cursor-pointer items-center gap-2 rounded-sm px-2 py-1.5 text-sm hover:bg-accent"
                  >
                    <Checkbox
                      checked={checked}
                      onCheckedChange={() => toggleStatus(status)}
                    />
                    <span>{statusLabels[status] ?? status}</span>
                  </label>
                );
              })}
            </div>
          </PopoverContent>
        </Popover>

        {/* Doctor "My Invoices" Toggle */}
        {mode === "doctor" && (
          <Button
            type="button"
            variant={onlyMine ? "default" : "outline"}
            size="sm"
            className="h-9 gap-1.5"
            onClick={() => {
              const next = !onlyMine;
              setFilter("onlyMine", next);
              if (next) setFilter("creatorId", null);
            }}
          >
            <UserCheck className="h-4 w-4" />
            <span>{t("filters.myInvoices")}</span>
          </Button>
        )}

        {/* More Filters Toggle */}
        <Button
          type="button"
          variant={moreFiltersOpen || secondaryCount > 0 ? "secondary" : "outline"}
          size="sm"
          className="h-9 gap-1.5"
          onClick={() => setMoreFiltersOpen(!moreFiltersOpen)}
        >
          <Filter className="h-3.5 w-3.5" />
          <span>{t("filters.moreFilters")}</span>
          {secondaryCount > 0 && (
            <Badge variant="default" className="px-1.5 py-0 text-[11px]">
              {secondaryCount}
            </Badge>
          )}
        </Button>

        {/* Reset */}
        {isModified && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-9 gap-1.5 text-muted-foreground hover:text-foreground"
            onClick={() => {
              setSearchDraft("");
              resetFilters();
            }}
          >
            <RotateCcw className="h-3.5 w-3.5" />
            <span>{t("filters.reset")}</span>
          </Button>
        )}
      </div>

      {/* Collapsible Secondary Filters Drawer */}
      <AnimatePresence initial={false}>
        {moreFiltersOpen && (
          <motion.div
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: "auto", opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.18 }}
            className="overflow-hidden"
          >
            <div className="grid grid-cols-1 gap-3 border-t border-hairline pt-3 sm:grid-cols-2 lg:grid-cols-4">
              {/* Payment Method */}
              <div className="space-y-1.5">
                <Label className="text-xs text-muted-foreground">
                  {t("filters.paymentMethod")}
                </Label>
                <Popover>
                  <PopoverTrigger asChild>
                    <Button
                      variant="outline"
                      size="sm"
                      className="w-full justify-between font-normal"
                    >
                      <span className="truncate">
                        {paymentMethods.length > 0
                          ? paymentMethods
                              .map((m) => t(`paymentMethods.${m}`))
                              .join(", ")
                          : t("filters.allMethods")}
                      </span>
                      <ChevronDown className="h-3.5 w-3.5 opacity-60" />
                    </Button>
                  </PopoverTrigger>
                  <PopoverContent className="w-52 p-2" align="start">
                    <div className="space-y-1">
                      {PAYMENT_METHODS.map((method) => (
                        <label
                          key={method}
                          className="flex cursor-pointer items-center gap-2 rounded-sm px-2 py-1.5 text-sm hover:bg-accent"
                        >
                          <Checkbox
                            checked={paymentMethods.includes(method)}
                            onCheckedChange={() => togglePaymentMethod(method)}
                          />
                          <span>{t(`paymentMethods.${method}`)}</span>
                        </label>
                      ))}
                    </div>
                  </PopoverContent>
                </Popover>
              </div>

              {/* Service Category */}
              <div className="space-y-1.5">
                <Label className="text-xs text-muted-foreground">
                  {t("filters.category")}
                </Label>
                <Popover>
                  <PopoverTrigger asChild>
                    <Button
                      variant="outline"
                      size="sm"
                      className="w-full justify-between font-normal"
                    >
                      <span className="truncate">
                        {categories.length > 0
                          ? categories
                              .map((c) => t(`categories.${c}`))
                              .join(", ")
                          : t("filters.allCategories")}
                      </span>
                      <ChevronDown className="h-3.5 w-3.5 opacity-60" />
                    </Button>
                  </PopoverTrigger>
                  <PopoverContent className="w-52 p-2" align="start">
                    <div className="space-y-1">
                      {BILLING_ITEM_CATEGORIES.map((category) => (
                        <label
                          key={category}
                          className="flex cursor-pointer items-center gap-2 rounded-sm px-2 py-1.5 text-sm hover:bg-accent"
                        >
                          <Checkbox
                            checked={categories.includes(category)}
                            onCheckedChange={() => toggleCategory(category)}
                          />
                          <span>{t(`categories.${category}`)}</span>
                        </label>
                      ))}
                    </div>
                  </PopoverContent>
                </Popover>
              </div>

              {/* Insurance Mode */}
              <div className="space-y-1.5">
                <Label className="text-xs text-muted-foreground">
                  {t("filters.insurance")}
                </Label>
                <Select
                  value={insuranceMode}
                  onValueChange={(v) => {
                    const next = v as InsuranceFilterMode;
                    setFilter("insuranceMode", next);
                    if (next === "self_pay") {
                      setFilter("insuranceProviderId", null);
                    }
                  }}
                >
                  <SelectTrigger className="h-9">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {INSURANCE_FILTER_MODES.map((im) => (
                      <SelectItem key={im} value={im}>
                        {t(`filters.insuranceModes.${im}`)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              {/* Insurance Provider */}
              <div className="space-y-1.5">
                <Label className="text-xs text-muted-foreground">
                  {t("filters.insuranceProvider")}
                </Label>
                <Select
                  value={insuranceProviderId ?? "__all__"}
                  disabled={insuranceMode === "self_pay"}
                  onValueChange={(v) =>
                    setFilter(
                      "insuranceProviderId",
                      v === "__all__" ? null : v,
                    )
                  }
                >
                  <SelectTrigger className="h-9">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="__all__">
                      {t("filters.allProviders")}
                    </SelectItem>
                    {(options?.insuranceProviders ?? []).map((provider) => (
                      <SelectItem key={provider.id} value={provider.id}>
                        {provider.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              {/* Doctor / Creator */}
              <div className="space-y-1.5">
                <Label className="text-xs text-muted-foreground">
                  {t("filters.doctorCreator")}
                </Label>
                <Select
                  value={creatorId ?? "__all__"}
                  disabled={onlyMine}
                  onValueChange={(v) =>
                    setFilter("creatorId", v === "__all__" ? null : v)
                  }
                >
                  <SelectTrigger className="h-9">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="__all__">
                      {t("filters.allDoctors")}
                    </SelectItem>
                    {(options?.creators ?? []).map((creator) => (
                      <SelectItem key={creator.id} value={creator.id}>
                        {creator.full_name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              {/* Branch (only when clinic has >1 branches & not branch-locked) */}
              {mode !== "staff" &&
                options &&
                !options.branchScoped &&
                options.branches.length > 1 && (
                  <div className="space-y-1.5">
                    <Label className="text-xs text-muted-foreground">
                      {t("filters.branch")}
                    </Label>
                    <Select
                      value={branchId ?? "__all__"}
                      onValueChange={(v) =>
                        setFilter("branchId", v === "__all__" ? null : v)
                      }
                    >
                      <SelectTrigger className="h-9">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="__all__">
                          {t("filters.allBranches")}
                        </SelectItem>
                        {options.branches.map((branch) => (
                          <SelectItem key={branch.id} value={branch.id}>
                            {branch.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                )}

              {/* Min / Max Amount */}
              <div className="space-y-1.5">
                <Label className="text-xs text-muted-foreground">
                  {t("filters.minAmount")}
                </Label>
                <Input
                  type="number"
                  min={0}
                  step="0.01"
                  value={minAmount ?? ""}
                  placeholder="0.00"
                  onChange={(e) => {
                    const val = e.target.value;
                    setFilter(
                      "minAmount",
                      val === "" ? null : Math.max(0, Number(val)),
                    );
                  }}
                  className="h-9"
                />
              </div>

              <div className="space-y-1.5">
                <Label className="text-xs text-muted-foreground">
                  {t("filters.maxAmount")}
                </Label>
                <Input
                  type="number"
                  min={0}
                  step="0.01"
                  value={maxAmount ?? ""}
                  placeholder="∞"
                  onChange={(e) => {
                    const val = e.target.value;
                    setFilter(
                      "maxAmount",
                      val === "" ? null : Math.max(0, Number(val)),
                    );
                  }}
                  className="h-9"
                />
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Active Filter Chips */}
      {(statuses.length > 0 ||
        paymentMethods.length > 0 ||
        categories.length > 0 ||
        insuranceMode !== "all" ||
        insuranceProviderId ||
        creatorId ||
        onlyMine ||
        branchId ||
        minAmount !== null ||
        maxAmount !== null) && (
        <div className="flex flex-wrap items-center gap-1.5 pt-1">
          {statuses.map((st) => (
            <Badge
              key={`st-${st}`}
              variant="secondary"
              className="gap-1 pe-1 text-xs"
            >
              <span>
                {t("filters.status")}: {statusLabels[st] ?? st}
              </span>
              <button
                type="button"
                onClick={() => toggleStatus(st)}
                aria-label={t("filters.removeFilter")}
                className="rounded-full p-0.5 hover:bg-background"
              >
                <X className="h-3 w-3" />
              </button>
            </Badge>
          ))}
          {paymentMethods.map((pm) => (
            <Badge
              key={`pm-${pm}`}
              variant="secondary"
              className="gap-1 pe-1 text-xs"
            >
              <span>
                {t("filters.paymentMethod")}: {t(`paymentMethods.${pm}`)}
              </span>
              <button
                type="button"
                onClick={() => togglePaymentMethod(pm)}
                aria-label={t("filters.removeFilter")}
                className="rounded-full p-0.5 hover:bg-background"
              >
                <X className="h-3 w-3" />
              </button>
            </Badge>
          ))}
          {categories.map((cat) => (
            <Badge
              key={`cat-${cat}`}
              variant="secondary"
              className="gap-1 pe-1 text-xs"
            >
              <span>
                {t("filters.category")}: {t(`categories.${cat}`)}
              </span>
              <button
                type="button"
                onClick={() => toggleCategory(cat)}
                aria-label={t("filters.removeFilter")}
                className="rounded-full p-0.5 hover:bg-background"
              >
                <X className="h-3 w-3" />
              </button>
            </Badge>
          ))}
          {insuranceMode !== "all" && (
            <Badge variant="secondary" className="gap-1 pe-1 text-xs">
              <span>{t(`filters.insuranceModes.${insuranceMode}`)}</span>
              <button
                type="button"
                onClick={() => setFilter("insuranceMode", "all")}
                aria-label={t("filters.removeFilter")}
                className="rounded-full p-0.5 hover:bg-background"
              >
                <X className="h-3 w-3" />
              </button>
            </Badge>
          )}
          {insuranceProviderId && (
            <Badge variant="secondary" className="gap-1 pe-1 text-xs">
              <span>
                {options?.insuranceProviders.find(
                  (p) => p.id === insuranceProviderId,
                )?.name ?? t("filters.insuranceProvider")}
              </span>
              <button
                type="button"
                onClick={() => setFilter("insuranceProviderId", null)}
                aria-label={t("filters.removeFilter")}
                className="rounded-full p-0.5 hover:bg-background"
              >
                <X className="h-3 w-3" />
              </button>
            </Badge>
          )}
          {onlyMine && (
            <Badge variant="secondary" className="gap-1 pe-1 text-xs">
              <span>{t("filters.myInvoices")}</span>
              <button
                type="button"
                onClick={() => setFilter("onlyMine", false)}
                aria-label={t("filters.removeFilter")}
                className="rounded-full p-0.5 hover:bg-background"
              >
                <X className="h-3 w-3" />
              </button>
            </Badge>
          )}
          {!onlyMine && creatorId && (
            <Badge variant="secondary" className="gap-1 pe-1 text-xs">
              <span>
                {options?.creators.find((c) => c.id === creatorId)?.full_name ??
                  t("filters.doctorCreator")}
              </span>
              <button
                type="button"
                onClick={() => setFilter("creatorId", null)}
                aria-label={t("filters.removeFilter")}
                className="rounded-full p-0.5 hover:bg-background"
              >
                <X className="h-3 w-3" />
              </button>
            </Badge>
          )}
          {branchId && (
            <Badge variant="secondary" className="gap-1 pe-1 text-xs">
              <span>
                {options?.branches.find((b) => b.id === branchId)?.name ??
                  t("filters.branch")}
              </span>
              <button
                type="button"
                onClick={() => setFilter("branchId", null)}
                aria-label={t("filters.removeFilter")}
                className="rounded-full p-0.5 hover:bg-background"
              >
                <X className="h-3 w-3" />
              </button>
            </Badge>
          )}
          {(minAmount !== null || maxAmount !== null) && (
            <Badge variant="secondary" className="gap-1 pe-1 text-xs">
              <span>
                {t("filters.amountRange")}: {minAmount ?? 0} –{" "}
                {maxAmount ?? "∞"}
              </span>
              <button
                type="button"
                onClick={() => {
                  setFilter("minAmount", null);
                  setFilter("maxAmount", null);
                }}
                aria-label={t("filters.removeFilter")}
                className="rounded-full p-0.5 hover:bg-background"
              >
                <X className="h-3 w-3" />
              </button>
            </Badge>
          )}
        </div>
      )}
    </div>
  );
}
