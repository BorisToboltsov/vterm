import { describe, expect, it } from "vitest";

// A recipe's schedule, the pure half (ADR 0094): what may be saved — the four
// refusals of `scheduleProblem` — what fires when, and why a run would be
// skipped. The tick itself is the page's: the main window alone, once a minute.

import { libraryRecipe } from "./recipelib";
import { scheduleProblem, dueSchedules, minuteKey, resolveScheduleServers } from "./schedules";
import type { ScenarioSchedule } from "./bookmarks";

const TEXT = (params: string): string => `# vterm:\n#   name: X\n#   params:\n${params}`;
const recipe = (params: string) => libraryRecipe("own", "x.sh", "/data/scripts", "/data/scripts/x.sh", TEXT(params));
const plain = recipe("#     A: { label: A }\n");
const withSecret = recipe("#     PW: { label: Password, type: secret, required: true }\n");

const servers = (ids: string[], prod: string[] = []) => ids.map((id) => ({ id, prod: prod.includes(id) }));

describe("scheduleProblem — what may not run without a person to ask", () => {
  it("an apply with prod among the servers, a sudo password, a required secret, a broken recipe, no servers left", () => {
    expect(scheduleProblem(plain, servers(["a", "p"], ["p"]), "apply", "sudo")).toBe("prod");
    expect(scheduleProblem(plain, servers(["a", "p"], ["p"]), "check", "sudo")).toBeNull();
    expect(scheduleProblem(plain, servers(["a"]), "apply", "sudoPassword")).toBe("sudoPassword");
    expect(scheduleProblem(withSecret, servers(["a"]), "apply", "sudo")).toBe("secret");
    expect(scheduleProblem(libraryRecipe("own", "b.sh", "/d", "/d/b.sh", "no header\n"), servers(["a"]), "apply", "sudo")).toBe("broken");
    expect(scheduleProblem(null, servers(["a"]), "apply", "sudo")).toBe("broken");
    expect(scheduleProblem(plain, [], "apply", "sudo")).toBe("gone");
    expect(scheduleProblem(plain, servers(["a"]), "apply", "sudo")).toBeNull();
  });
});

describe("dueSchedules — what the minute holds", () => {
  const of = (cron: string, enabled = true, id = "s1", named = ["a"]): ScenarioSchedule => ({ id, recipeId: "/data/scripts/x.sh", cron, mode: "apply", elevation: "sudo", servers: named, enabled, offWhy: null });

  it("fires in its minute, once; off or unparseable never", () => {
    const now = new Date("2026-12-10T12:30:20");
    const due = dueSchedules([of("30 12 * * *"), of("31 12 * * *"), of("* * * * *", false), of("bad cron", true, "s2"), of("*/5 * * * *", true, "s3")], now, new Map());
    expect(due.map((s) => s.id)).toEqual(["s1", "s3"]);
    // The same minute again, already fired: nothing.
    const fired = new Map([["s1", minuteKey(now)], ["s3", minuteKey(now)]]);
    expect(dueSchedules([of("30 12 * * *"), of("*/5 * * * *", true, "s3")], now, fired)).toEqual([]);
    // The next fifth minute: the every-fifth fires again, the 12:30 one does not.
    const next = new Date("2026-12-10T12:35:00");
    expect(dueSchedules([of("30 12 * * *"), of("*/5 * * * *", true, "s3")], next, fired).map((s) => s.id)).toEqual(["s3"]);
  });

  it("the servers a schedule names, only those still in the catalog", () => {
    expect(resolveScheduleServers(of("0 4 * * *", true, "s1", ["a", "p"]), servers(["a", "p"], ["p"]))).toEqual([{ id: "a", prod: false }, { id: "p", prod: true }]);
    expect(resolveScheduleServers(of("0 4 * * *"), [{ id: "b", prod: false }])).toEqual([]);
  });
});
