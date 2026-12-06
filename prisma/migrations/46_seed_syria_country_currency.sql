-- ============================================================================
-- 46_seed_syria_country_currency.sql
-- Idempotent seed for Syrian Pound (SYP) and Syria (SY) in clinic_core
-- ============================================================================

-- 1. Seed Syrian Pound (SYP) into clinic_core.currencies
INSERT INTO clinic_core."currencies" (
  "code", "numeric_code", "name", "name_ar", "symbol", "symbol_ar",
  "symbol_position", "decimal_digits", "thousands_separator", "decimal_separator",
  "is_default", "is_active", "display_order"
) VALUES (
  'SYP', '760', 'Syrian Pound', 'الليرة السورية', 'SYP', 'ل.س',
  'after'::clinic_core."CurrencySymbolPosition", 2, ',', '.',
  FALSE, TRUE, 125
)
ON CONFLICT ("code") DO UPDATE SET
  "numeric_code"        = EXCLUDED."numeric_code",
  "name"                = EXCLUDED."name",
  "name_ar"             = EXCLUDED."name_ar",
  "symbol"              = EXCLUDED."symbol",
  "symbol_ar"           = EXCLUDED."symbol_ar",
  "symbol_position"     = EXCLUDED."symbol_position",
  "decimal_digits"      = EXCLUDED."decimal_digits",
  "thousands_separator" = EXCLUDED."thousands_separator",
  "decimal_separator"   = EXCLUDED."decimal_separator",
  "is_active"           = EXCLUDED."is_active",
  "display_order"       = EXCLUDED."display_order",
  "deleted_at"          = NULL;

-- 2. Seed Syria (SY) into clinic_core.countries linked to SYP
INSERT INTO clinic_core."countries" (
  "iso2", "iso3", "numeric_code", "name", "name_ar", "native_name",
  "phone_code", "flag_emoji", "region", "subregion", "default_currency_id",
  "default_timezone", "latitude", "longitude", "is_active", "display_order"
)
SELECT
  'SY',
  'SYR',
  '760',
  'Syria',
  'سوريا',
  'سوريا',
  '+963',
  '🇸🇾',
  'Asia',
  'Western Asia',
  cur."id",
  'Asia/Damascus',
  34.802075::DECIMAL(9, 6),
  38.996815::DECIMAL(9, 6),
  TRUE,
  95
FROM clinic_core."currencies" cur
WHERE cur."code" = 'SYP'
ON CONFLICT ("iso2") DO UPDATE SET
  "iso3"                = EXCLUDED."iso3",
  "numeric_code"        = EXCLUDED."numeric_code",
  "name"                = EXCLUDED."name",
  "name_ar"             = EXCLUDED."name_ar",
  "native_name"         = EXCLUDED."native_name",
  "phone_code"          = EXCLUDED."phone_code",
  "flag_emoji"          = EXCLUDED."flag_emoji",
  "region"              = EXCLUDED."region",
  "subregion"           = EXCLUDED."subregion",
  "default_currency_id" = EXCLUDED."default_currency_id",
  "default_timezone"    = EXCLUDED."default_timezone",
  "latitude"            = EXCLUDED."latitude",
  "longitude"           = EXCLUDED."longitude",
  "is_active"           = EXCLUDED."is_active",
  "display_order"       = EXCLUDED."display_order",
  "deleted_at"          = NULL;
