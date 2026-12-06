import { describe, expect, it } from "vitest";
import {
  buildAppointmentDateWhere,
  formatDateOnly,
  hasCustomDateRange,
  parseCalendarDate,
} from "@/lib/appointments/date-filter";

describe("parseCalendarDate", () => {
  it("parses YYYY-MM-DD as local midnight without UTC off-by-one shift", () => {
    const parsed = parseCalendarDate("2026-12-06");
    expect(parsed).not.toBeNull();
    expect(parsed?.getFullYear()).toBe(2026);
    expect(parsed?.getMonth()).toBe(11);
    expect(parsed?.getDate()).toBe(6);
    expect(parsed?.getHours()).toBe(0);
    expect(parsed?.getMinutes()).toBe(0);
    expect(formatDateOnly(parsed!)).toBe("2026-12-06");
  });

  it("rejects impossible calendar dates like 2026-02-31", () => {
    expect(parseCalendarDate("2026-02-31")).toBeNull();
    expect(parseCalendarDate("not-a-date")).toBeNull();
    expect(parseCalendarDate("")).toBeNull();
  });

  it("falls back to ISO parsing for full timestamps", () => {
    const parsed = parseCalendarDate("2026-12-06T10:30:00.000Z");
    expect(parsed).toBeInstanceOf(Date);
    expect(Number.isNaN(parsed!.getTime())).toBe(false);
  });
});

describe("buildAppointmentDateWhere", () => {
  const now = new Date(2026, 11, 6, 14, 30, 0, 0);

  it("handles today, upcoming, upcomingFromStartOfDay, and all modes", () => {
    const today = buildAppointmentDateWhere({ mode: "today", now });
    expect(today?.gte).toEqual(new Date(2026, 11, 6, 0, 0, 0, 0));
    expect(today?.lte).toEqual(new Date(2026, 11, 6, 23, 59, 59, 999));

    const upcoming = buildAppointmentDateWhere({ mode: "upcoming", now });
    expect(upcoming).toEqual({ gte: now });

    const upcomingStartOfDay = buildAppointmentDateWhere({
      mode: "upcoming",
      now,
      upcomingFromStartOfDay: true,
    });
    expect(upcomingStartOfDay).toEqual({
      gte: new Date(2026, 11, 6, 0, 0, 0, 0),
    });

    expect(buildAppointmentDateWhere({ mode: "all", now })).toBeUndefined();
  });

  it("builds inclusive bounds for a single date and gives it precedence over range/mode", () => {
    const res = buildAppointmentDateWhere({
      mode: "today",
      date: "2026-12-10",
      from: "2026-12-01",
      to: "2026-12-05",
      now,
    });
    expect(res).toEqual({
      gte: new Date(2026, 11, 10, 0, 0, 0, 0),
      lte: new Date(2026, 11, 10, 23, 59, 59, 999),
    });
  });

  it("handles from/to ranges, swapped bounds, and open-ended bounds", () => {
    const normal = buildAppointmentDateWhere({
      mode: "all",
      from: "2026-12-01",
      to: "2026-12-07",
      now,
    });
    expect(normal).toEqual({
      gte: new Date(2026, 11, 1, 0, 0, 0, 0),
      lte: new Date(2026, 11, 7, 23, 59, 59, 999),
    });

    const swapped = buildAppointmentDateWhere({
      mode: "all",
      from: "2026-12-07",
      to: "2026-12-01",
      now,
    });
    expect(swapped).toEqual(normal);

    expect(buildAppointmentDateWhere({ from: "2026-12-01", now })).toEqual({
      gte: new Date(2026, 11, 1, 0, 0, 0, 0),
    });

    expect(buildAppointmentDateWhere({ to: "2026-12-07", now })).toEqual({
      lte: new Date(2026, 11, 7, 23, 59, 59, 999),
    });
  });

  it("detects custom date filters accurately", () => {
    expect(hasCustomDateRange({})).toBe(false);
    expect(hasCustomDateRange({ date: "2026-12-06" })).toBe(true);
    expect(hasCustomDateRange({ from: "2026-12-01" })).toBe(true);
    expect(hasCustomDateRange({ to: "2026-12-07" })).toBe(true);
  });
});
