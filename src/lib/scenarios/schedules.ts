// A recipe's schedule (ADR 0094), the pure half: what may be saved, what fires
// when, and why a run would be skipped. The tick itself is the page's — one
// timer a minute, the main window alone, a missed minute never caught up. A
// schedule carries no values of parameters: the run takes the recipe's last
// ones, and a secret is nobody's to keep.

import type { Elevation } from "../api";
import { cronMatches, parseCron } from "../utilities/cron";
import type { ScenarioSchedule } from "./bookmarks";
import type { LibraryRecipe } from "./recipelib";
import type { RecipeMode } from "./recipe";

/** Why a schedule cannot be saved — and, re-checked, cannot run. */
export type ScheduleProblem = "prod" | "sudoPassword" | "secret" | "broken" | "gone";

/**
 * Why this schedule may not run without a person to ask (ADR 0094): an apply
 * that would touch prod, a sudo password nobody could type, a recipe that
 * needs a secret or no longer reads, or servers that are no longer in the
 * catalog. Null — it may run.
 */
export function scheduleProblem(
  recipe: LibraryRecipe | null,
  servers: { id: string; prod: boolean }[],
  mode: RecipeMode,
  elevation: Elevation,
): ScheduleProblem | null {
  if (mode === "apply" && servers.some((s) => s.prod)) return "prod";
  if (elevation === "sudoPassword") return "sudoPassword";
  if (!recipe || !recipe.meta) return "broken";
  if (recipe.meta.params.some((p) => p.type === "secret" && p.required)) return "secret";
  if (servers.length === 0) return "gone";
  return null;
}

/** `now` cut to the start of its minute: the moment a tick looks at. */
export const minuteOf = (now: Date): Date => new Date(Math.floor(now.getTime() / 60000) * 60000);

/** The minute a tick works on, as a number: how a schedule is told it already ran. */
export const minuteKey = (now: Date): number => Math.floor(now.getTime() / 60000);

/**
 * The schedules whose cron fires in `now`'s minute: enabled, parseable, due —
 * and not already run this minute (`fired` holds the minute each schedule
 * last ran on, so a second tick in one minute starts nothing twice).
 */
export function dueSchedules(schedules: readonly ScenarioSchedule[], now: Date, fired: ReadonlyMap<string, number>): ScenarioSchedule[] {
  const at = minuteOf(now);
  const minute = minuteKey(now);
  return schedules.filter((s) => {
    if (!s.enabled) return false;
    const parsed = parseCron(s.cron);
    if (!parsed.ok) return false;
    if (fired.get(s.id) === minute) return false;
    return cronMatches(parsed.fields, at);
  });
}

/** The servers a schedule names that are still in the catalog, with what they are. */
export function resolveScheduleServers(schedule: ScenarioSchedule, catalog: readonly { id: string; prod: boolean }[]): { id: string; prod: boolean }[] {
  return schedule.servers.flatMap((id) => {
    const found = catalog.find((s) => s.id === id);
    return found ? [{ id: found.id, prod: found.prod }] : [];
  });
}
