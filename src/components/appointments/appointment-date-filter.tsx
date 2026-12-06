"use client";

import { format } from "date-fns";
import { ar as arLocale } from "date-fns/locale";
import { CalendarDays, CalendarRange, X } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";

import {
  formatDateOnly,
  parseCalendarDate,
} from "@/lib/appointments/date-filter";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Calendar } from "@/components/ui/calendar";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";

/**
 * Date scope for appointment views.
 * - `today`    -> the current local day
 * - `upcoming` -> today + future
 * - `all`      -> no date bound
 * - `date`     -> a specific picked calendar day (`YYYY-MM-DD`)
 * - `from`/`to`-> an inclusive custom calendar range (`YYYY-MM-DD`)
 */
export interface ApptDateFilter {
  mode: "today" | "upcoming" | "all";
  /** Present only when a specific calendar day is picked; overrides `mode` and `from`/`to`. */
  date?: string;
  /** Inclusive range start (`YYYY-MM-DD`); overrides `mode` when `date` is absent. */
  from?: string;
  /** Inclusive range end (`YYYY-MM-DD`); overrides `mode` when `date` is absent. */
  to?: string;
}

export const DEFAULT_APPT_FILTER: ApptDateFilter = { mode: "today" };

interface AppointmentDateFilterProps {
  value: ApptDateFilter;
  onChange: (value: ApptDateFilter) => void;
  className?: string;
}

/**
 * Shared Today / Upcoming / All quick-buttons + single-day calendar picker +
 * custom date-range picker used across appointment screens.
 */
export function AppointmentDateFilter({
  value,
  onChange,
  className,
}: AppointmentDateFilterProps) {
  const t = useTranslations("pages.staff");
  const locale = useLocale();
  const dateLocale = locale === "ar" ? arLocale : undefined;

  const quickButtons: Array<{ mode: ApptDateFilter["mode"]; label: string }> = [
    { mode: "today", label: t("today") },
    { mode: "upcoming", label: t("upcoming") },
    { mode: "all", label: t("allDates") },
  ];

  const selectedDate = parseCalendarDate(value.date) ?? undefined;
  const fromDate = parseCalendarDate(value.from) ?? undefined;
  const toDate = parseCalendarDate(value.to) ?? undefined;
  const hasRange = Boolean(fromDate || toDate);

  const rangeLabel = (() => {
    if (fromDate && toDate) {
      return `${format(fromDate, "MMM d", { locale: dateLocale })} – ${format(
        toDate,
        "MMM d, yyyy",
        { locale: dateLocale },
      )}`;
    }
    if (fromDate) {
      return t("fromDateLabel", {
        date: format(fromDate, "MMM d, yyyy", { locale: dateLocale }),
      });
    }
    if (toDate) {
      return t("toDateLabel", {
        date: format(toDate, "MMM d, yyyy", { locale: dateLocale }),
      });
    }
    return t("dateRange");
  })();

  return (
    <div className={cn("flex flex-wrap items-center gap-2", className)}>
      {quickButtons.map((btn) => {
        const active = !value.date && !hasRange && value.mode === btn.mode;
        return (
          <Button
            key={btn.mode}
            type="button"
            size="sm"
            variant={active ? "default" : "outline"}
            onClick={() => onChange({ mode: btn.mode })}
          >
            {btn.label}
          </Button>
        );
      })}

      {/* Single Day Picker */}
      <Popover>
        <PopoverTrigger asChild>
          <Button
            type="button"
            size="sm"
            variant={value.date ? "default" : "outline"}
          >
            <CalendarDays className="me-2 h-4 w-4" />
            {selectedDate
              ? format(selectedDate, "MMM d, yyyy", { locale: dateLocale })
              : t("pickDate")}
          </Button>
        </PopoverTrigger>
        <PopoverContent className="w-auto p-0" align="start">
          <Calendar
            mode="single"
            selected={selectedDate}
            onSelect={(day) =>
              onChange(
                day
                  ? { mode: value.mode, date: formatDateOnly(day) }
                  : { mode: value.mode },
              )
            }
            initialFocus
          />
        </PopoverContent>
      </Popover>

      {/* Custom Date Range Picker */}
      <Popover>
        <PopoverTrigger asChild>
          <Button
            type="button"
            size="sm"
            variant={!value.date && hasRange ? "default" : "outline"}
          >
            <CalendarRange className="me-2 h-4 w-4" />
            <span className="tabular-nums">{rangeLabel}</span>
          </Button>
        </PopoverTrigger>
        <PopoverContent className="w-auto p-0" align="start">
          <Calendar
            mode="range"
            numberOfMonths={2}
            selected={
              fromDate || toDate
                ? { from: fromDate, to: toDate }
                : undefined
            }
            onSelect={(range) => {
              if (!range?.from && !range?.to) {
                onChange({ mode: value.mode });
                return;
              }
              onChange({
                mode: value.mode,
                from: range.from ? formatDateOnly(range.from) : undefined,
                to: range.to ? formatDateOnly(range.to) : undefined,
              });
            }}
            initialFocus
          />
          {hasRange && (
            <div className="flex items-center justify-between border-t border-hairline px-3 py-2">
              <span className="text-xs text-muted-foreground">
                {t("selectDateRange")}
              </span>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-7 px-2 text-xs"
                onClick={() => onChange({ mode: value.mode })}
              >
                <X className="me-1 h-3 w-3" />
                {t("clearDates")}
              </Button>
            </div>
          )}
        </PopoverContent>
      </Popover>
    </div>
  );
}
