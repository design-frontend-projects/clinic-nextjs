"use server";

import { revalidatePath, revalidateTag } from "next/cache";
import { geoCurrencyService } from "@/features/geo-currency/services/geo-currency.service";
import { requireAppOwner } from "@/lib/app-owner-auth";
import type {
  CityDto,
  CityUpsertInput,
  CountryDto,
  CountryUpsertInput,
  CurrencyDto,
  CurrencyUpsertInput,
  GeoActionResult,
} from "@/types/geo-currency.types";

const ADMIN_GEO_REVALIDATE_PATHS = [
  "/app-owner",
  "/app-owner/settings",
  "/app-owner/plans",
];

function invalidateReferenceCaches(tag: "public-currencies" | "public-countries" | "public-cities") {
  revalidateTag(tag, "max");
  for (const path of ADMIN_GEO_REVALIDATE_PATHS) {
    revalidatePath(path);
  }
}

export async function getAdminCurrenciesAction(): Promise<CurrencyDto[]> {
  await requireAppOwner();
  return geoCurrencyService.listAdminCurrencies();
}

export async function upsertCurrencyAction(
  input: CurrencyUpsertInput,
): Promise<GeoActionResult<CurrencyDto>> {
  const admin = await requireAppOwner();
  const result = await geoCurrencyService.upsertCurrency(input, {
    id: admin.id,
    email: admin.email,
  });

  if (result.success) {
    invalidateReferenceCaches("public-currencies");
  }
  return result;
}

export async function toggleCurrencyActiveAction(
  id: string,
  isActive: boolean,
): Promise<GeoActionResult<CurrencyDto>> {
  const admin = await requireAppOwner();
  const result = await geoCurrencyService.toggleCurrencyActive(id, isActive, {
    id: admin.id,
    email: admin.email,
  });

  if (result.success) {
    invalidateReferenceCaches("public-currencies");
  }
  return result;
}

export async function setDefaultCurrencyAction(
  id: string,
): Promise<GeoActionResult<CurrencyDto>> {
  const admin = await requireAppOwner();
  const result = await geoCurrencyService.setDefaultCurrency(id, {
    id: admin.id,
    email: admin.email,
  });

  if (result.success) {
    invalidateReferenceCaches("public-currencies");
  }
  return result;
}

export async function getAdminCountriesAction(): Promise<CountryDto[]> {
  await requireAppOwner();
  return geoCurrencyService.listAdminCountries();
}

export async function upsertCountryAction(
  input: CountryUpsertInput,
): Promise<GeoActionResult<CountryDto>> {
  const admin = await requireAppOwner();
  const result = await geoCurrencyService.upsertCountry(input, {
    id: admin.id,
    email: admin.email,
  });

  if (result.success) {
    invalidateReferenceCaches("public-countries");
  }
  return result;
}

export async function toggleCountryActiveAction(
  id: string,
  isActive: boolean,
): Promise<GeoActionResult<CountryDto>> {
  const admin = await requireAppOwner();
  const result = await geoCurrencyService.toggleCountryActive(id, isActive, {
    id: admin.id,
    email: admin.email,
  });

  if (result.success) {
    invalidateReferenceCaches("public-countries");
  }
  return result;
}

export async function getAdminCitiesAction(
  countryId?: string,
): Promise<CityDto[]> {
  await requireAppOwner();
  return geoCurrencyService.listAdminCities(countryId);
}

export async function upsertCityAction(
  input: CityUpsertInput,
): Promise<GeoActionResult<CityDto>> {
  const admin = await requireAppOwner();
  const result = await geoCurrencyService.upsertCity(input, {
    id: admin.id,
    email: admin.email,
  });

  if (result.success) {
    invalidateReferenceCaches("public-cities");
  }
  return result;
}

export async function toggleCityActiveAction(
  id: string,
  isActive: boolean,
): Promise<GeoActionResult<CityDto>> {
  const admin = await requireAppOwner();
  const result = await geoCurrencyService.toggleCityActive(id, isActive, {
    id: admin.id,
    email: admin.email,
  });

  if (result.success) {
    invalidateReferenceCaches("public-cities");
  }
  return result;
}
