"use client";

import type { ReactNode } from "react";
import { RotateCcw, Search, X } from "lucide-react";
import { useTranslations } from "next-intl";

import {
  AppointmentDateFilter,
  type ApptDateFilter,
} from "@/components/appointments/appointment-date-filter";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { BookingDoctorOption } from "@/types/booking.types";

export const APPOINTMENT_STATUS_OPTIONS = [
  "all",
  "scheduled",
  "checked_in",
  "completed",
  "cancelled",
  "no_show",
] as const;

interface AppointmentFiltersBarProps {
  searchValue: string;
  onSearchChange: (value: string) => void;
  searchPlaceholder: string;
  clearSearchLabel?: string;
  statusValue: string;
  onStatusChange: (value: string) => void;
  statusPlaceholder: string;
  allStatusesLabel?: string;
  showDoctorFilter?: boolean;
  doctorValue?: string;
  onDoctorChange?: (value: string) => void;
  doctors?: BookingDoctorOption[];
  doctorPlaceholder?: string;
  allDoctorsLabel?: string;
  dateFilter: ApptDateFilter;
  onDateFilterChange: (next: ApptDateFilter) => void;
  showDateFilter?: boolean;
  hasActiveFilters: boolean;
  onReset: () => void;
  resetLabel: string;
  resultsCountLabel?: string;
  rightSlot?: ReactNode;
}

export function AppointmentFiltersBar({
  searchValue,
  onSearchChange,
  searchPlaceholder,
  clearSearchLabel,
  statusValue,
  onStatusChange,
  statusPlaceholder,
  allStatusesLabel,
  showDoctorFilter = false,
  doctorValue = "all",
  onDoctorChange,
  doctors = [],
  doctorPlaceholder,
  allDoctorsLabel,
  dateFilter,
  onDateFilterChange,
  showDateFilter = true,
  hasActiveFilters,
  onReset,
  resetLabel,
  resultsCountLabel,
  rightSlot,
}: AppointmentFiltersBarProps) {
  const tStatus = useTranslations("enums.status");

  return (
    <Card className="py-0">
      <CardContent className="space-y-4 p-4">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex flex-1 flex-wrap items-center gap-3">
            {/* Search */}
            <div className="relative min-w-[220px] flex-1 sm:max-w-xs">
              <Search className="pointer-events-none absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={searchValue}
                onChange={(e) => onSearchChange(e.target.value)}
                placeholder={searchPlaceholder}
                className="ps-9 pe-8"
              />
              {searchValue && (
                <button
                  type="button"
                  aria-label={clearSearchLabel ?? resetLabel}
                  onClick={() => onSearchChange("")}
                  className="absolute end-2.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>

            {/* Status filter */}
            <Select value={statusValue} onValueChange={onStatusChange}>
              <SelectTrigger className="w-full sm:w-44">
                <SelectValue placeholder={statusPlaceholder} />
              </SelectTrigger>
              <SelectContent>
                {APPOINTMENT_STATUS_OPTIONS.map((st) => (
                  <SelectItem key={st} value={st}>
                    {st === "all"
                      ? (allStatusesLabel ?? statusPlaceholder)
                      : tStatus(st)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>

            {/* Doctor filter */}
            {showDoctorFilter && doctors.length > 0 && onDoctorChange && (
              <Select value={doctorValue} onValueChange={onDoctorChange}>
                <SelectTrigger className="w-full sm:w-48">
                  <SelectValue
                    placeholder={doctorPlaceholder ?? allDoctorsLabel}
                  />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">
                    {allDoctorsLabel ?? doctorPlaceholder}
                  </SelectItem>
                  {doctors.map((doctor) => (
                    <SelectItem key={doctor.id} value={doctor.id}>
                      {doctor.fullName}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2 self-end lg:self-auto">
            {hasActiveFilters && (
              <Button type="button" variant="ghost" size="sm" onClick={onReset}>
                <RotateCcw className="me-1.5 h-3.5 w-3.5" />
                {resetLabel}
              </Button>
            )}
            {rightSlot}
          </div>
        </div>

        {showDateFilter && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-hairline pt-3">
            <AppointmentDateFilter
              value={dateFilter}
              onChange={onDateFilterChange}
            />
            {resultsCountLabel && (
              <span className="text-xs tabular-nums text-muted-foreground">
                {resultsCountLabel}
              </span>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
