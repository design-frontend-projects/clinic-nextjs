import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  computeBoundingBox,
  formatCurrencyAmount,
  haversineDistanceKm,
  slugifyCityName,
  type RawCityRecord,
  type RawCountryRecord,
  type RawCurrencyRecord,
} from "@/features/geo-currency/domain/mappers";
import type { GeoCurrencyRepository } from "@/features/geo-currency/repositories/geo-currency.repository";
import { createGeoCurrencyService } from "@/features/geo-currency/services/geo-currency.service";
import {
  cityUpsertSchema,
  countryUpsertSchema,
  currencyUpsertSchema,
} from "@/types/geo-currency.types";

const NOW = new Date("2026-12-06T00:00:00.000Z");
const USD_ID = "11111111-1111-4111-8111-111111111111";
const KWD_ID = "22222222-2222-4222-8222-222222222222";
const EG_ID = "33333333-3333-4333-8333-333333333333";
const AE_ID = "44444444-4444-4444-8444-444444444444";
const CAIRO_ID = "55555555-5555-4555-8555-555555555555";
const GIZA_ID = "66666666-6666-4666-8666-666666666666";
const ALEX_ID = "77777777-7777-4777-8777-777777777777";
const ADMIN_ACTOR = { id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", email: "owner@clinic.test" };

function makeCurrency(overrides: Partial<RawCurrencyRecord> = {}): RawCurrencyRecord {
  return {
    id: USD_ID,
    code: "USD",
    numeric_code: "840",
    name: "US Dollar",
    name_ar: "الدولار الأمريكي",
    symbol: "$",
    symbol_ar: "$",
    symbol_position: "before",
    decimal_digits: 2,
    thousands_separator: ",",
    decimal_separator: ".",
    is_default: true,
    is_active: true,
    display_order: 10,
    created_at: NOW,
    updated_at: NOW,
    ...overrides,
  };
}

function makeCountry(overrides: Partial<RawCountryRecord> = {}): RawCountryRecord {
  return {
    id: EG_ID,
    iso2: "EG",
    iso3: "EGY",
    numeric_code: "818",
    name: "Egypt",
    name_ar: "مصر",
    native_name: "مصر",
    phone_code: "+20",
    flag_emoji: "🇪🇬",
    region: "Africa",
    subregion: "Northern Africa",
    default_currency_id: USD_ID,
    default_currency: {
      id: USD_ID,
      code: "USD",
      symbol: "$",
      symbol_ar: "$",
      decimal_digits: 2,
    },
    default_timezone: "Africa/Cairo",
    latitude: 26.820553,
    longitude: 30.802498,
    is_active: true,
    display_order: 10,
    _count: { cities: 6 },
    created_at: NOW,
    updated_at: NOW,
    ...overrides,
  };
}

function makeCity(overrides: Partial<RawCityRecord> = {}): RawCityRecord {
  return {
    id: CAIRO_ID,
    country_id: EG_ID,
    country: { id: EG_ID, iso2: "EG", name: "Egypt", name_ar: "مصر" },
    slug: "cairo",
    name: "Cairo",
    name_ar: "القاهرة",
    state_region: "Cairo Governorate",
    state_region_ar: "محافظة القاهرة",
    latitude: 30.04442,
    longitude: 31.235712,
    timezone: "Africa/Cairo",
    postal_code_prefix: "11511",
    is_capital: true,
    is_active: true,
    display_order: 10,
    created_at: NOW,
    updated_at: NOW,
    ...overrides,
  };
}

function createMockRepo(): GeoCurrencyRepository {
  return {
    listActiveCurrencies: vi.fn(),
    listAdminCurrencies: vi.fn(),
    findCurrencyById: vi.fn(),
    findCurrencyByCode: vi.fn(),
    createCurrency: vi.fn(),
    updateCurrency: vi.fn(),
    setDefaultCurrencyAtomic: vi.fn(),
    listActiveCountries: vi.fn(),
    listAdminCountries: vi.fn(),
    findCountryById: vi.fn(),
    findCountryByIso2: vi.fn(),
    createCountry: vi.fn(),
    updateCountry: vi.fn(),
    listActiveCitiesByCountry: vi.fn(),
    listAdminCities: vi.fn(),
    findCityById: vi.fn(),
    findCityByCountryAndSlug: vi.fn(),
    createCity: vi.fn(),
    updateCity: vi.fn(),
    findActiveCitiesInBoundingBox: vi.fn(),
    recordPlatformAuditLog: vi.fn(),
  };
}

describe("geo-currency domain & Zod schemas", () => {
  it("normalizes uppercase ISO codes and validates coordinate & decimal bounds", () => {
    const parsedCur = currencyUpsertSchema.parse({
      code: "kwd",
      numeric_code: "414",
      name: "Kuwaiti Dinar",
      name_ar: "الدينار الكويتي",
      symbol: "KWD",
      symbol_ar: "د.ك",
      symbol_position: "after",
      decimal_digits: 3,
    });
    expect(parsedCur.code).toBe("KWD");
    expect(parsedCur.decimal_digits).toBe(3);

    expect(
      currencyUpsertSchema.safeParse({
        code: "US",
        name: "Bad",
        name_ar: "خطأ",
        symbol: "$",
      }).success,
    ).toBe(false);

    expect(
      countryUpsertSchema.safeParse({
        iso2: "eg",
        iso3: "egy",
        name: "Egypt",
        name_ar: "مصر",
        phone_code: "20", // missing leading +
      }).success,
    ).toBe(false);

    expect(
      cityUpsertSchema.safeParse({
        country_id: EG_ID,
        name: "Out of bounds",
        name_ar: "خارج النطاق",
        latitude: 95,
        longitude: 31,
      }).success,
    ).toBe(false);
  });

  it("formats currency amounts accurately for en/ar and 2/3 decimal places", () => {
    expect(
      formatCurrencyAmount(
        1250.5,
        {
          symbol: "$",
          symbol_ar: "$",
          symbol_position: "before",
          decimal_digits: 2,
        },
        "en",
      ),
    ).toBe("$1,250.50");

    expect(
      formatCurrencyAmount(
        42.7,
        {
          symbol: "KWD",
          symbol_ar: "د.ك",
          symbol_position: "after",
          decimal_digits: 3,
        },
        "ar",
      ),
    ).toBe("42.700 د.ك");

    expect(
      formatCurrencyAmount(
        -19.5,
        {
          symbol: "SAR",
          symbol_ar: "ر.س",
          symbol_position: "after",
          decimal_digits: 2,
        },
        "en",
      ),
    ).toBe("-19.50 SAR");
  });

  it("computes accurate Haversine distances, bounding boxes, and slugs", () => {
    const cairoToRiyadh = haversineDistanceKm(30.04442, 31.235712, 24.713552, 46.675296);
    expect(cairoToRiyadh).toBeGreaterThan(1620);
    expect(cairoToRiyadh).toBeLessThan(1645);

    const dubaiToAbuDhabi = haversineDistanceKm(25.204849, 55.270783, 24.453884, 54.377344);
    expect(dubaiToAbuDhabi).toBeGreaterThan(115);
    expect(dubaiToAbuDhabi).toBeLessThan(135);

    const box = computeBoundingBox(30.04442, 31.235712, 50);
    expect(box.crossesAntimeridian).toBe(false);
    expect(box.minLat).toBeLessThan(30.04442);
    expect(box.maxLat).toBeGreaterThan(30.04442);

    expect(slugifyCityName("Al Khobar / Eastern")).toBe("al-khobar-eastern");
  });
});

describe("geoCurrencyService", () => {
  let repo: GeoCurrencyRepository;
  let service: ReturnType<typeof createGeoCurrencyService>;

  beforeEach(() => {
    repo = createMockRepo();
    service = createGeoCurrencyService(repo);
  });

  it("blocks deactivating the active default currency", async () => {
    vi.mocked(repo.findCurrencyById).mockResolvedValueOnce(
      makeCurrency({ is_default: true, is_active: true }),
    );

    const res = await service.toggleCurrencyActive(USD_ID, false, ADMIN_ACTOR);
    expect(res.success).toBe(false);
    if (!res.success) {
      expect(res.error).toContain("Cannot deactivate the default currency");
    }
    expect(repo.updateCurrency).not.toHaveBeenCalled();
  });

  it("blocks setting an inactive currency as default and switches active default atomically", async () => {
    vi.mocked(repo.findCurrencyById).mockResolvedValueOnce(
      makeCurrency({ id: KWD_ID, code: "KWD", is_default: false, is_active: false }),
    );
    const inactiveRes = await service.setDefaultCurrency(KWD_ID, ADMIN_ACTOR);
    expect(inactiveRes.success).toBe(false);

    const activeKwd = makeCurrency({
      id: KWD_ID,
      code: "KWD",
      decimal_digits: 3,
      is_default: false,
      is_active: true,
    });
    vi.mocked(repo.findCurrencyById).mockResolvedValueOnce(activeKwd);
    vi.mocked(repo.setDefaultCurrencyAtomic).mockResolvedValueOnce({
      ...activeKwd,
      is_default: true,
    });

    const okRes = await service.setDefaultCurrency(KWD_ID, ADMIN_ACTOR);
    expect(okRes.success).toBe(true);
    expect(repo.setDefaultCurrencyAtomic).toHaveBeenCalledWith(KWD_ID, ADMIN_ACTOR.id);
    expect(repo.recordPlatformAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "platform.currency.default_changed",
        entityType: "currency",
        entityId: KWD_ID,
      }),
    );
  });

  it("rejects city creation when parent country is missing and auto-slugifies valid cities", async () => {
    vi.mocked(repo.findCountryById).mockResolvedValueOnce(null);
    const missingRes = await service.upsertCity(
      {
        country_id: AE_ID,
        name: "Al Ain",
        name_ar: "العين",
        latitude: 24.130162,
        longitude: 55.802312,
      },
      ADMIN_ACTOR,
    );
    expect(missingRes.success).toBe(false);

    vi.mocked(repo.findCountryById).mockResolvedValueOnce(makeCountry({ id: AE_ID, iso2: "AE" }));
    vi.mocked(repo.findCityByCountryAndSlug).mockResolvedValueOnce(null);
    vi.mocked(repo.createCity).mockResolvedValueOnce(
      makeCity({
        country_id: AE_ID,
        slug: "al-ain",
        name: "Al Ain",
        name_ar: "العين",
        latitude: 24.130162,
        longitude: 55.802312,
      }),
    );

    const okRes = await service.upsertCity(
      {
        country_id: AE_ID,
        name: "Al Ain",
        name_ar: "العين",
        latitude: 24.130162,
        longitude: 55.802312,
      },
      ADMIN_ACTOR,
    );
    expect(okRes.success).toBe(true);
    expect(repo.createCity).toHaveBeenCalledWith(
      expect.objectContaining({ slug: "al-ain", country_id: AE_ID }),
      ADMIN_ACTOR.id,
    );
  });

  it("ranks nearest cities by Haversine distance and respects radiusKm & limit", async () => {
    const cairo = makeCity({ id: CAIRO_ID, name: "Cairo", latitude: 30.04442, longitude: 31.235712 });
    const giza = makeCity({ id: GIZA_ID, slug: "giza", name: "Giza", latitude: 30.013056, longitude: 31.208853 });
    const alex = makeCity({ id: ALEX_ID, slug: "alexandria", name: "Alexandria", latitude: 31.200092, longitude: 29.918739 });

    vi.mocked(repo.findActiveCitiesInBoundingBox).mockResolvedValueOnce([alex, cairo, giza]);

    const res = await service.findNearestCities({
      latitude: 30.045,
      longitude: 31.235,
      radiusKm: 50,
      limit: 5,
    });

    expect(res.success).toBe(true);
    if (res.success) {
      expect(res.data.map((r) => r.city.slug)).toEqual(["cairo", "giza"]);
      expect(res.data[0].distance_km).toBeLessThan(1);
      expect(res.data[1].distance_km).toBeLessThan(10);
    }
  });
});
