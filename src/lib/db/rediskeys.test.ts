import { describe, expect, it } from "vitest";
import { keyLabel, redisTree, ttlText, type TtlUnits } from "./rediskeys";

// The key tree (ADR 0099): a folder needs two keys under its prefix, chains of
// one child collapse, and a single key under a would-be prefix stays a row.
describe("the redis key tree", () => {
  const folders = (names: string[]) => redisTree(names).folders.map((f) => f.prefix);
  const keys = (names: string[]) => redisTree(names).keys.map((k) => k.name);

  it("a folder needs two keys under its prefix", () => {
    expect(folders(["queue:email", "queue:sms", "session:1", "session:2"])).toEqual(["queue:", "session:"]);
    expect(keys(["queue:email", "queue:sms", "rate:limit:x"])).toEqual(["rate:limit:x"]);
    expect(folders(["rate:limit:x"])).toEqual([]);
  });

  it("a chain of unambiguous nodes collapses into one folder", () => {
    const tree = redisTree(["rate:limit:203.0.113.7", "rate:limit:198.51.100.9", "other:1"]);
    expect(tree.folders.map((f) => f.prefix)).toEqual(["rate:limit:"]);
    // One key alone under a prefix is not a folder: a row of the top level.
    expect(tree.keys.map((k) => k.name)).toEqual(["other:1"]);
  });

  it("collapses only what is unambiguous, and keeps keys of its own beside", () => {
    const tree = redisTree(["rate:limit:a", "rate:limit:b", "rate:cap", "rate:x"]);
    const rate = tree.folders[0];
    expect(rate.prefix).toBe("rate:");
    expect(rate.tree.keys.map((k) => k.name)).toEqual(["rate:cap", "rate:x"]);
    expect(rate.tree.folders.map((f) => f.prefix)).toEqual(["rate:limit:"]);
  });

  it("a key may stand beside its own prefix", () => {
    const tree = redisTree(["rate", "rate:limit:a", "rate:limit:b"]);
    expect(tree.keys.map((k) => k.name)).toEqual(["rate"]);
    expect(tree.folders.map((f) => f.prefix)).toEqual(["rate:limit:"]);
  });

  it("the same name twice is one key — SCAN may answer it twice", () => {
    const tree = redisTree(["session:1", "session:1", "session:2"]);
    expect(tree.folders[0].total).toBe(2);
    expect(tree.folders[0].tree.keys.map((k) => k.name)).toEqual(["session:1", "session:2"]);
  });

  it("keys without a colon stand at the top", () => {
    expect(keys(["alpha", "beta", "x:1", "x:2"])).toEqual(["alpha", "beta"]);
  });

  it("a key's label in a folder is the rest of its name", () => {
    expect(keyLabel("rate:limit:a", "rate:limit:")).toBe("a");
    expect(keyLabel("plain", "")).toBe("plain");
  });

  it("a TTL reads in a few characters, and no expiry is endless", () => {
    const u: TtlUnits = { sec: "с", min: "мин", hour: "ч", day: "д" };
    expect(ttlText(null, u)).toBe("∞");
    expect(ttlText(-1, u)).toBe("∞");
    expect(ttlText(-2, u)).toBe("∞");
    expect(ttlText(45_000, u)).toBe("45 с");
    expect(ttlText(23 * 60_000, u)).toBe("23 мин");
    expect(ttlText(14 * 3_600_000, u)).toBe("14 ч");
    expect(ttlText(3 * 24 * 3_600_000, u)).toBe("3 д");
    expect(ttlText(90_000, { sec: "s", min: "min", hour: "h", day: "d" })).toBe("2 min");
  });
});
