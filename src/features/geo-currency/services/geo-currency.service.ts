import {
  computeBoundingBox,
  haversineDistanceKm,
  mapCityToDto,
  mapCityToPublicOption,
  mapCountryToDto,
  mapCountryToPublicOption,
  mapCurrencyToDto,
  mapCurrencyToPublicOption,
  slugifyCityName,
} from "@/features/geo-currency/domain/mappers";
import {
  geoCurrencyRepository,
  type AuditActorInput,
  type GeoCurrencyRepository,
} from "@/features/geo-currency/repositories/geo-currency.repository";
import {
  cityUpsertSchema,
  countryUpsertSchema,
  currencyUpsertSchema,
  nearestCityQuerySchema,
  type CityDto,
  type CityUpsertInput,
  type CountryDto,
  type CountryUpsertInput,
  type CurrencyDto,
  type CurrencyUpsertInput,
  type GeoActionResult,
  type NearestCityQueryInput,
  type NearestCityResult,
  type PublicCityOption,
  type PublicCountryOption,
  type PublicCurrencyOption,
} from "@/types/geo-currency.types";

export function createGeoCurrencyService(repo: GeoCurrencyRepository) {
  async function writeAudit(
    actor: AuditActorInput,
    action: string,
    entityType: "currency" | "country" | "city",
    entityId: string,
    oldValues?: Record<string, unknown> | null,
    newValues?: Record<string, unknown> | null,
  ) {
    try {
      await repo.recordPlatformAuditLog({
        actor,
        action,
        entityType,
        entityId,
        oldValues,
        newValues,
      });
    } catch {
      // Audit logging failure must not silently corrupt committed reference data,
      // though in practice platform_audit_logs inserts are non-blocking.
    }
  }

  return {
    async listPublicCurrencies(): Promise<PublicCurrencyOption[]> {
      const rows = await repo.listActiveCurrencies();
      return rows.map(mapCurrencyToPublicOption);
    },

    async listAdminCurrencies(): Promise<CurrencyDto[]> {
      const rows = await repo.listAdminCurrencies();
      return rows.map(mapCurrencyToDto);
    },

    async upsertCurrency(
      input: CurrencyUpsertInput,
      actor: AuditActorInput,
    ): Promise<GeoActionResult<CurrencyDto>> {
      const parsed = currencyUpsertSchema.safeParse(input);
      if (!parsed.success) {
        return {
          success: false,
          error: parsed.error.issues[0]?.message || "Invalid currency payload",
        };
      }

      const { id, ...payload } = parsed.data;
      const actorId = actor.id ?? null;

      if (id) {
        const existing = await repo.findCurrencyById(id);
        if (!existing) {
          return { success: false, error: "Currency not found" };
        }

        if (existing.is_default && !payload.is_active) {
          return {
            success: false,
            error:
              "Cannot deactivate the default currency. Assign another default currency first.",
          };
        }

        if (payload.is_default && !payload.is_active) {
          return {
            success: false,
            error: "Default currency must remain active",
          };
        }

        const codeConflict = await repo.findCurrencyByCode(payload.code);
        if (codeConflict && codeConflict.id !== id) {
          return {
            success: false,
            error: `Currency code ${payload.code} already exists`,
          };
        }

        const updated = await repo.updateCurrency(id, payload, actorId);
        const dto = mapCurrencyToDto(updated);
        await writeAudit(
          actor,
          "platform.currency.updated",
          "currency",
          dto.id,
          mapCurrencyToDto(existing) as unknown as Record<string, unknown>,
          dto as unknown as Record<string, unknown>,
        );
        return { success: true, data: dto };
      }

      if (payload.is_default && !payload.is_active) {
        return {
          success: false,
          error: "Default currency must remain active",
        };
      }

      const existingByCode = await repo.findCurrencyByCode(payload.code);
      if (existingByCode) {
        return {
          success: false,
          error: `Currency code ${payload.code} already exists`,
        };
      }

      const created = await repo.createCurrency(payload, actorId);
      const dto = mapCurrencyToDto(created);
      await writeAudit(
        actor,
        "platform.currency.created",
        "currency",
        dto.id,
        null,
        dto as unknown as Record<string, unknown>,
      );
      return { success: true, data: dto };
    },

    async toggleCurrencyActive(
      id: string,
      isActive: boolean,
      actor: AuditActorInput,
    ): Promise<GeoActionResult<CurrencyDto>> {
      const existing = await repo.findCurrencyById(id);
      if (!existing) {
        return { success: false, error: "Currency not found" };
      }

      if (existing.is_default && !isActive) {
        return {
          success: false,
          error:
            "Cannot deactivate the default currency. Assign another default currency first.",
        };
      }

      const updated = await repo.updateCurrency(
        id,
        { is_active: isActive },
        actor.id ?? null,
      );
      const dto = mapCurrencyToDto(updated);
      await writeAudit(
        actor,
        isActive ? "platform.currency.activated" : "platform.currency.deactivated",
        "currency",
        dto.id,
        { is_active: existing.is_active },
        { is_active: dto.is_active },
      );
      return { success: true, data: dto };
    },

    async setDefaultCurrency(
      id: string,
      actor: AuditActorInput,
    ): Promise<GeoActionResult<CurrencyDto>> {
      const existing = await repo.findCurrencyById(id);
      if (!existing) {
        return { success: false, error: "Currency not found" };
      }

      if (!existing.is_active) {
        return {
          success: false,
          error: "Activate this currency before setting it as default",
        };
      }

      const updated = await repo.setDefaultCurrencyAtomic(id, actor.id ?? null);
      const dto = mapCurrencyToDto(updated);
      await writeAudit(
        actor,
        "platform.currency.default_changed",
        "currency",
        dto.id,
        { is_default: existing.is_default },
        { is_default: dto.is_default, code: dto.code },
      );
      return { success: true, data: dto };
    },

    async listPublicCountries(): Promise<PublicCountryOption[]> {
      const rows = await repo.listActiveCountries();
      return rows.map(mapCountryToPublicOption);
    },

    async listAdminCountries(): Promise<CountryDto[]> {
      const rows = await repo.listAdminCountries();
      return rows.map(mapCountryToDto);
    },

    async upsertCountry(
      input: CountryUpsertInput,
      actor: AuditActorInput,
    ): Promise<GeoActionResult<CountryDto>> {
      const parsed = countryUpsertSchema.safeParse(input);
      if (!parsed.success) {
        return {
          success: false,
          error: parsed.error.issues[0]?.message || "Invalid country payload",
        };
      }

      const { id, ...payload } = parsed.data;
      const actorId = actor.id ?? null;

      if (payload.default_currency_id) {
        const currency = await repo.findCurrencyById(payload.default_currency_id);
        if (!currency) {
          return {
            success: false,
            error: "Selected default currency does not exist",
          };
        }
      }

      if (id) {
        const existing = await repo.findCountryById(id);
        if (!existing) {
          return { success: false, error: "Country not found" };
        }

        const iso2Conflict = await repo.findCountryByIso2(payload.iso2);
        if (iso2Conflict && iso2Conflict.id !== id) {
          return {
            success: false,
            error: `Country ISO2 code ${payload.iso2} already exists`,
          };
        }

        const updated = await repo.updateCountry(id, payload, actorId);
        const dto = mapCountryToDto(updated);
        await writeAudit(
          actor,
          "platform.country.updated",
          "country",
          dto.id,
          mapCountryToDto(existing) as unknown as Record<string, unknown>,
          dto as unknown as Record<string, unknown>,
        );
        return { success: true, data: dto };
      }

      const existingByIso2 = await repo.findCountryByIso2(payload.iso2);
      if (existingByIso2) {
        return {
          success: false,
          error: `Country ISO2 code ${payload.iso2} already exists`,
        };
      }

      const created = await repo.createCountry(payload, actorId);
      const dto = mapCountryToDto(created);
      await writeAudit(
        actor,
        "platform.country.created",
        "country",
        dto.id,
        null,
        dto as unknown as Record<string, unknown>,
      );
      return { success: true, data: dto };
    },

    async toggleCountryActive(
      id: string,
      isActive: boolean,
      actor: AuditActorInput,
    ): Promise<GeoActionResult<CountryDto>> {
      const existing = await repo.findCountryById(id);
      if (!existing) {
        return { success: false, error: "Country not found" };
      }

      const updated = await repo.updateCountry(
        id,
        { is_active: isActive },
        actor.id ?? null,
      );
      const dto = mapCountryToDto(updated);
      await writeAudit(
        actor,
        isActive ? "platform.country.activated" : "platform.country.deactivated",
        "country",
        dto.id,
        { is_active: existing.is_active },
        { is_active: dto.is_active },
      );
      return { success: true, data: dto };
    },

    async listPublicCitiesByCountry(
      countryId: string,
    ): Promise<PublicCityOption[]> {
      const rows = await repo.listActiveCitiesByCountry(countryId);
      return rows.map(mapCityToPublicOption);
    },

    async listAdminCities(countryId?: string): Promise<CityDto[]> {
      const rows = await repo.listAdminCities(countryId);
      return rows.map(mapCityToDto);
    },

    async upsertCity(
      input: CityUpsertInput,
      actor: AuditActorInput,
    ): Promise<GeoActionResult<CityDto>> {
      const parsed = cityUpsertSchema.safeParse(input);
      if (!parsed.success) {
        return {
          success: false,
          error: parsed.error.issues[0]?.message || "Invalid city payload",
        };
      }

      const { id, slug: providedSlug, ...rest } = parsed.data;
      const resolvedSlug = providedSlug || slugifyCityName(rest.name);
      const actorId = actor.id ?? null;

      const parentCountry = await repo.findCountryById(rest.country_id);
      if (!parentCountry) {
        return { success: false, error: "Parent country not found" };
      }

      if (id) {
        const existing = await repo.findCityById(id);
        if (!existing) {
          return { success: false, error: "City not found" };
        }

        const slugConflict = await repo.findCityByCountryAndSlug(
          rest.country_id,
          resolvedSlug,
        );
        if (slugConflict && slugConflict.id !== id) {
          return {
            success: false,
            error: `City slug '${resolvedSlug}' already exists for this country`,
          };
        }

        const updated = await repo.updateCity(
          id,
          { ...rest, slug: resolvedSlug },
          actorId,
        );
        const dto = mapCityToDto(updated);
        await writeAudit(
          actor,
          "platform.city.updated",
          "city",
          dto.id,
          mapCityToDto(existing) as unknown as Record<string, unknown>,
          dto as unknown as Record<string, unknown>,
        );
        return { success: true, data: dto };
      }

      const existingSlug = await repo.findCityByCountryAndSlug(
        rest.country_id,
        resolvedSlug,
      );
      if (existingSlug) {
        return {
          success: false,
          error: `City slug '${resolvedSlug}' already exists for this country`,
        };
      }

      const created = await repo.createCity(
        { ...rest, slug: resolvedSlug },
        actorId,
      );
      const dto = mapCityToDto(created);
      await writeAudit(
        actor,
        "platform.city.created",
        "city",
        dto.id,
        null,
        dto as unknown as Record<string, unknown>,
      );
      return { success: true, data: dto };
    },

    async toggleCityActive(
      id: string,
      isActive: boolean,
      actor: AuditActorInput,
    ): Promise<GeoActionResult<CityDto>> {
      const existing = await repo.findCityById(id);
      if (!existing) {
        return { success: false, error: "City not found" };
      }

      const updated = await repo.updateCity(
        id,
        { is_active: isActive },
        actor.id ?? null,
      );
      const dto = mapCityToDto(updated);
      await writeAudit(
        actor,
        isActive ? "platform.city.activated" : "platform.city.deactivated",
        "city",
        dto.id,
        { is_active: existing.is_active },
        { is_active: dto.is_active },
      );
      return { success: true, data: dto };
    },

    async findNearestCities(
      input: NearestCityQueryInput,
    ): Promise<GeoActionResult<NearestCityResult[]>> {
      const parsed = nearestCityQuerySchema.safeParse(input);
      if (!parsed.success) {
        return {
          success: false,
          error:
            parsed.error.issues[0]?.message || "Invalid nearest-city query",
        };
      }

      const { latitude, longitude, countryId, radiusKm, limit } = parsed.data;
      const box = computeBoundingBox(latitude, longitude, radiusKm);
      const candidates = await repo.findActiveCitiesInBoundingBox(
        box,
        countryId,
      );

      const results = candidates
        .map((row) => {
          const city = mapCityToPublicOption(row);
          const distance = haversineDistanceKm(
            latitude,
            longitude,
            city.latitude,
            city.longitude,
          );
          return {
            city,
            distance_km: Math.round(distance * 100) / 100,
          };
        })
        .filter((item) => item.distance_km <= radiusKm)
        .sort((a, b) => a.distance_km - b.distance_km)
        .slice(0, limit);

      return { success: true, data: results };
    },
  };
}

export const geoCurrencyService = createGeoCurrencyService(
  geoCurrencyRepository,
);
