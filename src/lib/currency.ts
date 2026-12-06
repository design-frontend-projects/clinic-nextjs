import { formatCurrencyAmount } from "@/features/geo-currency/domain/mappers";
import type { CurrencySymbolPosition } from "@/types/geo-currency.types";

export interface TenantCurrencyInfo {
  id: string;
  code: string;
  name: string;
  name_ar: string;
  symbol: string;
  symbol_ar: string | null;
  symbol_position: CurrencySymbolPosition;
  decimal_digits: number;
  thousands_separator: string;
  decimal_separator: string;
}

export const DEFAULT_TENANT_CURRENCY: TenantCurrencyInfo = {
  id: "default-usd",
  code: "USD",
  name: "US Dollar",
  name_ar: "الدولار الأمريكي",
  symbol: "$",
  symbol_ar: "$",
  symbol_position: "before",
  decimal_digits: 2,
  thousands_separator: ",",
  decimal_separator: ".",
};

export function getCurrencyDisplaySymbol(
  currency?: TenantCurrencyInfo | null,
  locale: string = "en",
): string {
  const resolved = currency ?? DEFAULT_TENANT_CURRENCY;
  return locale === "ar" && resolved.symbol_ar ? resolved.symbol_ar : resolved.symbol;
}

export function formatTenantCurrency(
  amount: number,
  currency?: TenantCurrencyInfo | null,
  locale: string = "en",
): string {
  const resolved = currency ?? DEFAULT_TENANT_CURRENCY;
  const normalizedLocale: "en" | "ar" = locale === "ar" ? "ar" : "en";
  return formatCurrencyAmount(amount, resolved, normalizedLocale);
}
