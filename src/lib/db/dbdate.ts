// The values of temporal columns, read as the database printed them (ADR 0090):
// which type names a day, a clock or both; the parts of a value the picker
// edits; the calendar it draws. Pure — a value that does not parse is not a
// date, the picker never opens for it, the cell edits as text.

/** Which temporal kind a column is: a day, a clock, or both; null — not temporal. */
export type Temporal = "date" | "time" | "datetime";

/** PostgreSQL prints type names lower-case, MySQL upper-case; both are read. */
export function temporal(typeName: string): Temporal | null {
  const t = typeName.trim().toLowerCase();
  if (t === "date") return "date";
  if (t === "time" || t === "timetz") return "time";
  if (t === "timestamp" || t === "timestamptz" || t === "datetime") return "datetime";
  return null;
}

/** A value's day, when it names one (months are 1–12). */
export interface DateParts {
  date?: { y: number; mo: number; d: number };
  time?: { hour: string; minute: string; second: string; frac: string };
  /** The zone offset as the database printed it (`+03`, `+05:30`), or null. */
  zone?: string;
}

const pad = (n: number | string): string => String(n).padStart(2, "0");

// `2026-12-10 09:14:03.512+03` — PostgreSQL and MySQL alike, a space between
// day and clock, fractions only when the column has them, an offset only on
// `timestamptz`. Whatever trails the value must be that offset or nothing.
const DAY_CLOCK = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2})(\.\d+)?)?)?(.+)?$/;
const CLOCK_ONLY = /^(\d{2}):(\d{2})(?::(\d{2})(\.\d+)?)?(.+)?$/;
const ZONE = /^(?:Z|[+-]\d{2}(?::?\d{2})?)$/;

/**
 * The parts of a temporal value, or null for what is not one — `infinity`,
 * MySQL's zero dates, its three-digit or negative `TIME`, a non-standard
 * `DateStyle`, garbage: the cell edits them as text, with no picker.
 */
export function parseDbDate(text: string): DateParts | null {
  const day = DAY_CLOCK.exec(text);
  const clock = day ? null : CLOCK_ONLY.exec(text);
  if (!day && !clock) return null;
  const zone = (day ? day[8] : clock![5]) ?? "";
  if (zone !== "" && !ZONE.test(zone)) return null;
  const parts: DateParts = zone ? { zone } : {};
  if (day) {
    const [y, mo, d] = [Number(day[1]), Number(day[2]), Number(day[3])];
    if (y < 1 || mo < 1 || mo > 12 || d < 1 || d > 31) return null;
    parts.date = { y, mo, d };
    if (day[4] !== undefined) parts.time = { hour: day[4], minute: day[5] ?? "00", second: day[6] ?? "00", frac: day[7] ?? "" };
  } else {
    parts.time = { hour: clock![1], minute: clock![2], second: clock![3] ?? "00", frac: clock![4] ?? "" };
  }
  if (parts.time && (Number(parts.time.hour) > 23 || Number(parts.time.minute) > 59 || Number(parts.time.second) > 59)) return null;
  return parts;
}

/** The value back as the database printed it: as many fraction digits, the same zone offset. */
export function formatDbDate(parts: DateParts): string {
  const date = parts.date ? `${String(parts.date.y).padStart(4, "0")}-${pad(parts.date.mo)}-${pad(parts.date.d)}` : "";
  const time = parts.time ? `${parts.time.hour}:${parts.time.minute}:${parts.time.second}${parts.time.frac}` : "";
  return (date && time ? `${date} ${time}` : date || time) + (parts.zone ?? "");
}

/** A day of the calendar grid: of the month shown, or of its neighbour (`out`). */
export interface CalDay {
  y: number;
  /** 0–11, as `Date` numbers it. */
  mo: number;
  d: number;
  out: boolean;
}

/** Six weeks from Monday — less the last one when it holds no day of the month shown. */
export function calendarDays(y: number, mo: number): CalDay[] {
  const lead = (new Date(y, mo, 1).getDay() + 6) % 7;
  const all = Array.from({ length: 42 }, (_, i) => {
    const date = new Date(y, mo, 1 - lead + i);
    return { y: date.getFullYear(), mo: date.getMonth(), d: date.getDate(), out: date.getMonth() !== mo };
  });
  return all.slice(35).every((x) => x.out) ? all.slice(0, 35) : all;
}

/** This computer's clock, as the parts of a value of that kind — the clock «Now» writes (the zone stays the cell's). */
export function nowParts(kind: Temporal, now = new Date()): DateParts {
  const parts: DateParts = {};
  if (kind !== "time") parts.date = { y: now.getFullYear(), mo: now.getMonth() + 1, d: now.getDate() };
  if (kind !== "date") parts.time = { hour: pad(now.getHours()), minute: pad(now.getMinutes()), second: pad(now.getSeconds()), frac: "" };
  return parts;
}
