import { describe, expect, it } from "vitest";
import { calendarDays, formatDbDate, nowParts, parseDbDate, temporal } from "./dbdate";

// The values of temporal columns as the drivers print them (ADR 0090, the
// plan's appendix A): PostgreSQL formats the values itself, MySQL's
// `Value::as_sql` — fractions as wide as the column's `fsp`, a zone offset only
// on `timestamptz`.

describe("temporal", () => {
  it("names each driver's day, clock and both, in either case", () => {
    for (const [name, want] of [
      ["date", "date"],
      ["DATE", "date"],
      ["time", "time"],
      ["TIME", "time"],
      ["timetz", "time"],
      ["timestamp", "datetime"],
      ["TIMESTAMP", "datetime"],
      ["timestamptz", "datetime"],
      ["DATETIME", "datetime"],
    ] as const) {
      expect(temporal(name), name).toBe(want);
    }
    for (const name of ["int4", "varchar", "interval", "year", "timestamp with time zone"]) {
      expect(temporal(name), name).toBeNull();
    }
  });
});

describe("parseDbDate", () => {
  it("reads what the drivers print, fractions and zone offsets included", () => {
    expect(parseDbDate("2026-12-10")).toEqual({ date: { y: 2026, mo: 12, d: 10 } });
    expect(parseDbDate("2026-12-10 09:14:03.512")).toEqual({
      date: { y: 2026, mo: 12, d: 10 },
      time: { hour: "09", minute: "14", second: "03", frac: ".512" },
    });
    expect(parseDbDate("2026-12-10 09:14:03.512+03")).toEqual({
      date: { y: 2026, mo: 12, d: 10 },
      time: { hour: "09", minute: "14", second: "03", frac: ".512" },
      zone: "+03",
    });
    expect(parseDbDate("2026-12-10 09:14:03+05:30")).toMatchObject({ zone: "+05:30" });
    expect(parseDbDate("2026-12-10 09:14:03.512000")).toMatchObject({ time: { frac: ".512000" } });
    expect(parseDbDate("09:14:03.512")).toEqual({ time: { hour: "09", minute: "14", second: "03", frac: ".512" } });
  });

  it("returns null for what is not a date the picker can stand on", () => {
    for (const bad of ["infinity", "-infinity", "0000-00-00", "009:00:00", "-01:00:00", "2026-13-01", "2026-12-32", "2026-12-10 25:00:00", "2026-12-10 nonsense", "not a date at all", ""]) {
      expect(parseDbDate(bad), bad).toBeNull();
    }
  });
});

describe("formatDbDate", () => {
  it("puts the value back as wide as it came: fraction digits and zone offset kept", () => {
    for (const [text, parts] of [
      ["2026-12-10", parseDbDate("2026-12-10")!],
      ["2026-12-10 09:14:03", parseDbDate("2026-12-10 09:14:03")!],
      ["2026-12-10 09:14:03.5", parseDbDate("2026-12-10 09:14:03.5")!],
      ["2026-12-10 09:14:03.512000+05:30", parseDbDate("2026-12-10 09:14:03.512000+05:30")!],
      ["09:14:03.512", parseDbDate("09:14:03.512")!],
    ] as const) {
      expect(formatDbDate(parts), text).toBe(text);
    }
    // A day picked over a clock: the clock, the fractions and the offset stay.
    const parts = parseDbDate("2026-12-10 09:14:03.512+03")!;
    expect(formatDbDate({ ...parts, date: { y: 2027, mo: 1, d: 5 } })).toBe("2027-01-05 09:14:03.512+03");
  });
});

describe("calendarDays", () => {
  it("starts on Monday, ends on Sunday, and drops a week that holds no day of the month", () => {
    // December 2026: the 1st is a Tuesday — the grid starts on Monday the 30th
    // of November and ends on Sunday the 3rd of January: 35 days.
    const dec = calendarDays(2026, 11);
    expect(dec).toHaveLength(35);
    expect(dec[0]).toEqual({ y: 2026, mo: 10, d: 30, out: true });
    expect(dec[1]).toEqual({ y: 2026, mo: 11, d: 1, out: false });
    expect(dec.at(-1)).toEqual({ y: 2027, mo: 0, d: 3, out: true });
    // August 2026: the 1st is a Saturday — the month ends on a Monday, so the
    // sixth week holds its last day: 42.
    const aug = calendarDays(2026, 7);
    expect(aug).toHaveLength(42);
    expect(aug[0]).toEqual({ y: 2026, mo: 6, d: 27, out: true });
    expect(aug.at(-1)).toEqual({ y: 2026, mo: 8, d: 6, out: true });
    // A leap February: 2028's starts on a Tuesday and ends on a Tuesday: 35.
    expect(calendarDays(2028, 1)).toHaveLength(35);
    expect(calendarDays(2028, 1).some((x) => x.mo === 1 && x.d === 29)).toBe(true);
    // Across a year boundary the neighbouring days carry their own year.
    const jan = calendarDays(2026, 0);
    expect(jan[0]).toEqual({ y: 2025, mo: 11, d: 29, out: true });
    expect(jan.at(-1)!.y).toBe(2026);
  });
});

describe("nowParts", () => {
  it("is this computer's clock, as parts of that kind — the zone is the cell's, not the clock's", () => {
    const at = new Date(2026, 11, 10, 9, 14, 3);
    expect(nowParts("datetime", at)).toEqual({ date: { y: 2026, mo: 12, d: 10 }, time: { hour: "09", minute: "14", second: "03", frac: "" } });
    expect(nowParts("date", at)).toEqual({ date: { y: 2026, mo: 12, d: 10 } });
    expect(nowParts("time", at)).toEqual({ time: { hour: "09", minute: "14", second: "03", frac: "" } });
  });
});
