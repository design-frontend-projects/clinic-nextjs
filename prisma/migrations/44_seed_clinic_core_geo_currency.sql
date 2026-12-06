-- ============================================================================
-- 44_seed_clinic_core_geo_currency.sql
-- Idempotent Seed, RBAC Permissions, Safe Backfill & Billing Currency FKs:
--   1. 22 ISO-4217 currencies (preserving admin-selected default currency)
--   2. 21 countries (15 MENA + 6 global hubs) with Arabic/English labels
--   3. 95 major cities with verified decimal lat/long, timezones & bilingual names
--   4. Platform RBAC permissions (`platform.reference_data.*`)
--   5. Safe normalization & backfill of existing clinic_core rows
--   6. Foreign keys from all 6 platform billing tables to `currencies(code)`
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. Seed 22 ISO-4217 Currencies
-- ----------------------------------------------------------------------------
INSERT INTO clinic_core."currencies" (
  "code", "numeric_code", "name", "name_ar", "symbol", "symbol_ar",
  "symbol_position", "decimal_digits", "thousands_separator", "decimal_separator",
  "is_default", "is_active", "display_order"
) VALUES
  ('USD', '840', 'US Dollar',         'الدولار الأمريكي',  '$',   '$',       'before', 2, ',', '.', FALSE, TRUE,  10),
  ('EUR', '978', 'Euro',              'اليورو',            '€',   '€',       'before', 2, ',', '.', FALSE, TRUE,  20),
  ('GBP', '826', 'British Pound',     'الجنيه الإسترليني', '£',   '£',       'before', 2, ',', '.', FALSE, TRUE,  30),
  ('EGP', '818', 'Egyptian Pound',    'الجنيه المصري',     'EGP', 'ج.م',     'after',  2, ',', '.', FALSE, TRUE,  40),
  ('SAR', '682', 'Saudi Riyal',       'الريال السعودي',    'SAR', 'ر.س',     'after',  2, ',', '.', FALSE, TRUE,  50),
  ('AED', '784', 'UAE Dirham',        'الدرهم الإماراتي',  'AED', 'د.إ',     'after',  2, ',', '.', FALSE, TRUE,  60),
  ('KWD', '414', 'Kuwaiti Dinar',     'الدينار الكويتي',   'KWD', 'د.ك',     'after',  3, ',', '.', FALSE, TRUE,  70),
  ('QAR', '634', 'Qatari Riyal',      'الريال القطري',     'QAR', 'ر.ق',     'after',  2, ',', '.', FALSE, TRUE,  80),
  ('BHD', '048', 'Bahraini Dinar',    'الدينار البحريني',  'BHD', 'د.ب',     'after',  3, ',', '.', FALSE, TRUE,  90),
  ('OMR', '512', 'Omani Rial',        'الريال العماني',    'OMR', 'ر.ع',     'after',  3, ',', '.', FALSE, TRUE, 100),
  ('JOD', '400', 'Jordanian Dinar',   'الدينار الأردني',   'JOD', 'د.أ',     'after',  3, ',', '.', FALSE, TRUE, 110),
  ('LBP', '422', 'Lebanese Pound',    'الليرة اللبنانية',  'LBP', 'ل.ل',     'after',  2, ',', '.', FALSE, TRUE, 120),
  ('IQD', '368', 'Iraqi Dinar',       'الدينار العراقي',   'IQD', 'د.ع',     'after',  3, ',', '.', FALSE, TRUE, 130),
  ('MAD', '504', 'Moroccan Dirham',   'الدرهم المغربي',    'MAD', 'د.م',     'after',  2, ',', '.', FALSE, TRUE, 140),
  ('TND', '788', 'Tunisian Dinar',    'الدينار التونسي',   'TND', 'د.ت',     'after',  3, ',', '.', FALSE, TRUE, 150),
  ('DZD', '012', 'Algerian Dinar',    'الدينار الجزائري',  'DZD', 'د.ج',     'after',  2, ',', '.', FALSE, TRUE, 160),
  ('LYD', '434', 'Libyan Dinar',      'الدينار الليبي',    'LYD', 'د.ل',     'after',  3, ',', '.', FALSE, TRUE, 170),
  ('ILS', '376', 'Israeli New Shekel','الشيكل الجديد',     '₪',   '₪',       'after',  2, ',', '.', FALSE, TRUE, 180),
  ('TRY', '949', 'Turkish Lira',      'الليرة التركية',    '₺',   '₺',       'before', 2, ',', '.', FALSE, TRUE, 190),
  ('CAD', '124', 'Canadian Dollar',   'الدولار الكندي',    'CA$', 'د.كندي',  'before', 2, ',', '.', FALSE, TRUE, 200),
  ('CHF', '756', 'Swiss Franc',       'الفرنك السويسري',   'CHF', 'ف.س',     'before', 2, ',', '.', FALSE, TRUE, 210),
  ('INR', '356', 'Indian Rupee',      'الروبية الهندية',   '₹',   '₹',       'before', 2, ',', '.', FALSE, TRUE, 220)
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
  "display_order"       = EXCLUDED."display_order",
  "deleted_at"          = NULL;

-- Ensure USD is the default only if no active default currency exists yet
UPDATE clinic_core."currencies"
SET "is_default" = TRUE,
    "is_active"  = TRUE
WHERE "code" = 'USD'
  AND NOT EXISTS (
    SELECT 1
    FROM clinic_core."currencies" c
    WHERE c."is_default" = TRUE
      AND c."deleted_at" IS NULL
  );

-- ----------------------------------------------------------------------------
-- 2. Seed 21 Countries (15 MENA + 6 Global Hubs)
-- ----------------------------------------------------------------------------
WITH country_seed (
  "iso2", "iso3", "numeric_code", "name", "name_ar", "native_name",
  "phone_code", "flag_emoji", "region", "subregion", "currency_code",
  "default_timezone", "latitude", "longitude", "display_order"
) AS (
  VALUES
    ('EG', 'EGY', '818', 'Egypt',                'مصر',                       'مصر',                      '+20',  '🇪🇬', 'Africa',   'Northern Africa',  'EGP', 'Africa/Cairo',        26.820553,  30.802498,  10),
    ('SA', 'SAU', '682', 'Saudi Arabia',         'المملكة العربية السعودية',  'المملكة العربية السعودية', '+966', '🇸🇦', 'Asia',     'Western Asia',     'SAR', 'Asia/Riyadh',         23.885942,  45.079162,  20),
    ('AE', 'ARE', '784', 'United Arab Emirates', 'الإمارات العربية المتحدة',  'الإمارات العربية المتحدة', '+971', '🇦🇪', 'Asia',     'Western Asia',     'AED', 'Asia/Dubai',          23.424076,  53.847818,  30),
    ('KW', 'KWT', '414', 'Kuwait',               'الكويت',                    'الكويت',                   '+965', '🇰🇼', 'Asia',     'Western Asia',     'KWD', 'Asia/Kuwait',         29.311660,  47.481766,  40),
    ('QA', 'QAT', '634', 'Qatar',                'قطر',                       'قطر',                      '+974', '🇶🇦', 'Asia',     'Western Asia',     'QAR', 'Asia/Qatar',          25.354826,  51.183884,  50),
    ('BH', 'BHR', '048', 'Bahrain',              'البحرين',                   'البحرين',                  '+973', '🇧🇭', 'Asia',     'Western Asia',     'BHD', 'Asia/Bahrain',        26.066700,  50.557700,  60),
    ('OM', 'OMN', '512', 'Oman',                 'عُمان',                     'عُمان',                    '+968', '🇴🇲', 'Asia',     'Western Asia',     'OMR', 'Asia/Muscat',         21.473533,  55.975413,  70),
    ('JO', 'JOR', '400', 'Jordan',               'الأردن',                    'الأردن',                   '+962', '🇯🇴', 'Asia',     'Western Asia',     'JOD', 'Asia/Amman',          30.585164,  36.238414,  80),
    ('LB', 'LBN', '422', 'Lebanon',              'لبنان',                     'لبنان',                    '+961', '🇱🇧', 'Asia',     'Western Asia',     'LBP', 'Asia/Beirut',         33.854721,  35.862285,  90),
    ('IQ', 'IRQ', '368', 'Iraq',                 'العراق',                    'العراق',                   '+964', '🇮🇶', 'Asia',     'Western Asia',     'IQD', 'Asia/Baghdad',        33.223191,  43.679291, 100),
    ('MA', 'MAR', '504', 'Morocco',              'المغرب',                    'المغرب',                   '+212', '🇲🇦', 'Africa',   'Northern Africa',  'MAD', 'Africa/Casablanca',   31.791702,  -7.092620, 110),
    ('TN', 'TUN', '788', 'Tunisia',              'تونس',                      'تونس',                     '+216', '🇹🇳', 'Africa',   'Northern Africa',  'TND', 'Africa/Tunis',        33.886917,   9.537499, 120),
    ('DZ', 'DZA', '012', 'Algeria',              'الجزائر',                   'الجزائر',                  '+213', '🇩🇿', 'Africa',   'Northern Africa',  'DZD', 'Africa/Algiers',      28.033886,   1.659626, 130),
    ('LY', 'LBY', '434', 'Libya',                'ليبيا',                     'ليبيا',                    '+218', '🇱🇾', 'Africa',   'Northern Africa',  'LYD', 'Africa/Tripoli',      26.335100,  17.228331, 140),
    ('PS', 'PSE', '275', 'Palestine',            'فلسطين',                    'فلسطين',                   '+970', '🇵🇸', 'Asia',     'Western Asia',     'ILS', 'Asia/Hebron',         31.952162,  35.233154, 150),
    ('US', 'USA', '840', 'United States',        'الولايات المتحدة',          'United States',            '+1',   '🇺🇸', 'Americas', 'Northern America', 'USD', 'America/New_York',    37.090240, -95.712891, 160),
    ('GB', 'GBR', '826', 'United Kingdom',       'المملكة المتحدة',           'United Kingdom',           '+44',  '🇬🇧', 'Europe',   'Northern Europe',  'GBP', 'Europe/London',       55.378051,  -3.435973, 170),
    ('DE', 'DEU', '276', 'Germany',              'ألمانيا',                   'Deutschland',              '+49',  '🇩🇪', 'Europe',   'Western Europe',   'EUR', 'Europe/Berlin',       51.165691,  10.451526, 180),
    ('FR', 'FRA', '250', 'France',               'فرنسا',                     'France',                   '+33',  '🇫🇷', 'Europe',   'Western Europe',   'EUR', 'Europe/Paris',        46.227638,   2.213749, 190),
    ('TR', 'TUR', '792', 'Turkey',               'تركيا',                     'Türkiye',                  '+90',  '🇹🇷', 'Asia',     'Western Asia',     'TRY', 'Europe/Istanbul',     38.963745,  35.243322, 200),
    ('CA', 'CAN', '124', 'Canada',               'كندا',                      'Canada',                   '+1',   '🇨🇦', 'Americas', 'Northern America', 'CAD', 'America/Toronto',     56.130366,-106.346771, 210)
)
INSERT INTO clinic_core."countries" (
  "iso2", "iso3", "numeric_code", "name", "name_ar", "native_name",
  "phone_code", "flag_emoji", "region", "subregion", "default_currency_id",
  "default_timezone", "latitude", "longitude", "is_active", "display_order"
)
SELECT
  cs."iso2",
  cs."iso3",
  cs."numeric_code",
  cs."name",
  cs."name_ar",
  cs."native_name",
  cs."phone_code",
  cs."flag_emoji",
  cs."region",
  cs."subregion",
  cur."id",
  cs."default_timezone",
  cs."latitude"::DECIMAL(9, 6),
  cs."longitude"::DECIMAL(9, 6),
  TRUE,
  cs."display_order"
FROM country_seed cs
LEFT JOIN clinic_core."currencies" cur ON cur."code" = cs."currency_code"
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
  "display_order"       = EXCLUDED."display_order",
  "deleted_at"          = NULL;

-- ----------------------------------------------------------------------------
-- 3. Seed 95 Major Cities with Verified Decimal Latitude & Longitude
-- ----------------------------------------------------------------------------
WITH city_seed (
  "country_iso2", "slug", "name", "name_ar", "state_region", "state_region_ar",
  "latitude", "longitude", "timezone", "postal_code_prefix", "is_capital", "display_order"
) AS (
  VALUES
    -- Egypt (EG) - 6 cities
    ('EG', 'cairo',              'Cairo',              'القاهرة',         'Cairo Governorate',        'محافظة القاهرة',        30.044420,  31.235712, 'Africa/Cairo', '11511', TRUE,  10),
    ('EG', 'giza',               'Giza',               'الجيزة',          'Giza Governorate',         'محافظة الجيزة',         30.013056,  31.208853, 'Africa/Cairo', '12511', FALSE, 20),
    ('EG', 'alexandria',         'Alexandria',         'الإسكندرية',      'Alexandria Governorate',   'محافظة الإسكندرية',     31.200092,  29.918739, 'Africa/Cairo', '21500', FALSE, 30),
    ('EG', 'mansoura',           'Mansoura',           'المنصورة',        'Dakahlia Governorate',     'محافظة الدقهلية',       31.040948,  31.378470, 'Africa/Cairo', '35511', FALSE, 40),
    ('EG', 'tanta',              'Tanta',              'طنطا',            'Gharbia Governorate',      'محافظة الغربية',        30.786509,  31.000376, 'Africa/Cairo', '31511', FALSE, 50),
    ('EG', 'aswan',              'Aswan',              'أسوان',           'Aswan Governorate',        'محافظة أسوان',          24.088938,  32.899830, 'Africa/Cairo', '81511', FALSE, 60),

    -- Saudi Arabia (SA) - 6 cities
    ('SA', 'riyadh',             'Riyadh',             'الرياض',          'Riyadh Region',            'منطقة الرياض',          24.713552,  46.675296, 'Asia/Riyadh', '11564', TRUE,  10),
    ('SA', 'jeddah',             'Jeddah',             'جدة',             'Makkah Region',            'منطقة مكة المكرمة',     21.485811,  39.192505, 'Asia/Riyadh', '21442', FALSE, 20),
    ('SA', 'mecca',              'Mecca',              'مكة المكرمة',     'Makkah Region',            'منطقة مكة المكرمة',     21.389082,  39.857910, 'Asia/Riyadh', '24231', FALSE, 30),
    ('SA', 'medina',             'Medina',             'المدينة المنورة', 'Al Madinah Region',        'منطقة المدينة المنورة', 24.524654,  39.569184, 'Asia/Riyadh', '42311', FALSE, 40),
    ('SA', 'dammam',             'Dammam',             'الدمام',          'Eastern Province',         'المنطقة الشرقية',       26.420683,  50.088794, 'Asia/Riyadh', '32241', FALSE, 50),
    ('SA', 'khobar',             'Khobar',             'الخبر',           'Eastern Province',         'المنطقة الشرقية',       26.217191,  50.197138, 'Asia/Riyadh', '34424', FALSE, 60),

    -- United Arab Emirates (AE) - 5 cities
    ('AE', 'abu-dhabi',          'Abu Dhabi',          'أبو ظبي',         'Abu Dhabi Emirate',        'إمارة أبو ظبي',         24.453884,  54.377344, 'Asia/Dubai', NULL, TRUE,  10),
    ('AE', 'dubai',              'Dubai',              'دبي',             'Dubai Emirate',            'إمارة دبي',             25.204849,  55.270783, 'Asia/Dubai', NULL, FALSE, 20),
    ('AE', 'sharjah',            'Sharjah',            'الشارقة',         'Sharjah Emirate',          'إمارة الشارقة',         25.346255,  55.420932, 'Asia/Dubai', NULL, FALSE, 30),
    ('AE', 'ajman',              'Ajman',              'عجمان',           'Ajman Emirate',            'إمارة عجمان',           25.405216,  55.513643, 'Asia/Dubai', NULL, FALSE, 40),
    ('AE', 'al-ain',             'Al Ain',             'العين',           'Abu Dhabi Emirate',        'إمارة أبو ظبي',         24.130162,  55.802312, 'Asia/Dubai', NULL, FALSE, 50),

    -- Kuwait (KW) - 4 cities
    ('KW', 'kuwait-city',        'Kuwait City',        'مدينة الكويت',    'Al Asimah Governorate',    'محافظة العاصمة',        29.375859,  47.977405, 'Asia/Kuwait', '13001', TRUE,  10),
    ('KW', 'hawalli',            'Hawalli',            'حولي',            'Hawalli Governorate',      'محافظة حولي',           29.332778,  48.028611, 'Asia/Kuwait', '32001', FALSE, 20),
    ('KW', 'salmiya',            'Salmiya',            'السالمية',        'Hawalli Governorate',      'محافظة حولي',           29.333889,  48.076111, 'Asia/Kuwait', '20001', FALSE, 30),
    ('KW', 'farwaniya',          'Al Farwaniyah',      'الفروانية',       'Al Farwaniyah Governorate','محافظة الفروانية',      29.277500,  47.958611, 'Asia/Kuwait', '80001', FALSE, 40),

    -- Qatar (QA) - 4 cities
    ('QA', 'doha',               'Doha',               'الدوحة',          'Ad Dawhah Municipality',   'بلدية الدوحة',          25.285447,  51.531040, 'Asia/Qatar', NULL, TRUE,  10),
    ('QA', 'al-wakrah',          'Al Wakrah',          'الوكرة',          'Al Wakrah Municipality',   'بلدية الوكرة',          25.171510,  51.603371, 'Asia/Qatar', NULL, FALSE, 20),
    ('QA', 'al-khor',            'Al Khor',            'الخور',           'Al Khor Municipality',     'بلدية الخور',           25.680408,  51.496850, 'Asia/Qatar', NULL, FALSE, 30),
    ('QA', 'lusail',             'Lusail',             'لوسيل',           'Al Daayen Municipality',   'بلدية الضعاين',         25.419500,  51.490400, 'Asia/Qatar', NULL, FALSE, 40),

    -- Bahrain (BH) - 4 cities
    ('BH', 'manama',             'Manama',             'المنامة',         'Capital Governorate',      'محافظة العاصمة',        26.228516,  50.586050, 'Asia/Bahrain', '301', TRUE,  10),
    ('BH', 'muharraq',           'Muharraq',           'المحرق',          'Muharraq Governorate',     'محافظة المحرق',         26.257222,  50.611944, 'Asia/Bahrain', '201', FALSE, 20),
    ('BH', 'riffa',              'Riffa',              'الرفاع',          'Southern Governorate',     'المحافظة الجنوبية',     26.130000,  50.555000, 'Asia/Bahrain', '901', FALSE, 30),
    ('BH', 'isa-town',           'Isa Town',           'مدينة عيسى',      'Southern Governorate',     'المحافظة الجنوبية',     26.173611,  50.547778, 'Asia/Bahrain', '801', FALSE, 40),

    -- Oman (OM) - 4 cities
    ('OM', 'muscat',             'Muscat',             'مسقط',            'Muscat Governorate',       'محافظة مسقط',           23.588031,  58.382872, 'Asia/Muscat', '100', TRUE,  10),
    ('OM', 'salalah',            'Salalah',            'صلالة',           'Dhofar Governorate',       'محافظة ظفار',           17.015055,  54.092369, 'Asia/Muscat', '211', FALSE, 20),
    ('OM', 'sohar',              'Sohar',              'صحار',            'Al Batinah North',         'شمال الباطنة',          24.364345,  56.746798, 'Asia/Muscat', '311', FALSE, 30),
    ('OM', 'nizwa',              'Nizwa',              'نزوى',            'Ad Dakhiliyah',            'محافظة الداخلية',       22.933333,  57.533333, 'Asia/Muscat', '611', FALSE, 40),

    -- Jordan (JO) - 4 cities
    ('JO', 'amman',              'Amman',              'عمّان',           'Amman Governorate',        'محافظة العاصمة',        31.953949,  35.910635, 'Asia/Amman', '11118', TRUE,  10),
    ('JO', 'irbid',              'Irbid',              'إربد',            'Irbid Governorate',        'محافظة إربد',           32.556963,  35.846933, 'Asia/Amman', '21110', FALSE, 20),
    ('JO', 'zarqa',              'Zarqa',              'الزرقاء',         'Zarqa Governorate',        'محافظة الزرقاء',        32.072750,  36.087960, 'Asia/Amman', '13110', FALSE, 30),
    ('JO', 'aqaba',              'Aqaba',              'العقبة',          'Aqaba Governorate',        'محافظة العقبة',         29.532052,  35.006321, 'Asia/Amman', '77110', FALSE, 40),

    -- Lebanon (LB) - 4 cities
    ('LB', 'beirut',             'Beirut',             'بيروت',           'Beirut Governorate',       'محافظة بيروت',          33.893791,  35.501777, 'Asia/Beirut', '1100', TRUE,  10),
    ('LB', 'tripoli',            'Tripoli',            'طرابلس',          'North Governorate',        'محافظة الشمال',         34.436667,  35.849722, 'Asia/Beirut', '1300', FALSE, 20),
    ('LB', 'sidon',              'Sidon',              'صيدا',            'South Governorate',        'محافظة الجنوب',         33.557072,  35.372940, 'Asia/Beirut', '1600', FALSE, 30),
    ('LB', 'byblos',             'Byblos',             'جبيل',            'Keserwan-Jbeil',           'محافظة كسروان جبيل',    34.123000,  35.651900, 'Asia/Beirut', '1401', FALSE, 40),

    -- Iraq (IQ) - 4 cities
    ('IQ', 'baghdad',            'Baghdad',            'بغداد',           'Baghdad Governorate',      'محافظة بغداد',          33.315241,  44.366067, 'Asia/Baghdad', '10001', TRUE,  10),
    ('IQ', 'basra',              'Basra',              'البصرة',          'Basra Governorate',        'محافظة البصرة',         30.508102,  47.783489, 'Asia/Baghdad', '61001', FALSE, 20),
    ('IQ', 'erbil',              'Erbil',              'أربيل',           'Erbil Governorate',        'محافظة أربيل',          36.191113,  44.009167, 'Asia/Baghdad', '44001', FALSE, 30),
    ('IQ', 'mosul',              'Mosul',              'الموصل',          'Nineveh Governorate',      'محافظة نينوى',          36.348900,  43.157700, 'Asia/Baghdad', '41001', FALSE, 40),

    -- Morocco (MA) - 5 cities
    ('MA', 'rabat',              'Rabat',              'الرباط',          'Rabat-Salé-Kénitra',       'الرباط سلا القنيطرة',   34.020882,  -6.841650, 'Africa/Casablanca', '10000', TRUE,  10),
    ('MA', 'casablanca',         'Casablanca',         'الدار البيضاء',   'Casablanca-Settat',        'الدار البيضاء سطات',    33.573110,  -7.589843, 'Africa/Casablanca', '20000', FALSE, 20),
    ('MA', 'marrakesh',          'Marrakesh',          'مراكش',           'Marrakesh-Safi',           'مراكش آسفي',            31.629472,  -7.981084, 'Africa/Casablanca', '40000', FALSE, 30),
    ('MA', 'tangier',            'Tangier',            'طنجة',            'Tanger-Tetouan-Al Hoceima','طنجة تطوان الحسيمة',    35.759465,  -5.833954, 'Africa/Casablanca', '90000', FALSE, 40),
    ('MA', 'fez',                'Fez',                'فاس',             'Fès-Meknès',               'فاس مكناس',             34.018125,  -5.007845, 'Africa/Casablanca', '30000', FALSE, 50),

    -- Tunisia (TN) - 4 cities
    ('TN', 'tunis',              'Tunis',              'تونس',            'Tunis Governorate',        'ولاية تونس',            36.806495,  10.181532, 'Africa/Tunis', '1000', TRUE,  10),
    ('TN', 'sfax',               'Sfax',               'صفاقس',           'Sfax Governorate',         'ولاية صفاقس',           34.740556,  10.760278, 'Africa/Tunis', '3000', FALSE, 20),
    ('TN', 'sousse',             'Sousse',             'سوسة',            'Sousse Governorate',       'ولاية سوسة',            35.825603,  10.608395, 'Africa/Tunis', '4000', FALSE, 30),
    ('TN', 'bizerte',            'Bizerte',            'بنزرت',           'Bizerte Governorate',      'ولاية بنزرت',           37.274423,   9.873910, 'Africa/Tunis', '7000', FALSE, 40),

    -- Algeria (DZ) - 4 cities
    ('DZ', 'algiers',            'Algiers',            'الجزائر العاصمة', 'Algiers Province',         'ولاية الجزائر',         36.753768,   3.058756, 'Africa/Algiers', '16000', TRUE,  10),
    ('DZ', 'oran',               'Oran',               'وهران',           'Oran Province',            'ولاية وهران',           35.697070,  -0.630799, 'Africa/Algiers', '31000', FALSE, 20),
    ('DZ', 'constantine',        'Constantine',        'قسنطينة',         'Constantine Province',     'ولاية قسنطينة',         36.365000,   6.614722, 'Africa/Algiers', '25000', FALSE, 30),
    ('DZ', 'annaba',             'Annaba',             'عنابة',           'Annaba Province',          'ولاية عنابة',           36.900000,   7.766667, 'Africa/Algiers', '23000', FALSE, 40),

    -- Libya (LY) - 4 cities
    ('LY', 'tripoli',            'Tripoli',            'طرابلس',          'Tripoli District',         'شعبية طرابلس',          32.887209,  13.191338, 'Africa/Tripoli', NULL, TRUE,  10),
    ('LY', 'benghazi',           'Benghazi',           'بنغازي',          'Benghazi District',        'شعبية بنغازي',          32.119424,  20.086791, 'Africa/Tripoli', NULL, FALSE, 20),
    ('LY', 'misrata',            'Misrata',            'مصراتة',          'Misrata District',         'شعبية مصراتة',          32.375352,  15.092541, 'Africa/Tripoli', NULL, FALSE, 30),
    ('LY', 'sabha',              'Sabha',              'سبها',            'Sabha District',           'شعبية سبها',            27.037660,  14.428320, 'Africa/Tripoli', NULL, FALSE, 40),

    -- Palestine (PS) - 4 cities
    ('PS', 'jerusalem',          'Jerusalem',          'القدس',           'Jerusalem Governorate',    'محافظة القدس',          31.768319,  35.213710, 'Asia/Jerusalem', NULL, TRUE,  10),
    ('PS', 'ramallah',           'Ramallah',           'رام الله',        'Ramallah & Al-Bireh',      'محافظة رام الله والبيرة',31.903764,  35.203418, 'Asia/Hebron',    NULL, FALSE, 20),
    ('PS', 'nablus',             'Nablus',             'نابلس',           'Nablus Governorate',       'محافظة نابلس',          32.221111,  35.254444, 'Asia/Hebron',    NULL, FALSE, 30),
    ('PS', 'gaza',               'Gaza City',          'غزة',             'Gaza Governorate',         'محافظة غزة',            31.501695,  34.466844, 'Asia/Gaza',      NULL, FALSE, 40),

    -- United States (US) - 6 cities
    ('US', 'washington-dc',      'Washington, D.C.',   'واشنطن العاصمة',  'District of Columbia',     'مقاطعة كولومبيا',       38.907192, -77.036871, 'America/New_York',    '20001', TRUE,  10),
    ('US', 'new-york',           'New York',           'نيويورك',         'New York',                 'نيويورك',               40.712775, -74.005973, 'America/New_York',    '10001', FALSE, 20),
    ('US', 'los-angeles',        'Los Angeles',        'لوس أنجلوس',      'California',               'كاليفورنيا',            34.052234,-118.243685, 'America/Los_Angeles', '90001', FALSE, 30),
    ('US', 'chicago',            'Chicago',            'شيكاغو',          'Illinois',                 'إلينوي',                41.878114, -87.629798, 'America/Chicago',     '60601', FALSE, 40),
    ('US', 'houston',            'Houston',            'هيوستن',          'Texas',                    'تكساس',                 29.760427, -95.369803, 'America/Chicago',     '77001', FALSE, 50),
    ('US', 'miami',              'Miami',              'ميامي',           'Florida',                  'فلوريدا',               25.761680, -80.191790, 'America/New_York',    '33101', FALSE, 60),

    -- United Kingdom (GB) - 5 cities
    ('GB', 'london',             'London',             'لندن',            'Greater London',           'لندن الكبرى',           51.507351,  -0.127758, 'Europe/London', 'SW1A', TRUE,  10),
    ('GB', 'manchester',         'Manchester',         'مانشستر',         'Greater Manchester',       'مانشستر الكبرى',        53.480759,  -2.242631, 'Europe/London', 'M1',   FALSE, 20),
    ('GB', 'birmingham',         'Birmingham',         'برمنغهام',        'West Midlands',            'ويست ميدلاندز',         52.486243,  -1.890401, 'Europe/London', 'B1',   FALSE, 30),
    ('GB', 'edinburgh',          'Edinburgh',          'إدنبرة',          'Scotland',                 'إسكتلندا',              55.953252,  -3.188267, 'Europe/London', 'EH1',  FALSE, 40),
    ('GB', 'leeds',              'Leeds',              'ليدز',            'West Yorkshire',           'غرب يوركشاير',          53.800755,  -1.549077, 'Europe/London', 'LS1',  FALSE, 50),

    -- Germany (DE) - 5 cities
    ('DE', 'berlin',             'Berlin',             'برلين',           'Berlin',                   'برلين',                 52.520007,  13.404954, 'Europe/Berlin', '10115', TRUE,  10),
    ('DE', 'munich',             'Munich',             'ميونخ',           'Bavaria',                  'بافاريا',               48.135125,  11.581981, 'Europe/Berlin', '80331', FALSE, 20),
    ('DE', 'frankfurt',          'Frankfurt',          'فرانكفورت',       'Hesse',                    'هيسن',                  50.110922,   8.682127, 'Europe/Berlin', '60311', FALSE, 30),
    ('DE', 'hamburg',            'Hamburg',            'هامبورغ',         'Hamburg',                  'هامبورغ',               53.551085,   9.993682, 'Europe/Berlin', '20095', FALSE, 40),
    ('DE', 'cologne',            'Cologne',            'كولونيا',         'North Rhine-Westphalia',   'شمال الراين-وستفاليا',  50.937531,   6.960279, 'Europe/Berlin', '50667', FALSE, 50),

    -- France (FR) - 4 cities
    ('FR', 'paris',              'Paris',              'باريس',           'Île-de-France',            'إيل دو فرانس',          48.856614,   2.352222, 'Europe/Paris', '75001', TRUE,  10),
    ('FR', 'lyon',               'Lyon',               'ليون',            'Auvergne-Rhône-Alpes',     'أوفيرن-رون ألب',        45.764043,   4.835659, 'Europe/Paris', '69001', FALSE, 20),
    ('FR', 'marseille',          'Marseille',          'مرسيليا',         'Provence-Alpes-Côte d''Azur', 'بروفانس ألب كوت دازور', 43.296482,   5.369780, 'Europe/Paris', '13001', FALSE, 30),
    ('FR', 'toulouse',           'Toulouse',           'تولوز',           'Occitanie',                'أوكسيتاني',             43.604652,   1.444209, 'Europe/Paris', '31000', FALSE, 40),

    -- Turkey (TR) - 5 cities
    ('TR', 'ankara',             'Ankara',             'أنقرة',           'Ankara Province',          'محافظة أنقرة',          39.933364,  32.859742, 'Europe/Istanbul', '06000', TRUE,  10),
    ('TR', 'istanbul',           'Istanbul',           'إسطنبول',         'Istanbul Province',        'محافظة إسطنبول',        41.008238,  28.978359, 'Europe/Istanbul', '34000', FALSE, 20),
    ('TR', 'izmir',              'Izmir',              'إزمير',           'Izmir Province',           'محافظة إزمير',          38.423734,  27.142826, 'Europe/Istanbul', '35000', FALSE, 30),
    ('TR', 'antalya',            'Antalya',            'أنطاليا',         'Antalya Province',         'محافظة أنطاليا',        36.896891,  30.713323, 'Europe/Istanbul', '07000', FALSE, 40),
    ('TR', 'bursa',              'Bursa',              'بورصة',           'Bursa Province',           'محافظة بورصة',          40.188528,  29.060964, 'Europe/Istanbul', '16000', FALSE, 50),

    -- Canada (CA) - 4 cities
    ('CA', 'ottawa',             'Ottawa',             'أوتاوا',          'Ontario',                  'أونتاريو',              45.421530, -75.697193, 'America/Toronto',   'K1A', TRUE,  10),
    ('CA', 'toronto',            'Toronto',            'تورونتو',         'Ontario',                  'أونتاريو',              43.653226, -79.383184, 'America/Toronto',   'M5H', FALSE, 20),
    ('CA', 'montreal',           'Montreal',           'مونتريال',        'Quebec',                   'كيبيك',                 45.501689, -73.567256, 'America/Toronto',   'H2Y', FALSE, 30),
    ('CA', 'vancouver',          'Vancouver',          'فانكوفر',         'British Columbia',         'كولومبيا البريطانية',   49.282729,-123.120738, 'America/Vancouver', 'V6B', FALSE, 40)
)
INSERT INTO clinic_core."cities" (
  "country_id", "slug", "name", "name_ar", "state_region", "state_region_ar",
  "latitude", "longitude", "timezone", "postal_code_prefix", "is_capital",
  "is_active", "display_order"
)
SELECT
  co."id",
  cs."slug",
  cs."name",
  cs."name_ar",
  cs."state_region",
  cs."state_region_ar",
  cs."latitude"::DECIMAL(9, 6),
  cs."longitude"::DECIMAL(9, 6),
  cs."timezone",
  cs."postal_code_prefix",
  cs."is_capital",
  TRUE,
  cs."display_order"
FROM city_seed cs
JOIN clinic_core."countries" co ON co."iso2" = cs."country_iso2"
ON CONFLICT ("country_id", "slug") DO UPDATE SET
  "name"               = EXCLUDED."name",
  "name_ar"            = EXCLUDED."name_ar",
  "state_region"       = EXCLUDED."state_region",
  "state_region_ar"    = EXCLUDED."state_region_ar",
  "latitude"           = EXCLUDED."latitude",
  "longitude"          = EXCLUDED."longitude",
  "timezone"           = EXCLUDED."timezone",
  "postal_code_prefix" = EXCLUDED."postal_code_prefix",
  "is_capital"         = EXCLUDED."is_capital",
  "display_order"      = EXCLUDED."display_order",
  "deleted_at"         = NULL;

-- ----------------------------------------------------------------------------
-- 4. Platform RBAC Permissions for Reference Data
-- ----------------------------------------------------------------------------
WITH ref_perms ("name", "description") AS (
  VALUES
    ('platform.reference_data.view',   'Can view global currencies, countries, and cities reference catalogs'),
    ('platform.reference_data.manage', 'Can create, update, toggle, and set defaults on global currencies, countries, and cities')
)
INSERT INTO clinic_core."permissions" ("id", "name", "description", "scope", "category_id", "group_id")
SELECT
  gen_random_uuid(),
  rp."name",
  rp."description",
  'platform'::clinic_core."PermissionScope",
  c."id",
  g."id"
FROM ref_perms rp
LEFT JOIN clinic_core."permission_categories" c ON c."name" = 'Platform Administration'
LEFT JOIN clinic_core."permission_groups" g ON g."name" = 'Platform Security & Settings'
ON CONFLICT ("name") DO UPDATE SET
  "description" = EXCLUDED."description",
  "scope"       = EXCLUDED."scope",
  "category_id" = EXCLUDED."category_id",
  "group_id"    = EXCLUDED."group_id",
  "is_active"   = TRUE,
  "deleted_at"  = NULL;

INSERT INTO clinic_core."platform_role_permissions" ("id", "role_id", "permission_id")
SELECT gen_random_uuid(), r."id", p."id"
FROM clinic_core."platform_roles" r
CROSS JOIN clinic_core."permissions" p
WHERE r."name" IN ('Platform Owner', 'Super Admin', 'Platform Admin')
  AND p."name" IN ('platform.reference_data.view', 'platform.reference_data.manage')
ON CONFLICT ("role_id", "permission_id") DO NOTHING;

INSERT INTO clinic_core."platform_role_permissions" ("id", "role_id", "permission_id")
SELECT gen_random_uuid(), r."id", p."id"
FROM clinic_core."platform_roles" r
CROSS JOIN clinic_core."permissions" p
WHERE r."name" IN ('Billing Admin', 'Support Agent')
  AND p."name" = 'platform.reference_data.view'
ON CONFLICT ("role_id", "permission_id") DO NOTHING;

-- ----------------------------------------------------------------------------
-- 5. Safe Normalization & Additive FK Backfill
-- ----------------------------------------------------------------------------
UPDATE clinic_core."subscription_plans"
SET "currency" = upper(btrim("currency"))
WHERE "currency" IS DISTINCT FROM upper(btrim("currency"));

UPDATE clinic_core."tenant_subscriptions"
SET "currency" = upper(btrim("currency"))
WHERE "currency" IS DISTINCT FROM upper(btrim("currency"));

UPDATE clinic_core."billing_invoices"
SET "currency" = upper(btrim("currency"))
WHERE "currency" IS DISTINCT FROM upper(btrim("currency"));

UPDATE clinic_core."billing_payments"
SET "currency" = upper(btrim("currency"))
WHERE "currency" IS DISTINCT FROM upper(btrim("currency"));

UPDATE clinic_core."billing_refunds"
SET "currency" = upper(btrim("currency"))
WHERE "currency" IS DISTINCT FROM upper(btrim("currency"));

UPDATE clinic_core."failed_payment_attempts"
SET "currency" = upper(btrim("currency"))
WHERE "currency" IS DISTINCT FROM upper(btrim("currency"));

-- Backfill country_id on tenants, tenant_registrations & tax_configurations from legacy country string
UPDATE clinic_core."tenants" t
SET "country_id" = c."id"
FROM clinic_core."countries" c
WHERE t."country_id" IS NULL
  AND t."country" IS NOT NULL
  AND (
    upper(btrim(t."country")) = c."iso2"
    OR upper(btrim(t."country")) = c."iso3"
    OR lower(btrim(t."country")) = lower(c."name")
    OR btrim(t."country") = c."name_ar"
  );

UPDATE clinic_core."tenant_registrations" tr
SET "country_id" = c."id"
FROM clinic_core."countries" c
WHERE tr."country_id" IS NULL
  AND tr."country" IS NOT NULL
  AND (
    upper(btrim(tr."country")) = c."iso2"
    OR upper(btrim(tr."country")) = c."iso3"
    OR lower(btrim(tr."country")) = lower(c."name")
    OR btrim(tr."country") = c."name_ar"
  );

UPDATE clinic_core."tax_configurations" tc
SET "country_id" = c."id"
FROM clinic_core."countries" c
WHERE tc."country_id" IS NULL
  AND tc."country" IS NOT NULL
  AND (
    upper(btrim(tc."country")) = c."iso2"
    OR upper(btrim(tc."country")) = c."iso3"
    OR lower(btrim(tc."country")) = lower(c."name")
    OR btrim(tc."country") = c."name_ar"
  );

-- Backfill tenants.default_currency_id from matched country or active subscription currency
UPDATE clinic_core."tenants" t
SET "default_currency_id" = c."default_currency_id"
FROM clinic_core."countries" c
WHERE t."default_currency_id" IS NULL
  AND t."country_id" = c."id"
  AND c."default_currency_id" IS NOT NULL;

UPDATE clinic_core."tenants" t
SET "default_currency_id" = cur."id"
FROM clinic_core."tenant_subscriptions" ts
JOIN clinic_core."currencies" cur ON cur."code" = ts."currency"
WHERE t."default_currency_id" IS NULL
  AND ts."tenant_id" = t."id";

-- ----------------------------------------------------------------------------
-- 6. Attach Currency Code FKs Across All 6 Platform Billing Tables
-- ----------------------------------------------------------------------------
DO $$
DECLARE
  tbl TEXT;
  fk_name TEXT;
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'subscription_plans',
    'tenant_subscriptions',
    'billing_invoices',
    'billing_payments',
    'billing_refunds',
    'failed_payment_attempts'
  ]
  LOOP
    fk_name := tbl || '_currency_fkey';
    IF NOT EXISTS (
      SELECT 1
      FROM pg_constraint con
      JOIN pg_class rel ON rel.oid = con.conrelid
      JOIN pg_namespace nsp ON nsp.oid = rel.relnamespace
      WHERE nsp.nspname = 'clinic_core'
        AND rel.relname = tbl
        AND con.conname = fk_name
    ) THEN
      EXECUTE format(
        'ALTER TABLE clinic_core.%I ADD CONSTRAINT %I FOREIGN KEY ("currency") REFERENCES clinic_core."currencies"("code") ON UPDATE CASCADE ON DELETE RESTRICT;',
        tbl, fk_name
      );
    END IF;
  END LOOP;
END $$;
