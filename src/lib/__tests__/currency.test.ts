import { describe, expect, it } from "vitest";
import {
  DEFAULT_TENANT_CURRENCY,
  formatTenantCurrency,
  getCurrencyDisplaySymbol,
  type TenantCurrencyInfo,
} from "../currency";

const EGP_CURRENCY: TenantCurrencyInfo = {
  id: "cur-egp",
  code: "EGP",
  name: "Egyptian Pound",
  name_ar: "الجنيه المصري",
  symbol: "EGP",
  symbol_ar: "ج.م",
  symbol_position: "after",
  decimal_digits: 2,
  thousands_separator: ",",
  decimal_separator: ".",
};

const KWD_CURRENCY: TenantCurrencyInfo = {
  id: "cur-kwd",
  code: "KWD",
  name: "Kuwaiti Dinar",
  name_ar: "الدينار الكويتي",
  symbol: "KWD",
  symbol_ar: "د.ك",
  symbol_position: "after",
  decimal_digits: 3,
  thousands_separator: ",",
  decimal_separator: ".",
};

describe("currency formatting helper", () => {
  it("falls back to USD formatting when currency is null or undefined", () => {
    expect(formatTenantCurrency(1234.5, null, "en")).toBe("$1,234.50");
    expect(formatTenantCurrency(0, undefined, "ar")).toBe("$0.00");
    expect(getCurrencyDisplaySymbol(null, "en")).toBe("$");
    expect(DEFAULT_TENANT_CURRENCY.code).toBe("USD");
  });

  it("formats EGP after amount with localized English and Arabic symbols", () => {
    expect(formatTenantCurrency(250, EGP_CURRENCY, "en")).toBe("250.00 EGP");
    expect(formatTenantCurrency(250, EGP_CURRENCY, "ar")).toBe("250.00 ج.م");
    expect(getCurrencyDisplaySymbol(EGP_CURRENCY, "en")).toBe("EGP");
    expect(getCurrencyDisplaySymbol(EGP_CURRENCY, "ar")).toBe("ج.م");
  });

  it("formats 3-decimal currencies like KWD accurately including negatives", () => {
    expect(formatTenantCurrency(15.5, KWD_CURRENCY, "en")).toBe("15.500 KWD");
    expect(formatTenantCurrency(15.5, KWD_CURRENCY, "ar")).toBe("15.500 د.ك");
    expect(formatTenantCurrency(-42.125, KWD_CURRENCY, "en")).toBe(
      "-42.125 KWD",
    );
  });
});
