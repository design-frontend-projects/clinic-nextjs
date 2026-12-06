import {
  AsYouType,
  getCountries,
  getCountryCallingCode,
  getExampleNumber,
  parsePhoneNumberFromString,
  type CountryCode,
  type Examples,
} from "libphonenumber-js/max";
import examplesJson from "libphonenumber-js/examples.mobile.json";
import { z } from "zod";

export type { CountryCode };

export const DEFAULT_PHONE_COUNTRY: CountryCode = "EG";

export const PINNED_PHONE_COUNTRIES: readonly CountryCode[] = [
  "EG",
  "SA",
  "AE",
  "KW",
  "QA",
  "BH",
  "OM",
  "JO",
  "LB",
  "IQ",
  "MA",
  "TN",
  "DZ",
  "LY",
  "SD",
  "PS",
  "SY",
  "YE",
  "US",
  "GB",
] as const;

const examples = examplesJson as Examples;

const FALLBACK_REGION_NAMES: Record<string, { en: string; ar: string }> = {
  AC: { en: "Ascension Island", ar: "جزيرة أسينشين" },
  TA: { en: "Tristan da Cunha", ar: "تريستان دا كونا" },
  SH: { en: "Saint Helena", ar: "سانت هيلينا" },
  XK: { en: "Kosovo", ar: "كوسوفو" },
};

export interface CountryOption {
  code: CountryCode;
  callingCode: string;
  name: string;
  englishName: string;
  isPinned: boolean;
  searchText: string;
}

export interface ParsedPhoneResult {
  status: "empty" | "valid" | "invalid";
  country: CountryCode;
  nationalInput: string;
  e164: string;
}

const countryOptionsCache = new Map<string, CountryOption[]>();
const placeholderCache = new Map<CountryCode, string>();

/**
 * Normalize whitespace and convert a leading international `00` dialing
 * prefix into `+`.
 */
export function normalizeInternationalPrefix(raw: string): string {
  const compact = raw.trim().replace(/[\s\-().]/g, "");
  if (compact.startsWith("00")) {
    return `+${compact.slice(2)}`;
  }
  return compact;
}

/**
 * Strictly validate an international phone number (`+...` or `00...`) using
 * `libphonenumber-js/max` metadata (allows both mobile and landline numbers).
 */
export function isValidInternationalPhone(
  raw: string | null | undefined,
): boolean {
  if (!raw) return false;
  const cleaned = normalizeInternationalPrefix(raw);
  if (!cleaned.startsWith("+")) return false;
  const parsed = parsePhoneNumberFromString(cleaned);
  return Boolean(parsed?.isValid());
}

/**
 * Normalize a valid international phone number into canonical E.164 format
 * (e.g. `"+201001234567"`). Returns `null` if invalid or missing country code.
 */
export function normalizeInternationalPhone(
  raw: string | null | undefined,
): string | null {
  if (!raw) return null;
  const cleaned = normalizeInternationalPrefix(raw);
  if (!cleaned.startsWith("+")) return null;
  const parsed = parsePhoneNumberFromString(cleaned);
  if (!parsed?.isValid()) return null;
  return parsed.number;
}

/**
 * Smartly parse any stored or entered phone number:
 * - Empty -> `"empty"`
 * - International (`+...` / `00...`) -> detects exact country and formats national digits
 * - Legacy local number without country code (e.g. `"01001234567"`) -> attempts
 *   parsing against `defaultCountry` (`EG`) so saving upgrades it to E.164
 * - Unparseable legacy text -> preserved visibly as `"invalid"` so the user can fix it
 */
export function parsePhoneSmart(
  raw: string | null | undefined,
  defaultCountry: CountryCode = DEFAULT_PHONE_COUNTRY,
): ParsedPhoneResult {
  const trimmed = (raw ?? "").trim();
  if (!trimmed) {
    return {
      status: "empty",
      country: defaultCountry,
      nationalInput: "",
      e164: "",
    };
  }

  const cleaned = normalizeInternationalPrefix(trimmed);
  if (cleaned.startsWith("+")) {
    const parsed = parsePhoneNumberFromString(cleaned);
    if (parsed?.isValid()) {
      return {
        status: "valid",
        country: parsed.country ?? defaultCountry,
        nationalInput: parsed.formatNational(),
        e164: parsed.number,
      };
    }

    if (parsed?.country) {
      const callingCode = getCountryCallingCode(parsed.country);
      const rawDigits = cleaned.slice(1);
      const nationalDigits = rawDigits.startsWith(callingCode)
        ? rawDigits.slice(callingCode.length)
        : rawDigits;
      return {
        status: "invalid",
        country: parsed.country,
        nationalInput: nationalDigits
          ? new AsYouType(parsed.country).input(nationalDigits)
          : "",
        e164: cleaned,
      };
    }

    return {
      status: "invalid",
      country: defaultCountry,
      nationalInput: trimmed,
      e164: cleaned,
    };
  }

  // Legacy local number without explicit country code.
  const localParsed = parsePhoneNumberFromString(trimmed, defaultCountry);
  if (localParsed?.isValid()) {
    return {
      status: "valid",
      country: localParsed.country ?? defaultCountry,
      nationalInput: localParsed.formatNational(),
      e164: localParsed.number,
    };
  }

  return {
    status: "invalid",
    country: defaultCountry,
    nationalInput: trimmed,
    e164: trimmed,
  };
}

/**
 * Upgrade a legacy local or formatted phone number to canonical E.164 when
 * possible (using `defaultCountry`), otherwise return the trimmed string.
 */
export function upgradeLegacyPhone(
  raw: string | null | undefined,
  defaultCountry: CountryCode = DEFAULT_PHONE_COUNTRY,
): string {
  const parsed = parsePhoneSmart(raw, defaultCountry);
  if (parsed.status === "empty") return "";
  if (parsed.status === "valid") return parsed.e164;
  return (raw ?? "").trim();
}

/**
 * Convert national input + selected country (or pasted `+...` / `00...` input)
 * into updated `{ country, display, value }` for `PhoneInput`.
 */
export function buildPhoneValueFromNational(
  nationalText: string,
  country: CountryCode,
): { country: CountryCode; display: string; value: string } {
  const trimmed = nationalText.trim();
  if (!trimmed) {
    return { country, display: "", value: "" };
  }

  const normalizedPrefix = normalizeInternationalPrefix(trimmed);
  if (normalizedPrefix.startsWith("+")) {
    const intlDigits = normalizedPrefix.replace(/[^\d+]/g, "");
    if (intlDigits === "+") {
      return { country, display: "+", value: "+" };
    }
    const parsed = parsePhoneNumberFromString(intlDigits);
    if (parsed?.country) {
      if (parsed.isValid()) {
        return {
          country: parsed.country,
          display: parsed.formatNational(),
          value: parsed.number,
        };
      }
      const callingCode = getCountryCallingCode(parsed.country);
      const rest = intlDigits.slice(1).startsWith(callingCode)
        ? intlDigits.slice(1 + callingCode.length)
        : intlDigits.slice(1);
      return {
        country: parsed.country,
        display: rest ? new AsYouType(parsed.country).input(rest) : "",
        value: intlDigits,
      };
    }
    return {
      country,
      display: intlDigits,
      value: intlDigits,
    };
  }

  const digitsOnly = trimmed.replace(/\D/g, "");
  if (!digitsOnly) {
    return { country, display: "", value: "" };
  }

  const display = new AsYouType(country).input(digitsOnly);
  const parsed = parsePhoneNumberFromString(digitsOnly, country);
  if (parsed?.isValid()) {
    return {
      country: parsed.country ?? country,
      display: parsed.formatNational(),
      value: parsed.number,
    };
  }

  const callingCode = getCountryCallingCode(country);
  const strippedLeadingZeros = digitsOnly.replace(/^0+/, "") || digitsOnly;
  return {
    country,
    display,
    value: `+${callingCode}${strippedLeadingZeros}`,
  };
}

/**
 * Compare two phone strings by normalized E.164 value (upgrading legacy local
 * numbers with `defaultCountry` before comparing).
 */
export function arePhonesEquivalent(
  a: string | null | undefined,
  b: string | null | undefined,
  defaultCountry: CountryCode = DEFAULT_PHONE_COUNTRY,
): boolean {
  const parsedA = parsePhoneSmart(a, defaultCountry);
  const parsedB = parsePhoneSmart(b, defaultCountry);

  if (parsedA.status === "empty" && parsedB.status === "empty") return true;
  if (parsedA.status === "valid" && parsedB.status === "valid") {
    return parsedA.e164 === parsedB.e164;
  }
  return (a ?? "").trim() === (b ?? "").trim();
}

function resolveRegionName(
  displayNames: Intl.DisplayNames | null,
  code: CountryCode,
  locale: string,
): string {
  const fallback = FALLBACK_REGION_NAMES[code];
  if (displayNames) {
    try {
      const resolved = displayNames.of(code);
      if (resolved && resolved !== code) {
        return resolved;
      }
    } catch {
      // Ignore non-ISO extension codes like AC/TA/XK if runtime rejects them.
    }
  }
  if (fallback) {
    return locale.startsWith("ar") ? fallback.ar : fallback.en;
  }
  return code;
}

/**
 * Return all supported countries with localized names, calling codes, and
 * search metadata. Pinned MENA/common countries appear first in curated order,
 * followed by all remaining countries sorted alphabetically for `locale`.
 */
export function getCountryOptions(locale: string): CountryOption[] {
  const normalizedLocale = locale.startsWith("ar") ? "ar" : "en";
  const cached = countryOptionsCache.get(normalizedLocale);
  if (cached) return cached;

  let localDisplay: Intl.DisplayNames | null = null;
  let enDisplay: Intl.DisplayNames | null = null;
  try {
    localDisplay = new Intl.DisplayNames([normalizedLocale], {
      type: "region",
    });
  } catch {
    localDisplay = null;
  }
  try {
    enDisplay = new Intl.DisplayNames(["en"], { type: "region" });
  } catch {
    enDisplay = null;
  }

  const pinnedOrder = new Map<CountryCode, number>();
  PINNED_PHONE_COUNTRIES.forEach((code, index) => {
    pinnedOrder.set(code, index);
  });

  const options: CountryOption[] = getCountries().map((code) => {
    const callingCode = getCountryCallingCode(code);
    const name = resolveRegionName(localDisplay, code, normalizedLocale);
    const englishName = resolveRegionName(enDisplay, code, "en");
    const isPinned = pinnedOrder.has(code);
    const searchText =
      `${name} ${englishName} ${code} +${callingCode} ${callingCode}`.toLowerCase();

    return {
      code,
      callingCode,
      name,
      englishName,
      isPinned,
      searchText,
    };
  });

  options.sort((a, b) => {
    const aPin = pinnedOrder.get(a.code);
    const bPin = pinnedOrder.get(b.code);
    if (aPin !== undefined && bPin !== undefined) return aPin - bPin;
    if (aPin !== undefined) return -1;
    if (bPin !== undefined) return 1;
    return a.name.localeCompare(b.name, normalizedLocale);
  });

  countryOptionsCache.set(normalizedLocale, options);
  return options;
}

/**
 * Return an example national-format placeholder for the selected country.
 */
export function getPhonePlaceholder(country: CountryCode): string {
  const cached = placeholderCache.get(country);
  if (cached !== undefined) return cached;

  const example = getExampleNumber(country, examples);
  const formatted = example ? example.formatNational() : "";
  placeholderCache.set(country, formatted);
  return formatted;
}

// ─── Shared Zod Phone Validators ──────────────────────────────────────────────
// Input and output types are intentionally kept identical (`string`) so
// `react-hook-form` + `@hookform/resolvers/zod` infer identical input/output
// types across all schemas.

export function requiredPhoneSchema(
  message = "Please enter a valid phone number",
) {
  return z
    .string()
    .trim()
    .refine((val) => isValidInternationalPhone(val), message)
    .transform((val) => normalizeInternationalPhone(val)!);
}

export function optionalPhoneStringSchema(
  message = "Please enter a valid phone number",
) {
  return z
    .string()
    .trim()
    .refine((val) => val === "" || isValidInternationalPhone(val), message)
    .transform((val) => (val === "" ? "" : normalizeInternationalPhone(val)!));
}

export function optionalPhoneSchema(
  message = "Please enter a valid phone number",
) {
  return optionalPhoneStringSchema(message).optional();
}

export function nullableOptionalPhoneSchema(
  message = "Please enter a valid phone number",
) {
  return optionalPhoneStringSchema(message).optional().nullable();
}
