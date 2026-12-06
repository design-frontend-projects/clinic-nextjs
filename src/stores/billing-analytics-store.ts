import { create } from "zustand";
import { persist } from "zustand/middleware";
import {
  INVOICE_AGGREGATION_METRICS,
  type BillingItemCategory,
  type InvoiceAggregationMetric,
  type InvoiceDatePreset,
  type InvoiceDonutMode,
  type InvoiceGroupByDimension,
  type InvoiceStatusValue,
  type InsuranceFilterMode,
  type PaymentMethod,
} from "@/types/billing-analytics.types";

export interface BillingFilterState {
  search: string;
  datePreset: InvoiceDatePreset;
  dateFrom: string | null;
  dateTo: string | null;
  statuses: InvoiceStatusValue[];
  paymentMethods: PaymentMethod[];
  categories: BillingItemCategory[];
  insuranceMode: InsuranceFilterMode;
  insuranceProviderId: string | null;
  creatorId: string | null;
  onlyMine: boolean;
  branchId: string | null;
  minAmount: number | null;
  maxAmount: number | null;
  groupBy: InvoiceGroupByDimension;
}

export const DEFAULT_INVOICE_FILTERS: BillingFilterState = {
  search: "",
  datePreset: "this_month",
  dateFrom: null,
  dateTo: null,
  statuses: [],
  paymentMethods: [],
  categories: [],
  insuranceMode: "all",
  insuranceProviderId: null,
  creatorId: null,
  onlyMine: false,
  branchId: null,
  minAmount: null,
  maxAmount: null,
  groupBy: "day",
};

interface BillingAnalyticsStore extends BillingFilterState {
  selectedMetrics: InvoiceAggregationMetric[];
  donutMode: InvoiceDonutMode;
  analyticsExpanded: boolean;
  moreFiltersOpen: boolean;
  setFilter: <K extends keyof BillingFilterState>(
    key: K,
    value: BillingFilterState[K],
  ) => void;
  resetFilters: () => void;
  toggleStatus: (status: InvoiceStatusValue) => void;
  togglePaymentMethod: (method: PaymentMethod) => void;
  toggleCategory: (category: BillingItemCategory) => void;
  toggleMetric: (metric: InvoiceAggregationMetric) => void;
  setGroupBy: (groupBy: InvoiceGroupByDimension) => void;
  setDonutMode: (mode: InvoiceDonutMode) => void;
  setAnalyticsExpanded: (expanded: boolean) => void;
  setMoreFiltersOpen: (open: boolean) => void;
}

function toggleArrayItem<T>(items: T[], item: T): T[] {
  return items.includes(item)
    ? items.filter((entry) => entry !== item)
    : [...items, item];
}

export const useBillingAnalyticsStore = create<BillingAnalyticsStore>()(
  persist(
    (set) => ({
      ...DEFAULT_INVOICE_FILTERS,
      selectedMetrics: [...INVOICE_AGGREGATION_METRICS],
      donutMode: "status",
      analyticsExpanded: true,
      moreFiltersOpen: false,

      setFilter: (key, value) =>
        set((state) => ({
          ...state,
          [key]: value,
        })),

      resetFilters: () =>
        set((state) => ({
          ...state,
          ...DEFAULT_INVOICE_FILTERS,
        })),

      toggleStatus: (status) =>
        set((state) => ({
          statuses: toggleArrayItem(state.statuses, status),
        })),

      togglePaymentMethod: (method) =>
        set((state) => ({
          paymentMethods: toggleArrayItem(state.paymentMethods, method),
        })),

      toggleCategory: (category) =>
        set((state) => ({
          categories: toggleArrayItem(state.categories, category),
        })),

      toggleMetric: (metric) =>
        set((state) => {
          const exists = state.selectedMetrics.includes(metric);
          if (exists && state.selectedMetrics.length <= 1) {
            return state;
          }
          const next = exists
            ? state.selectedMetrics.filter((m) => m !== metric)
            : INVOICE_AGGREGATION_METRICS.filter(
                (m) => m === metric || state.selectedMetrics.includes(m),
              );
          return { selectedMetrics: next };
        }),

      setGroupBy: (groupBy) => set({ groupBy }),
      setDonutMode: (donutMode) => set({ donutMode }),
      setAnalyticsExpanded: (analyticsExpanded) => set({ analyticsExpanded }),
      setMoreFiltersOpen: (moreFiltersOpen) => set({ moreFiltersOpen }),
    }),
    {
      name: "clinic-billing-analytics-prefs",
      partialize: (state) => ({
        selectedMetrics: state.selectedMetrics,
        donutMode: state.donutMode,
        analyticsExpanded: state.analyticsExpanded,
      }),
    },
  ),
);
