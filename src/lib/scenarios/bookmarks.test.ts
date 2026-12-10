import { describe, expect, it } from "vitest";
import {
  folderName,
  isPinned,
  MAX_LIB_FOLDERS,
  MAX_LIB_MEMBERS,
  MAX_QUICK_RECIPES,
  MAX_SCHEDULES,
  MAX_SOURCES,
  sanitizeBookmarks,
  sanitizeFolders,
  sanitizeMembers,
  sanitizeQuickRecipes,
  sanitizeScenarioElevation,
  sanitizeScenarioTab,
  sanitizeScenarioTargets,
  sanitizeScenarioValues,
  sanitizeSchedules,
  sanitizeSeeded,
  sanitizeSources,
  togglePin,
} from "./bookmarks";

describe("what the Scenarios panel remembers", () => {
  it("keeps absolute recipe folders, each once, and no more than its limit", () => {
    expect(sanitizeSources(["/a", " /a ", "rel", "C:\\scripts", "\\\\host\\share", 7, ""])).toEqual(["/a", "C:\\scripts", "\\\\host\\share"]);
    expect(sanitizeSources("nope")).toEqual([]);
    expect(sanitizeSources(Array.from({ length: 40 }, (_, i) => `/s${i}`))).toHaveLength(MAX_SOURCES);
  });

  it("keeps pinned projects of a known kind and an absolute folder, each once", () => {
    expect(
      sanitizeBookmarks([
        { kind: "ansible", root: "/p", serverId: "s1" },
        { kind: "ansible", root: "/p", serverId: "s1" },
        { kind: "terraform", root: "/p", serverId: "" },
        { kind: "chef", root: "/p" },
        { kind: "ansible", root: "p" },
        null,
      ]),
    ).toEqual([
      { kind: "ansible", root: "/p", serverId: "s1" },
      { kind: "terraform", root: "/p", serverId: null },
    ]);
    expect(sanitizeBookmarks({})).toEqual([]);
    expect(sanitizeScenarioTab("runs")).toBe("runs");
    expect(sanitizeScenarioTab("x")).toBe("library");
  });

  it("pins and unpins, by folder and place", () => {
    const b = { kind: "ansible" as const, root: "/p", serverId: null };
    const pinned = togglePin([], b);
    expect(isPinned(pinned, b)).toBe(true);
    expect(isPinned(pinned, { ...b, serverId: "s" })).toBe(false);
    expect(togglePin(pinned, b)).toEqual([]);
    expect(folderName("/srv/infra/ansible/")).toBe("ansible");
    expect(folderName("C:\\work\\tf")).toBe("tf");
  });

  it("the shipped files written into «Mine»: library file names, a fingerprint and a language each", () => {
    expect(sanitizeSeeded({ "a.sh": { hash: "0f", lang: "ru" }, "b.yml": { hash: "", lang: "en" } })).toEqual({
      "a.sh": { hash: "0f", lang: "ru" },
      "b.yml": { hash: "", lang: "en" },
    });
    for (const bad of [null, [], "x", { "../x.sh": { hash: "1", lang: "en" } }, { "x.txt": { hash: "1", lang: "en" } }, { "x.sh": { hash: 1, lang: "en" } }, { "x.sh": null }]) {
      expect(sanitizeSeeded(bad)).toEqual({});
    }
  });

  it("the folders of the list: an id each once, a name without control characters, a parent that is there", () => {
    expect(
      sanitizeFolders([
        { id: "work", name: "  Work  ", parent: null },
        { id: "work", name: "Again", parent: null },
        { id: "bad id!", name: "X", parent: null },
        { id: "inner", name: "Inner", parent: "work" },
        { id: "gone", name: "Gone", parent: "nope" },
        { id: "empty", name: " \u0007 ", parent: null },
        { id: "long", name: "x".repeat(120), parent: null },
        "junk",
      ]),
    ).toEqual([
      { id: "work", name: "Work", parent: null },
      { id: "inner", name: "Inner", parent: "work" },
      // A parent that is not in the list lifts the folder to the root, not out of it.
      { id: "gone", name: "Gone", parent: null },
      { id: "long", name: "x".repeat(80), parent: null },
    ]);
    expect(sanitizeFolders("nope")).toEqual([]);
    expect(sanitizeFolders(Array.from({ length: 130 }, (_, i) => ({ id: `f${i}`, name: `f${i}`, parent: null })))).toHaveLength(MAX_LIB_FOLDERS);
  });

  it("a folder whose parents loop or run too deep is lifted to the root, not dropped", () => {
    // a → b → a loops; c → d → e → f → g → h → i → j runs eight deep.
    const out = sanitizeFolders([
      { id: "a", name: "a", parent: "b" },
      { id: "b", name: "b", parent: "a" },
      { id: "j", name: "j", parent: "i" },
      { id: "i", name: "i", parent: "h" },
      { id: "h", name: "h", parent: "g" },
      { id: "g", name: "g", parent: "f" },
      { id: "f", name: "f", parent: "e" },
      { id: "e", name: "e", parent: "d" },
      { id: "d", name: "d", parent: "c" },
      { id: "c", name: "c", parent: null },
    ]);
    const byId = Object.fromEntries(out.map((f) => [f.id, f]));
    expect(byId.a.parent).toBeNull();
    expect(byId.b.parent).toBeNull();
    expect(byId.j.parent).toBeNull();
    // Seven levels of parents still hold.
    expect(byId.i.parent).toBe("h");
  });

  it("what is filed into a folder: a key each, an id of a folder that is there", () => {
    const folders = sanitizeFolders([
      { id: "work", name: "Work", parent: null },
      { id: "deep", name: "Deep", parent: "work" },
    ]);
    expect(
      sanitizeMembers(
        {
          "item:/data/scripts/a.sh": "work",
          "project:local:/repo": "deep",
          "item:/gone.sh": "nope",
          "": "work",
          [`${"k".repeat(1025)}`]: "work",
          "item:/x.sh": 7,
        },
        folders,
      ),
    ).toEqual({ "item:/data/scripts/a.sh": "work", "project:local:/repo": "deep" });
    expect(sanitizeMembers("nope", folders)).toEqual({});
    const many = Object.fromEntries(Array.from({ length: 2100 }, (_, i) => [`item:/f${i}.sh`, "work"]));
    expect(Object.keys(sanitizeMembers(many, folders))).toHaveLength(MAX_LIB_MEMBERS);
  });
});

describe("what a run is remembered by (ADR 0093)", () => {
  it("the last values: plain strings within their size, the rest dropped", () => {
    expect(sanitizeScenarioValues("nope")).toEqual({});
    expect(sanitizeScenarioValues({ r1: { A: "1", B: 2, C: "x".repeat(513) } })).toEqual({ r1: { A: "1" } });
    const many = Object.fromEntries(Array.from({ length: 210 }, (_, i) => [`r${i}`, { A: "1" }]));
    expect(Object.keys(sanitizeScenarioValues(many))).toHaveLength(200);
    const params = Object.fromEntries(Array.from({ length: 45 }, (_, i) => [`P${i}`, "1"]));
    expect(Object.keys(sanitizeScenarioValues({ r: params }).r)).toHaveLength(40);
  });

  it("the last servers and «Run as»", () => {
    expect(sanitizeScenarioTargets({ r: ["a", 2, "", "b"] })).toEqual({ r: ["a", "b"] });
    expect(sanitizeScenarioTargets({ r: Array.from({ length: 120 }, (_, i) => `s${i}`) }).r).toHaveLength(100);
    expect(sanitizeScenarioElevation({ r: "sudo", r2: "user", r3: "sudoPassword", r4: 1 })).toEqual({ r: "sudo", r2: "user" });
  });

  it("the quick scenarios of a row: ids, at most ten, empty rows dropped", () => {
    expect(sanitizeQuickRecipes({ "server:s1": ["r1", 2, "r2"], "folder:/p": [] })).toEqual({ "server:s1": ["r1", "r2"] });
    expect(sanitizeQuickRecipes({ r: Array.from({ length: 15 }, (_, i) => `rec${i}`) }).r).toHaveLength(MAX_QUICK_RECIPES);
  });
});

describe("schedules (ADR 0094)", () => {
  it("whole records within their size, a password elevation never", () => {
    expect(sanitizeSchedules("nope")).toEqual([]);
    const good = { id: "sch-1", recipeId: "/data/scripts/x.sh", cron: "0 4 * * *", mode: "apply", elevation: "sudo", servers: ["a", "b"], enabled: true, offWhy: null };
    expect(sanitizeSchedules([good, good])).toEqual([good, good]);
    expect(sanitizeSchedules([{ ...good, id: "", }])).toEqual([]);
    expect(sanitizeSchedules([{ ...good, recipeId: "" }])).toEqual([]);
    expect(sanitizeSchedules([{ ...good, cron: "" }])).toEqual([]);
    expect(sanitizeSchedules([{ ...good, mode: "whatever" }]).at(-1)!.mode).toBe("apply");
    expect(sanitizeSchedules([{ ...good, elevation: "sudoPassword" }]).at(-1)!.elevation).toBe("user");
    expect(sanitizeSchedules([{ ...good, servers: [1, "a", null] }]).at(-1)!.servers).toEqual(["a"]);
    expect(sanitizeSchedules([{ ...good, enabled: "yes", offWhy: "prod" }]).at(-1)).toMatchObject({ enabled: false, offWhy: "prod" });
    expect(sanitizeSchedules([{ ...good, offWhy: "x".repeat(300) }]).at(-1)!.offWhy).toHaveLength(200);
    const many = Array.from({ length: MAX_SCHEDULES + 3 }, (_, i) => ({ ...good, id: `s${i}` }));
    expect(sanitizeSchedules(many)).toHaveLength(MAX_SCHEDULES);
  });
});
