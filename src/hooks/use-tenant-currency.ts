"use client";

import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { useLocale } from "next-intl";

import { fetchTenantInfoAction } from "@/app/actions/tenant";
import {
  DEFAULT_TENANT_CURRENCY,
  formatTenantCurrency,
  getCurrencyDisplaySymbol,
  type TenantCurrencyInfo,
} from "@/lib/currency";

export function useTenantCurrency(): {
  currency: TenantCurrencyInfo;
  code: string;
  symbol: string;
  formatMoney: (amount: number) => string;
  isLoading: boolean;
} {
  const locale = useLocale();
  const { data: tenant, isLoading } = useQuery({
    queryKey: ["tenant-info"],
    queryFn: () => fetchTenantInfoAction(),
    staleTime: 5 * 60 * 1000,
  });

  const currency = tenant?.currency ?? DEFAULT_TENANT_CURRENCY;

  return useMemo(
    () => ({
      currency,
      code: currency.code,
      symbol: getCurrencyDisplaySymbol(currency, locale),
      formatMoney: (amount: number) =>
        formatTenantCurrency(amount, currency, locale),
      isLoading,
    }),
    [currency, locale, isLoading],
  );
}
