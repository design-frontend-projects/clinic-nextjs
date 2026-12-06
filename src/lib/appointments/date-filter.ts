export const COMPLETED_APPOINTMENT_LOCKED_ERROR =
  "Completed appointments are view-only and cannot be modified.";

export const DATE_ONLY_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Format a local Date into a `YYYY-MM-DD` calendar string without UTC shift.
 */
export function formatDateOnly(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

/**
 * Parse a `YYYY-MM-DD` string as local midnight (preventing UTC off-by-one shifts),
 * or fall back to standard Date parsing for legacy ISO strings.
 */
export function parseCalendarDate(
  input: string | null | undefined,
): Date | null {
  if (!input) return null;
  const trimmed = input.trim();
  if (!trimmed) return null;

  if (DATE_ONLY_RE.test(trimmed)) {
    const [yearStr, monthStr, dayStr] = trimmed.split("-");
    const year = Number.parseInt(yearStr, 10);
    const month = Number.parseInt(monthStr, 10);
    const day = Number.parseInt(dayStr, 10);
    const parsed = new Date(year, month - 1, day, 0, 0, 0, 0);
    if (
      parsed.getFullYear() !== year ||
      parsed.getMonth() !== month - 1 ||
      parsed.getDate() !== day
    ) {
      return null;
    }
    return parsed;
  }

  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) return null;
  return parsed;
}

function startOfLocalDay(date: Date): Date {
  const copy = new Date(date);
  copy.setHours(0, 0, 0, 0);
  return copy;
}

function endOfLocalDay(date: Date): Date {
  const copy = new Date(date);
  copy.setHours(23, 59, 59, 999);
  return copy;
}

export interface AppointmentDateFilterInput {
  mode?: "today" | "upcoming" | "all";
  date?: string;
  from?: string;
  to?: string;
  now?: Date;
  upcomingFromStartOfDay?: boolean;
}

/**
 * Build a Prisma `DateTimeFilter` from appointment date filters.
 * Precedence: single `date` > custom `from`/`to` range > quick `mode`.
 */
export function buildAppointmentDateWhere(
  input: AppointmentDateFilterInput,
): { gte?: Date; lte?: Date } | undefined {
  const {
    mode = "all",
    date,
    from,
    to,
    now = new Date(),
    upcomingFromStartOfDay = false,
  } = input;

  if (date) {
    const parsed = parseCalendarDate(date);
    if (parsed) {
      return {
        gte: startOfLocalDay(parsed),
        lte: endOfLocalDay(parsed),
      };
    }
  }

  const parsedFrom = parseCalendarDate(from);
  const parsedTo = parseCalendarDate(to);
  if (parsedFrom && parsedTo) {
    const [minDate, maxDate] =
      parsedFrom.getTime() <= parsedTo.getTime()
        ? [parsedFrom, parsedTo]
        : [parsedTo, parsedFrom];
    return {
      gte: startOfLocalDay(minDate),
      lte: endOfLocalDay(maxDate),
    };
  }
  if (parsedFrom) {
    return { gte: startOfLocalDay(parsedFrom) };
  }
  if (parsedTo) {
    return { lte: endOfLocalDay(parsedTo) };
  }

  if (mode === "today") {
    return {
      gte: startOfLocalDay(now),
      lte: endOfLocalDay(now),
    };
  }

  if (mode === "upcoming") {
    return {
      gte: upcomingFromStartOfDay ? startOfLocalDay(now) : now,
    };
  }

  return undefined;
}

export function hasCustomDateRange(filter: {
  date?: string;
  from?: string;
  to?: string;
}): boolean {
  return Boolean(filter.date || filter.from || filter.to);
}
