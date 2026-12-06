import { beforeEach, describe, expect, it, vi } from "vitest";

const ADMIN_ID = "11111111-1111-4111-8111-111111111111";
const CURRENCY_ID = "22222222-2222-4222-8222-222222222222";
const COUNTRY_ID = "33333333-3333-4333-8333-333333333333";
const CITY_ID = "44444444-4444-4444-8444-444444444444";

const {
  mockRequireAppOwner,
  mockRevalidatePath,
  mockRevalidateTag,
  serviceMock,
} = vi.hoisted(() => ({
  mockRequireAppOwner: vi.fn(),
  mockRevalidatePath: vi.fn(),
  mockRevalidateTag: vi.fn(),
  serviceMock: {
    listAdminCurrencies: vi.fn(),
    upsertCurrency: vi.fn(),
    toggleCurrencyActive: vi.fn(),
    setDefaultCurrency: vi.fn(),
    listAdminCountries: vi.fn(),
    upsertCountry: vi.fn(),
    toggleCountryActive: vi.fn(),
    listAdminCities: vi.fn(),
    upsertCity: vi.fn(),
    toggleCityActive: vi.fn(),
  },
}));

vi.mock("@/lib/app-owner-auth", () => ({
  requireAppOwner: mockRequireAppOwner,
}));

vi.mock("next/cache", () => ({
  revalidatePath: mockRevalidatePath,
  revalidateTag: mockRevalidateTag,
}));

vi.mock("@/features/geo-currency/services/geo-currency.service", () => ({
  geoCurrencyService: serviceMock,
}));

import {
  getAdminCitiesAction,
  getAdminCountriesAction,
  getAdminCurrenciesAction,
  setDefaultCurrencyAction,
  toggleCurrencyActiveAction,
  upsertCityAction,
  upsertCountryAction,
  upsertCurrencyAction,
} from "../app-owner/geo-currency";

describe("app-owner geo-currency actions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockRequireAppOwner.mockResolvedValue({
      id: ADMIN_ID,
      role: "app_owner",
      email: "owner@clinicpro.test",
    });
  });

  it("guards admin list actions with requireAppOwner()", async () => {
    serviceMock.listAdminCurrencies.mockResolvedValueOnce([]);
    serviceMock.listAdminCountries.mockResolvedValueOnce([]);
    serviceMock.listAdminCities.mockResolvedValueOnce([]);

    await getAdminCurrenciesAction();
    await getAdminCountriesAction();
    await getAdminCitiesAction(COUNTRY_ID);

    expect(mockRequireAppOwner).toHaveBeenCalledTimes(3);
    expect(serviceMock.listAdminCities).toHaveBeenCalledWith(COUNTRY_ID);
  });

  it("invalidates public-currencies cache tag with 'max' profile on currency mutations", async () => {
    serviceMock.upsertCurrency.mockResolvedValueOnce({
      success: true,
      data: { id: CURRENCY_ID, code: "SAR" },
    });

    const res = await upsertCurrencyAction({
      code: "SAR",
      name: "Saudi Riyal",
      name_ar: "الريال السعودي",
      symbol: "SAR",
    });

    expect(res.success).toBe(true);
    expect(mockRevalidateTag).toHaveBeenCalledWith("public-currencies", "max");
    expect(mockRevalidatePath).toHaveBeenCalledWith("/app-owner/plans");
  });

  it("does not revalidate caches when a mutation fails validation", async () => {
    serviceMock.toggleCurrencyActive.mockResolvedValueOnce({
      success: false,
      error: "Cannot deactivate the default currency.",
    });

    const res = await toggleCurrencyActiveAction(CURRENCY_ID, false);
    expect(res).toEqual({
      success: false,
      error: "Cannot deactivate the default currency.",
    });
    expect(mockRevalidateTag).not.toHaveBeenCalled();
  });

  it("invalidates country and city cache tags on country/city mutations and default switch", async () => {
    serviceMock.setDefaultCurrency.mockResolvedValueOnce({
      success: true,
      data: { id: CURRENCY_ID, code: "USD", is_default: true },
    });
    serviceMock.upsertCountry.mockResolvedValueOnce({
      success: true,
      data: { id: COUNTRY_ID, iso2: "EG" },
    });
    serviceMock.upsertCity.mockResolvedValueOnce({
      success: true,
      data: { id: CITY_ID, slug: "cairo" },
    });

    await setDefaultCurrencyAction(CURRENCY_ID);
    await upsertCountryAction({
      iso2: "EG",
      iso3: "EGY",
      name: "Egypt",
      name_ar: "مصر",
      phone_code: "+20",
    });
    await upsertCityAction({
      country_id: COUNTRY_ID,
      name: "Cairo",
      name_ar: "القاهرة",
      latitude: 30.04442,
      longitude: 31.235712,
    });

    expect(mockRevalidateTag).toHaveBeenCalledWith("public-currencies", "max");
    expect(mockRevalidateTag).toHaveBeenCalledWith("public-countries", "max");
    expect(mockRevalidateTag).toHaveBeenCalledWith("public-cities", "max");
  });
});
