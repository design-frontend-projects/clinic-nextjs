import { z } from "zod";

export const currencySymbolPositionSchema = z.enum(["before", "after"]);
export type CurrencySymbolPosition = z.infer<typeof currencySymbolPositionSchema>;

const isoCode3Schema = z
  .string()
  .trim()
  .transform((val) => val.toUpperCase())
  .pipe(z.string().regex(/^[A-Z]{3}$/, "Must be a 3-letter uppercase ISO code"));

const isoCode2Schema = z
  .string()
  .trim()
  .transform((val) => val.toUpperCase())
  .pipe(z.string().regex(/^[A-Z]{2}$/, "Must be a 2-letter uppercase ISO code"));

const numericCode3Schema = z
  .string()
  .trim()
  .regex(/^[0-9]{3}$/, "Numeric code must be exactly 3 digits")
  .optional()
  .nullable()
  .or(z.literal("").transform(() => null));

const citySlugSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(
    /^[a-z0-9]+(?:-[a-z0-9]+)*$/,
    "Slug must be lowercase alphanumeric words separated by hyphens",
  );

export const currencyUpsertSchema = z.object({
  id: z.string().uuid().optional(),
  code: isoCode3Schema,
  numeric_code: numericCode3Schema,
  name: z.string().trim().min(1, "Currency name is required").max(128),
  name_ar: z.string().trim().min(1, "Arabic currency name is required").max(128),
  symbol: z.string().trim().min(1, "Currency symbol is required").max(16),
  symbol_ar: z.string().trim().max(16).optional().nullable(),
  symbol_position: currencySymbolPositionSchema.default("before"),
  decimal_digits: z.coerce
    .number()
    .int()
    .min(0, "Decimal digits must be between 0 and 4")
    .max(4, "Decimal digits must be between 0 and 4")
    .default(2),
  thousands_separator: z.string().min(1).max(4).default(","),
  decimal_separator: z.string().min(1).max(4).default("."),
  is_default: z.boolean().default(false),
  is_active: z.boolean().default(true),
  display_order: z.coerce.number().int().min(0).default(0),
});

export type CurrencyUpsertInput = z.input<typeof currencyUpsertSchema>;
export type CurrencyUpsertData = z.output<typeof currencyUpsertSchema>;

export const countryUpsertSchema = z.object({
  id: z.string().uuid().optional(),
  iso2: isoCode2Schema,
  iso3: isoCode3Schema,
  numeric_code: numericCode3Schema,
  name: z.string().trim().min(1, "Country name is required").max(128),
  name_ar: z.string().trim().min(1, "Arabic country name is required").max(128),
  native_name: z.string().trim().max(128).optional().nullable(),
  phone_code: z
    .string()
    .trim()
    .regex(/^\+[0-9]{1,7}$/, "Phone code must start with + followed by 1-7 digits"),
  flag_emoji: z.string().trim().max(16).optional().nullable(),
  region: z.string().trim().max(64).optional().nullable(),
  subregion: z.string().trim().max(64).optional().nullable(),
  default_currency_id: z.string().uuid().optional().nullable(),
  default_timezone: z.string().trim().max(64).optional().nullable(),
  latitude: z.coerce
    .number()
    .min(-90, "Latitude must be between -90 and 90")
    .max(90, "Latitude must be between -90 and 90")
    .optional()
    .nullable(),
  longitude: z.coerce
    .number()
    .min(-180, "Longitude must be between -180 and 180")
    .max(180, "Longitude must be between -180 and 180")
    .optional()
    .nullable(),
  is_active: z.boolean().default(true),
  display_order: z.coerce.number().int().min(0).default(0),
});

export type CountryUpsertInput = z.input<typeof countryUpsertSchema>;
export type CountryUpsertData = z.output<typeof countryUpsertSchema>;

export const cityUpsertSchema = z.object({
  id: z.string().uuid().optional(),
  country_id: z.string().uuid("Valid country_id is required"),
  slug: citySlugSchema.optional(),
  name: z.string().trim().min(1, "City name is required").max(128),
  name_ar: z.string().trim().min(1, "Arabic city name is required").max(128),
  state_region: z.string().trim().max(128).optional().nullable(),
  state_region_ar: z.string().trim().max(128).optional().nullable(),
  latitude: z.coerce
    .number()
    .min(-90, "Latitude must be between -90 and 90")
    .max(90, "Latitude must be between -90 and 90"),
  longitude: z.coerce
    .number()
    .min(-180, "Longitude must be between -180 and 180")
    .max(180, "Longitude must be between -180 and 180"),
  timezone: z.string().trim().max(64).optional().nullable(),
  postal_code_prefix: z.string().trim().max(16).optional().nullable(),
  is_capital: z.boolean().default(false),
  is_active: z.boolean().default(true),
  display_order: z.coerce.number().int().min(0).default(0),
});

export type CityUpsertInput = z.input<typeof cityUpsertSchema>;
export type CityUpsertData = z.output<typeof cityUpsertSchema>;

export const nearestCityQuerySchema = z.object({
  latitude: z.coerce.number().min(-90).max(90),
  longitude: z.coerce.number().min(-180).max(180),
  countryId: z.string().uuid().optional(),
  radiusKm: z.coerce.number().positive().max(20050).default(250),
  limit: z.coerce.number().int().min(1).max(50).default(10),
});

export type NearestCityQueryInput = z.input<typeof nearestCityQuerySchema>;
export type NearestCityQuery = z.output<typeof nearestCityQuerySchema>;

export interface CurrencyDto {
  id: string;
  code: string;
  numeric_code: string | null;
  name: string;
  name_ar: string;
  symbol: string;
  symbol_ar: string | null;
  symbol_position: CurrencySymbolPosition;
  decimal_digits: number;
  thousands_separator: string;
  decimal_separator: string;
  is_default: boolean;
  is_active: boolean;
  display_order: number;
  created_at: string;
  updated_at: string;
}

export interface CountryCurrencySummary {
  id: string;
  code: string;
  symbol: string;
  symbol_ar: string | null;
  decimal_digits: number;
}

export interface CountryDto {
  id: string;
  iso2: string;
  iso3: string;
  numeric_code: string | null;
  name: string;
  name_ar: string;
  native_name: string | null;
  phone_code: string;
  flag_emoji: string | null;
  region: string | null;
  subregion: string | null;
  default_currency_id: string | null;
  default_currency: CountryCurrencySummary | null;
  default_timezone: string | null;
  latitude: number | null;
  longitude: number | null;
  is_active: boolean;
  display_order: number;
  cities_count?: number;
  created_at: string;
  updated_at: string;
}

export interface CityCountrySummary {
  id: string;
  iso2: string;
  name: string;
  name_ar: string;
}

export interface CityDto {
  id: string;
  country_id: string;
  country: CityCountrySummary | null;
  slug: string;
  name: string;
  name_ar: string;
  state_region: string | null;
  state_region_ar: string | null;
  latitude: number;
  longitude: number;
  timezone: string | null;
  postal_code_prefix: string | null;
  is_capital: boolean;
  is_active: boolean;
  display_order: number;
  created_at: string;
  updated_at: string;
}

export interface PublicCurrencyOption {
  id: string;
  code: string;
  name: string;
  name_ar: string;
  symbol: string;
  symbol_ar: string | null;
  symbol_position: CurrencySymbolPosition;
  decimal_digits: number;
  is_default: boolean;
}

export interface PublicCountryOption {
  id: string;
  iso2: string;
  iso3: string;
  name: string;
  name_ar: string;
  phone_code: string;
  flag_emoji: string | null;
  default_currency_id: string | null;
  default_currency_code: string | null;
  default_timezone: string | null;
  latitude: number | null;
  longitude: number | null;
}

export interface PublicCityOption {
  id: string;
  country_id: string;
  slug: string;
  name: string;
  name_ar: string;
  state_region: string | null;
  state_region_ar: string | null;
  latitude: number;
  longitude: number;
  timezone: string | null;
  is_capital: boolean;
}

export interface NearestCityResult {
  city: PublicCityOption;
  distance_km: number;
}

export type GeoActionResult<T> =
  | { success: true; data: T }
  | { success: false; error: string };
