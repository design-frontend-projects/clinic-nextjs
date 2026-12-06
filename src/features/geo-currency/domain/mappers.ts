import type {
  CityCountrySummary,
  CityDto,
  CountryCurrencySummary,
  CountryDto,
  CurrencyDto,
  CurrencySymbolPosition,
  PublicCityOption,
  PublicCountryOption,
  PublicCurrencyOption,
} from "@/types/geo-currency.types";

const EARTH_RADIUS_KM = 6371.0088;
const DEG_TO_RAD = Math.PI / 180;
const KM_PER_LAT_DEGREE = 111.32;

export interface DecimalLike {
  toString(): string;
}

export interface RawCurrencyRecord {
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
  created_at: Date;
  updated_at: Date;
}

export interface RawCountryRecord {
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
  latitude: DecimalLike | number | null;
  longitude: DecimalLike | number | null;
  is_active: boolean;
  display_order: number;
  _count?: { cities: number };
  created_at: Date;
  updated_at: Date;
}

export interface RawCityRecord {
  id: string;
  country_id: string;
  country?: CityCountrySummary | null;
  slug: string;
  name: string;
  name_ar: string;
  state_region: string | null;
  state_region_ar: string | null;
  latitude: DecimalLike | number;
  longitude: DecimalLike | number;
  timezone: string | null;
  postal_code_prefix: string | null;
  is_capital: boolean;
  is_active: boolean;
  display_order: number;
  created_at: Date;
  updated_at: Date;
}

export function decimalToNumber(
  value: DecimalLike | number | null | undefined,
): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  const parsed = Number(value.toString());
  return Number.isFinite(parsed) ? parsed : null;
}

export function requiredDecimalToNumber(value: DecimalLike | number): number {
  const num = decimalToNumber(value);
  if (num === null) {
    throw new Error("Expected a valid numeric coordinate value");
  }
  return num;
}

export function mapCurrencyToDto(row: RawCurrencyRecord): CurrencyDto {
  return {
    id: row.id,
    code: row.code,
    numeric_code: row.numeric_code,
    name: row.name,
    name_ar: row.name_ar,
    symbol: row.symbol,
    symbol_ar: row.symbol_ar,
    symbol_position: row.symbol_position,
    decimal_digits: row.decimal_digits,
    thousands_separator: row.thousands_separator,
    decimal_separator: row.decimal_separator,
    is_default: row.is_default,
    is_active: row.is_active,
    display_order: row.display_order,
    created_at: row.created_at.toISOString(),
    updated_at: row.updated_at.toISOString(),
  };
}

export function mapCurrencyToPublicOption(
  row: Pick<
    RawCurrencyRecord,
    | "id"
    | "code"
    | "name"
    | "name_ar"
    | "symbol"
    | "symbol_ar"
    | "symbol_position"
    | "decimal_digits"
    | "is_default"
  >,
): PublicCurrencyOption {
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    name_ar: row.name_ar,
    symbol: row.symbol,
    symbol_ar: row.symbol_ar,
    symbol_position: row.symbol_position,
    decimal_digits: row.decimal_digits,
    is_default: row.is_default,
  };
}

export function mapCountryToDto(row: RawCountryRecord): CountryDto {
  return {
    id: row.id,
    iso2: row.iso2,
    iso3: row.iso3,
    numeric_code: row.numeric_code,
    name: row.name,
    name_ar: row.name_ar,
    native_name: row.native_name,
    phone_code: row.phone_code,
    flag_emoji: row.flag_emoji,
    region: row.region,
    subregion: row.subregion,
    default_currency_id: row.default_currency_id,
    default_currency: row.default_currency
      ? {
          id: row.default_currency.id,
          code: row.default_currency.code,
          symbol: row.default_currency.symbol,
          symbol_ar: row.default_currency.symbol_ar,
          decimal_digits: row.default_currency.decimal_digits,
        }
      : null,
    default_timezone: row.default_timezone,
    latitude: decimalToNumber(row.latitude),
    longitude: decimalToNumber(row.longitude),
    is_active: row.is_active,
    display_order: row.display_order,
    ...(row._count ? { cities_count: row._count.cities } : {}),
    created_at: row.created_at.toISOString(),
    updated_at: row.updated_at.toISOString(),
  };
}

export function mapCountryToPublicOption(
  row: Pick<
    RawCountryRecord,
    | "id"
    | "iso2"
    | "iso3"
    | "name"
    | "name_ar"
    | "phone_code"
    | "flag_emoji"
    | "default_currency_id"
    | "default_timezone"
    | "latitude"
    | "longitude"
  > & { default_currency: { code: string } | null },
): PublicCountryOption {
  return {
    id: row.id,
    iso2: row.iso2,
    iso3: row.iso3,
    name: row.name,
    name_ar: row.name_ar,
    phone_code: row.phone_code,
    flag_emoji: row.flag_emoji,
    default_currency_id: row.default_currency_id,
    default_currency_code: row.default_currency?.code ?? null,
    default_timezone: row.default_timezone,
    latitude: decimalToNumber(row.latitude),
    longitude: decimalToNumber(row.longitude),
  };
}

export function mapCityToDto(row: RawCityRecord): CityDto {
  return {
    id: row.id,
    country_id: row.country_id,
    country: row.country
      ? {
          id: row.country.id,
          iso2: row.country.iso2,
          name: row.country.name,
          name_ar: row.country.name_ar,
        }
      : null,
    slug: row.slug,
    name: row.name,
    name_ar: row.name_ar,
    state_region: row.state_region,
    state_region_ar: row.state_region_ar,
    latitude: requiredDecimalToNumber(row.latitude),
    longitude: requiredDecimalToNumber(row.longitude),
    timezone: row.timezone,
    postal_code_prefix: row.postal_code_prefix,
    is_capital: row.is_capital,
    is_active: row.is_active,
    display_order: row.display_order,
    created_at: row.created_at.toISOString(),
    updated_at: row.updated_at.toISOString(),
  };
}

export function mapCityToPublicOption(
  row: Pick<
    RawCityRecord,
    | "id"
    | "country_id"
    | "slug"
    | "name"
    | "name_ar"
    | "state_region"
    | "state_region_ar"
    | "latitude"
    | "longitude"
    | "timezone"
    | "is_capital"
  >,
): PublicCityOption {
  return {
    id: row.id,
    country_id: row.country_id,
    slug: row.slug,
    name: row.name,
    name_ar: row.name_ar,
    state_region: row.state_region,
    state_region_ar: row.state_region_ar,
    latitude: requiredDecimalToNumber(row.latitude),
    longitude: requiredDecimalToNumber(row.longitude),
    timezone: row.timezone,
    is_capital: row.is_capital,
  };
}

/**
 * Generates an ASCII kebab-case slug matching `^[a-z0-9]+(?:-[a-z0-9]+)*$`.
 */
export function slugifyCityName(name: string): string {
  const normalized = name
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");

  return normalized || "city";
}

/**
 * Great-circle Haversine distance in kilometers between two WGS84 coordinates.
 */
export function haversineDistanceKm(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number,
): number {
  const dLat = (lat2 - lat1) * DEG_TO_RAD;
  const dLng = (lng2 - lng1) * DEG_TO_RAD;
  const rLat1 = lat1 * DEG_TO_RAD;
  const rLat2 = lat2 * DEG_TO_RAD;

  const sinLat = Math.sin(dLat / 2);
  const sinLng = Math.sin(dLng / 2);
  const a =
    sinLat * sinLat + Math.cos(rLat1) * Math.cos(rLat2) * sinLng * sinLng;
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(Math.max(0, 1 - a)));
  return EARTH_RADIUS_KM * c;
}

export interface BoundingBox {
  minLat: number;
  maxLat: number;
  minLng: number;
  maxLng: number;
  crossesAntimeridian: boolean;
}

/**
 * Computes a fast bounding box around (lat, lng) for SQL coordinate pre-filtering.
 * Clamps latitude at [-90, 90] and safely widens longitude near the poles.
 */
export function computeBoundingBox(
  lat: number,
  lng: number,
  radiusKm: number,
): BoundingBox {
  const latDelta = radiusKm / KM_PER_LAT_DEGREE;
  const minLat = Math.max(-90, lat - latDelta);
  const maxLat = Math.min(90, lat + latDelta);

  const cosLat = Math.cos(lat * DEG_TO_RAD);
  if (Math.abs(cosLat) < 1e-4 || minLat <= -89.9 || maxLat >= 89.9) {
    return {
      minLat,
      maxLat,
      minLng: -180,
      maxLng: 180,
      crossesAntimeridian: false,
    };
  }

  const lngDelta = radiusKm / (KM_PER_LAT_DEGREE * Math.abs(cosLat));
  if (lngDelta >= 180) {
    return {
      minLat,
      maxLat,
      minLng: -180,
      maxLng: 180,
      crossesAntimeridian: false,
    };
  }

  const rawMinLng = lng - lngDelta;
  const rawMaxLng = lng + lngDelta;
  if (rawMinLng < -180 || rawMaxLng > 180) {
    return {
      minLat,
      maxLat,
      minLng: ((rawMinLng + 540) % 360) - 180,
      maxLng: ((rawMaxLng + 540) % 360) - 180,
      crossesAntimeridian: true,
    };
  }

  return {
    minLat,
    maxLat,
    minLng: rawMinLng,
    maxLng: rawMaxLng,
    crossesAntimeridian: false,
  };
}

export interface CurrencyFormatDescriptor {
  symbol: string;
  symbol_ar: string | null;
  symbol_position: CurrencySymbolPosition;
  decimal_digits: number;
  thousands_separator?: string;
  decimal_separator?: string;
}

/**
 * Formats a monetary amount deterministically using currency metadata
 * (`decimal_digits` e.g. 2 for USD/SAR vs 3 for KWD/BHD/JOD, bilingual symbol,
 * and `before`/`after` symbol placement).
 */
export function formatCurrencyAmount(
  amount: number,
  currency: CurrencyFormatDescriptor,
  locale: "en" | "ar" = "en",
): string {
  const digits = Math.min(4, Math.max(0, Math.trunc(currency.decimal_digits)));
  const isNegative = amount < 0;
  const absFixed = Math.abs(amount).toFixed(digits);
  const [rawIntPart, fracPart] = absFixed.split(".");

  const thousandsSep = currency.thousands_separator ?? ",";
  const decimalSep = currency.decimal_separator ?? ".";
  const groupedInt = rawIntPart.replace(/\B(?=(\d{3})+(?!\d))/g, thousandsSep);
  const formattedNumber =
    digits > 0 && fracPart !== undefined
      ? `${groupedInt}${decimalSep}${fracPart}`
      : groupedInt;

  const chosenSymbol =
    locale === "ar" && currency.symbol_ar ? currency.symbol_ar : currency.symbol;
  const spacedSymbol = chosenSymbol.length > 1;
  const body =
    currency.symbol_position === "before"
      ? `${chosenSymbol}${spacedSymbol ? " " : ""}${formattedNumber}`
      : `${formattedNumber} ${chosenSymbol}`;

  return isNegative ? `-${body}` : body;
}
