import { describe, expect, it } from "vitest";
import {
  folderName,
  isPinned,
  MAX_LIB_FOLDERS,
  MAX_LIB_MEMBERS,
  MAX_SOURCES,
  sanitizeBookmarks,
  sanitizeFolders,
  sanitizeMembers,
  sanitizeScenarioTab,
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
