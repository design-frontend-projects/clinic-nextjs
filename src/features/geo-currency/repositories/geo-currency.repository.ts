import { prismaCore } from "@/lib/db/core-prisma";
import type {
  BoundingBox,
  RawCityRecord,
  RawCountryRecord,
  RawCurrencyRecord,
} from "@/features/geo-currency/domain/mappers";
import type {
  CityUpsertData,
  CountryUpsertData,
  CurrencyUpsertData,
} from "@/types/geo-currency.types";
import type { Prisma as CorePrisma } from "@/generated/prisma-core";

const CURRENCY_SELECT = {
  id: true,
  code: true,
  numeric_code: true,
  name: true,
  name_ar: true,
  symbol: true,
  symbol_ar: true,
  symbol_position: true,
  decimal_digits: true,
  thousands_separator: true,
  decimal_separator: true,
  is_default: true,
  is_active: true,
  display_order: true,
  created_at: true,
  updated_at: true,
} as const;

const COUNTRY_SELECT = {
  id: true,
  iso2: true,
  iso3: true,
  numeric_code: true,
  name: true,
  name_ar: true,
  native_name: true,
  phone_code: true,
  flag_emoji: true,
  region: true,
  subregion: true,
  default_currency_id: true,
  default_currency: {
    select: {
      id: true,
      code: true,
      symbol: true,
      symbol_ar: true,
      decimal_digits: true,
    },
  },
  default_timezone: true,
  latitude: true,
  longitude: true,
  is_active: true,
  display_order: true,
  _count: {
    select: {
      cities: true,
    },
  },
  created_at: true,
  updated_at: true,
} as const;

const CITY_SELECT = {
  id: true,
  country_id: true,
  country: {
    select: {
      id: true,
      iso2: true,
      name: true,
      name_ar: true,
    },
  },
  slug: true,
  name: true,
  name_ar: true,
  state_region: true,
  state_region_ar: true,
  latitude: true,
  longitude: true,
  timezone: true,
  postal_code_prefix: true,
  is_capital: true,
  is_active: true,
  display_order: true,
  created_at: true,
  updated_at: true,
} as const;

export interface AuditActorInput {
  id?: string | null;
  email?: string | null;
}

export interface PlatformAuditLogInput {
  actor: AuditActorInput;
  action: string;
  entityType: "currency" | "country" | "city";
  entityId: string;
  oldValues?: Record<string, unknown> | null;
  newValues?: Record<string, unknown> | null;
}

export interface GeoCurrencyRepository {
  listActiveCurrencies(): Promise<RawCurrencyRecord[]>;
  listAdminCurrencies(): Promise<RawCurrencyRecord[]>;
  findCurrencyById(id: string): Promise<RawCurrencyRecord | null>;
  findCurrencyByCode(code: string): Promise<RawCurrencyRecord | null>;
  createCurrency(
    data: Omit<CurrencyUpsertData, "id">,
    actorId: string | null,
  ): Promise<RawCurrencyRecord>;
  updateCurrency(
    id: string,
    data: Partial<Omit<CurrencyUpsertData, "id">>,
    actorId: string | null,
  ): Promise<RawCurrencyRecord>;
  setDefaultCurrencyAtomic(
    id: string,
    actorId: string | null,
  ): Promise<RawCurrencyRecord>;

  listActiveCountries(): Promise<RawCountryRecord[]>;
  listAdminCountries(): Promise<RawCountryRecord[]>;
  findCountryById(id: string): Promise<RawCountryRecord | null>;
  findCountryByIso2(iso2: string): Promise<RawCountryRecord | null>;
  createCountry(
    data: Omit<CountryUpsertData, "id">,
    actorId: string | null,
  ): Promise<RawCountryRecord>;
  updateCountry(
    id: string,
    data: Partial<Omit<CountryUpsertData, "id">>,
    actorId: string | null,
  ): Promise<RawCountryRecord>;

  listActiveCitiesByCountry(countryId: string): Promise<RawCityRecord[]>;
  listAdminCities(countryId?: string): Promise<RawCityRecord[]>;
  findCityById(id: string): Promise<RawCityRecord | null>;
  findCityByCountryAndSlug(
    countryId: string,
    slug: string,
  ): Promise<RawCityRecord | null>;
  createCity(
    data: Omit<CityUpsertData, "id"> & { slug: string },
    actorId: string | null,
  ): Promise<RawCityRecord>;
  updateCity(
    id: string,
    data: Partial<Omit<CityUpsertData, "id">> & { slug?: string },
    actorId: string | null,
  ): Promise<RawCityRecord>;
  findActiveCitiesInBoundingBox(
    box: BoundingBox,
    countryId?: string,
  ): Promise<RawCityRecord[]>;

  recordPlatformAuditLog(input: PlatformAuditLogInput): Promise<void>;
}

export const geoCurrencyRepository: GeoCurrencyRepository = {
  async listActiveCurrencies() {
    return prismaCore.currencies.findMany({
      where: { is_active: true, deleted_at: null },
      select: CURRENCY_SELECT,
      orderBy: [{ display_order: "asc" }, { code: "asc" }],
    });
  },

  async listAdminCurrencies() {
    return prismaCore.currencies.findMany({
      where: { deleted_at: null },
      select: CURRENCY_SELECT,
      orderBy: [{ display_order: "asc" }, { code: "asc" }],
    });
  },

  async findCurrencyById(id: string) {
    return prismaCore.currencies.findFirst({
      where: { id, deleted_at: null },
      select: CURRENCY_SELECT,
    });
  },

  async findCurrencyByCode(code: string) {
    return prismaCore.currencies.findFirst({
      where: { code: code.toUpperCase(), deleted_at: null },
      select: CURRENCY_SELECT,
    });
  },

  async createCurrency(data, actorId) {
    if (data.is_default) {
      return prismaCore.$transaction(async (tx) => {
        await tx.currencies.updateMany({
          where: { is_default: true, deleted_at: null },
          data: { is_default: false, updated_by: actorId },
        });
        return tx.currencies.create({
          data: {
            ...data,
            created_by: actorId,
            updated_by: actorId,
          },
          select: CURRENCY_SELECT,
        });
      });
    }

    return prismaCore.currencies.create({
      data: {
        ...data,
        created_by: actorId,
        updated_by: actorId,
      },
      select: CURRENCY_SELECT,
    });
  },

  async updateCurrency(id, data, actorId) {
    if (data.is_default) {
      return prismaCore.$transaction(async (tx) => {
        await tx.currencies.updateMany({
          where: { id: { not: id }, is_default: true, deleted_at: null },
          data: { is_default: false, updated_by: actorId },
        });
        return tx.currencies.update({
          where: { id },
          data: {
            ...data,
            updated_by: actorId,
          },
          select: CURRENCY_SELECT,
        });
      });
    }

    return prismaCore.currencies.update({
      where: { id },
      data: {
        ...data,
        updated_by: actorId,
      },
      select: CURRENCY_SELECT,
    });
  },

  async setDefaultCurrencyAtomic(id, actorId) {
    return prismaCore.$transaction(async (tx) => {
      await tx.currencies.updateMany({
        where: { id: { not: id }, is_default: true, deleted_at: null },
        data: { is_default: false, updated_by: actorId },
      });
      return tx.currencies.update({
        where: { id },
        data: {
          is_default: true,
          is_active: true,
          updated_by: actorId,
        },
        select: CURRENCY_SELECT,
      });
    });
  },

  async listActiveCountries() {
    return prismaCore.countries.findMany({
      where: { is_active: true, deleted_at: null },
      select: COUNTRY_SELECT,
      orderBy: [{ display_order: "asc" }, { name: "asc" }],
    });
  },

  async listAdminCountries() {
    return prismaCore.countries.findMany({
      where: { deleted_at: null },
      select: COUNTRY_SELECT,
      orderBy: [{ display_order: "asc" }, { name: "asc" }],
    });
  },

  async findCountryById(id: string) {
    return prismaCore.countries.findFirst({
      where: { id, deleted_at: null },
      select: COUNTRY_SELECT,
    });
  },

  async findCountryByIso2(iso2: string) {
    return prismaCore.countries.findFirst({
      where: { iso2: iso2.toUpperCase(), deleted_at: null },
      select: COUNTRY_SELECT,
    });
  },

  async createCountry(data, actorId) {
    return prismaCore.countries.create({
      data: {
        ...data,
        created_by: actorId,
        updated_by: actorId,
      },
      select: COUNTRY_SELECT,
    });
  },

  async updateCountry(id, data, actorId) {
    return prismaCore.countries.update({
      where: { id },
      data: {
        ...data,
        updated_by: actorId,
      },
      select: COUNTRY_SELECT,
    });
  },

  async listActiveCitiesByCountry(countryId: string) {
    return prismaCore.cities.findMany({
      where: {
        country_id: countryId,
        is_active: true,
        deleted_at: null,
        country: { is_active: true, deleted_at: null },
      },
      select: CITY_SELECT,
      orderBy: [
        { is_capital: "desc" },
        { display_order: "asc" },
        { name: "asc" },
      ],
    });
  },

  async listAdminCities(countryId?: string) {
    return prismaCore.cities.findMany({
      where: {
        deleted_at: null,
        ...(countryId ? { country_id: countryId } : {}),
      },
      select: CITY_SELECT,
      orderBy: [
        { country: { display_order: "asc" } },
        { is_capital: "desc" },
        { display_order: "asc" },
        { name: "asc" },
      ],
    });
  },

  async findCityById(id: string) {
    return prismaCore.cities.findFirst({
      where: { id, deleted_at: null },
      select: CITY_SELECT,
    });
  },

  async findCityByCountryAndSlug(countryId: string, slug: string) {
    return prismaCore.cities.findFirst({
      where: { country_id: countryId, slug, deleted_at: null },
      select: CITY_SELECT,
    });
  },

  async createCity(data, actorId) {
    return prismaCore.cities.create({
      data: {
        ...data,
        created_by: actorId,
        updated_by: actorId,
      },
      select: CITY_SELECT,
    });
  },

  async updateCity(id, data, actorId) {
    return prismaCore.cities.update({
      where: { id },
      data: {
        ...data,
        updated_by: actorId,
      },
      select: CITY_SELECT,
    });
  },

  async findActiveCitiesInBoundingBox(box, countryId) {
    const longitudeFilter = box.crossesAntimeridian
      ? {
          OR: [
            { longitude: { gte: box.minLng, lte: 180 } },
            { longitude: { gte: -180, lte: box.maxLng } },
          ],
        }
      : {
          longitude: { gte: box.minLng, lte: box.maxLng },
        };

    return prismaCore.cities.findMany({
      where: {
        is_active: true,
        deleted_at: null,
        ...(countryId ? { country_id: countryId } : {}),
        country: { is_active: true, deleted_at: null },
        latitude: { gte: box.minLat, lte: box.maxLat },
        ...longitudeFilter,
      },
      select: CITY_SELECT,
    });
  },

  async recordPlatformAuditLog(input) {
    const orFilters: CorePrisma.usersWhereInput[] = [];
    if (input.actor.id) {
      orFilters.push({ id: input.actor.id });
    }
    if (input.actor.email) {
      orFilters.push({ email: input.actor.email });
    }

    const coreActor =
      orFilters.length > 0
        ? await prismaCore.users.findFirst({
            where: { OR: orFilters },
            select: { id: true },
          })
        : null;

    await prismaCore.platform_audit_logs.create({
      data: {
        actor_user_id: coreActor?.id ?? null,
        actor_email: input.actor.email ?? null,
        action: input.action,
        entity_type: input.entityType,
        entity_id: input.entityId,
        old_values: (input.oldValues ?? undefined) as
          | CorePrisma.InputJsonValue
          | undefined,
        new_values: (input.newValues ?? undefined) as
          | CorePrisma.InputJsonValue
          | undefined,
      },
    });
  },
};
