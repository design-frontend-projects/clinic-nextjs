"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";

import { usePathname, useRouter } from "@/i18n/routing";
import type { ApptDateFilter } from "@/components/appointments/appointment-date-filter";
import {
  DATE_ONLY_RE,
  parseCalendarDate,
} from "@/lib/appointments/date-filter";

const VALID_STATUSES = new Set([
  "all",
  "scheduled",
  "checked_in",
  "completed",
  "cancelled",
  "no_show",
]);

const VALID_RANGES = new Set<ApptDateFilter["mode"]>([
  "today",
  "upcoming",
  "all",
]);

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const FILTER_PARAM_KEYS = [
  "q",
  "status",
  "doctor",
  "range",
  "date",
  "from",
  "to",
] as const;

function parseValidDateParam(raw: string | null): string | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (!DATE_ONLY_RE.test(trimmed)) return undefined;
  return parseCalendarDate(trimmed) ? trimmed : undefined;
}

export interface UseAppointmentFilterParamsOptions {
  defaultDateMode: ApptDateFilter["mode"];
  allowDoctorFilter?: boolean;
}

export function useAppointmentFilterParams({
  defaultDateMode,
  allowDoctorFilter = true,
}: UseAppointmentFilterParamsOptions) {
  const searchParams = useSearchParams();
  const pathname = usePathname();
  const router = useRouter();

  const urlQuery = (searchParams.get("q") ?? "").trim();
  const [searchInput, setSearchInput] = useState(urlQuery);
  const [debouncedSearch, setDebouncedSearch] = useState(urlQuery);
  const lastWrittenQueryRef = useRef<string | null>(null);

  const searchParamsString = searchParams.toString();

  const updateParams = useCallback(
    (mutator: (params: URLSearchParams) => void) => {
      const next = new URLSearchParams(searchParamsString);
      mutator(next);
      const nextQs = next.toString();
      if (nextQs === searchParamsString) return;
      router.replace(nextQs ? `${pathname}?${nextQs}` : pathname, {
        scroll: false,
      });
    },
    [pathname, router, searchParamsString],
  );

  // Sync external URL `q` changes (e.g. Back/Forward navigation) without
  // clobbering active typing when our own debounced write echoes back.
  useEffect(() => {
    if (lastWrittenQueryRef.current === urlQuery) {
      lastWrittenQueryRef.current = null;
      return;
    }
    setSearchInput(urlQuery);
    setDebouncedSearch(urlQuery);
  }, [urlQuery]);

  // Debounce search input -> debouncedSearch & URL `q` param
  useEffect(() => {
    const trimmed = searchInput.trim();
    const timer = setTimeout(() => {
      setDebouncedSearch(trimmed);
      if (trimmed !== urlQuery) {
        lastWrittenQueryRef.current = trimmed;
        updateParams((params) => {
          if (trimmed) {
            params.set("q", trimmed);
          } else {
            params.delete("q");
          }
        });
      }
    }, 250);
    return () => clearTimeout(timer);
  }, [searchInput, updateParams, urlQuery]);

  const statusFilter = useMemo(() => {
    const raw = searchParams.get("status") ?? "all";
    return VALID_STATUSES.has(raw) ? raw : "all";
  }, [searchParams]);

  const doctorFilter = useMemo(() => {
    if (!allowDoctorFilter) return "all";
    const raw = searchParams.get("doctor") ?? "all";
    if (raw === "all") return "all";
    return UUID_RE.test(raw) ? raw : "all";
  }, [allowDoctorFilter, searchParams]);

  const dateFilter: ApptDateFilter = useMemo(() => {
    const rawRange = searchParams.get("range") as ApptDateFilter["mode"] | null;
    const mode =
      rawRange && VALID_RANGES.has(rawRange) ? rawRange : defaultDateMode;
    const date = parseValidDateParam(searchParams.get("date"));
    if (date) {
      return { mode, date };
    }
    const from = parseValidDateParam(searchParams.get("from"));
    const to = parseValidDateParam(searchParams.get("to"));
    if (from || to) {
      return { mode, from, to };
    }
    return { mode };
  }, [defaultDateMode, searchParams]);

  const setStatusFilter = useCallback(
    (nextStatus: string) => {
      const normalized = VALID_STATUSES.has(nextStatus) ? nextStatus : "all";
      updateParams((params) => {
        if (normalized === "all") {
          params.delete("status");
        } else {
          params.set("status", normalized);
        }
      });
    },
    [updateParams],
  );

  const setDoctorFilter = useCallback(
    (nextDoctor: string) => {
      if (!allowDoctorFilter) return;
      const normalized =
        nextDoctor === "all" || UUID_RE.test(nextDoctor) ? nextDoctor : "all";
      updateParams((params) => {
        if (normalized === "all") {
          params.delete("doctor");
        } else {
          params.set("doctor", normalized);
        }
      });
    },
    [allowDoctorFilter, updateParams],
  );

  const setDateFilter = useCallback(
    (next: ApptDateFilter) => {
      updateParams((params) => {
        params.delete("date");
        params.delete("from");
        params.delete("to");
        params.delete("range");

        if (next.date) {
          params.set("date", next.date);
          return;
        }
        if (next.from || next.to) {
          if (next.from) params.set("from", next.from);
          if (next.to) params.set("to", next.to);
          return;
        }
        if (next.mode !== defaultDateMode) {
          params.set("range", next.mode);
        }
      });
    },
    [defaultDateMode, updateParams],
  );

  const hasActiveFilters = Boolean(
    debouncedSearch ||
      searchInput.trim() ||
      statusFilter !== "all" ||
      (allowDoctorFilter && doctorFilter !== "all") ||
      dateFilter.date ||
      dateFilter.from ||
      dateFilter.to ||
      dateFilter.mode !== defaultDateMode,
  );

  const resetFilters = useCallback(() => {
    lastWrittenQueryRef.current = "";
    setSearchInput("");
    setDebouncedSearch("");
    updateParams((params) => {
      for (const key of FILTER_PARAM_KEYS) {
        params.delete(key);
      }
    });
  }, [updateParams]);

  return {
    searchInput,
    setSearchInput,
    debouncedSearch,
    statusFilter,
    setStatusFilter,
    doctorFilter,
    setDoctorFilter,
    dateFilter,
    setDateFilter,
    hasActiveFilters,
    resetFilters,
  };
}
