import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The Redis key index of the store (ADR 0099): a `SCAN` walk in steps, unique
// names kept in the window's memory and capped, a walk cut by a failure
// resumed from where it stopped, the shown keys' infos read in batches and
// cached by name.
const env = vi.hoisted(() => ({
  /** `cursor asked` → the step the server answers with. */
  steps: {} as Record<number, { cursor: number; keys: string[]; error: null | string }>,
  infosAsked: [] as string[][],
  errAt: null as null | number,
}));

vi.mock("../api/db", () => ({
  dbLocalList: vi.fn(async () => []),
  dbSaveLocal: vi.fn(async (list: unknown) => list),
  setServerDatabases: vi.fn(async () => ({})),
  dbForgetPassword: vi.fn(async () => {}),
  dbConnect: vi.fn(async () => ({ opened: { connId: "c", version: "7.4.0", readOnly: false, prod: false, kind: "redis", rememberFailed: false }, refused: null })),
  dbQuery: vi.fn(async () => ({ columns: [], rows: [], cut: [], truncated: false, affected: null, elapsedMs: 1, notices: [], error: null, read: true, tx: "none", backslashEscapes: false })),
  dbApply: vi.fn(async () => ({ changed: [1], failure: null })),
  dbCancel: vi.fn(async () => {}),
  dbClose: vi.fn(async () => {}),
  dbRedisDbs: vi.fn(async () => ({ dbs: [{ db: 0, keys: 5, expires: 0 }], error: null })),
  dbRedisScan: vi.fn(async (_id: string, _db: number, cursor: number) => {
    if (env.errAt !== null && cursor === env.errAt) return { cursor, keys: [], error: { message: "ERR reading keys", detail: null, hint: null, code: "ERR", position: null } };
    return env.steps[cursor] ?? { cursor: 0, keys: [], error: null };
  }),
  dbRedisKeyInfo: vi.fn(async (_id: string, _db: number, keys: string[]) => {
    env.infosAsked.push(keys);
    return keys.map((name) => ({ name, kind: "string", ttlMs: null }));
  }),
  dbRedisKey: vi.fn(async () => ({})),
}));

import * as store from "../stores/db.svelte";

/** Each test its own browse connection: the key index it filled stays its own. */
let n = 0;
async function connect(): Promise<string> {
  const id = `browse:v:r${++n}`;
  store.attachDb(id, { sessionId: "v", place: "srv", dbId: "r", kind: "redis", view: "browse" });
  await store.connectDb(id);
  return id;
}

beforeEach(() => {
  env.steps = {
    0: { cursor: 7, keys: ["b:1", "a:1"], error: null },
    7: { cursor: 9, keys: ["b:1", "c:2"], error: null },
    9: { cursor: 0, keys: ["a:2"], error: null },
  };
  env.infosAsked.length = 0;
  env.errAt = null;
});
afterEach(() => store.forgetDb("v"));

describe("the redis key index", () => {
  it("walks SCAN to its end, keeping the names unique and sorted, and ends the walk", async () => {
    const id = await connect();
    await store.scanRedisKeys(id, 0, false);
    const idx = store.redisKeysOf(id, 0);
    expect(idx.names).toEqual(["a:1", "a:2", "b:1", "c:2"]);
    expect(idx.cursor).toBeNull();
    expect(idx.scanning).toBe(false);
    expect(idx.capped).toBe(false);
    // Asked again without a reset, the ended walk stays ended.
    const asked = Object.keys(env.steps).length;
    await store.scanRedisKeys(id, 0, false);
    expect(env.infosAsked.length + Object.keys(env.steps).length).toBe(asked);
  });

  it("stops at the cap and says the tree is not built", async () => {
    // One step past the cap: the walk stops and says why the tree is not built.
    env.steps = { 0: { cursor: 7, keys: Array.from({ length: store.REDIS_KEY_CAP + 5 }, (_, i) => `k${String(i).padStart(6, "0")}`), error: null }, 7: { cursor: 0, keys: [], error: null } };
    const id = await connect();
    await store.scanRedisKeys(id, 0, false);
    const idx = store.redisKeysOf(id, 0);
    expect(idx.capped).toBe(true);
    expect(idx.names.length).toBe(store.REDIS_KEY_CAP);
  });

  it("keeps what a failed walk read and goes on from where it stopped", async () => {
    const id = await connect();
    env.errAt = 9;
    await store.scanRedisKeys(id, 0, false);
    let idx = store.redisKeysOf(id, 0);
    expect(idx.error).toBeTruthy();
    expect(idx.names).toEqual(["a:1", "b:1", "c:2"]);
    expect(idx.cursor).toBe(9);
    env.errAt = null;
    await store.scanRedisKeys(id, 0, false);
    idx = store.redisKeysOf(id, 0);
    expect(idx.error).toBeNull();
    expect(idx.names).toEqual(["a:1", "a:2", "b:1", "c:2"]);
    expect(idx.cursor).toBeNull();
  });

  it("reads the shown keys' infos in batches and caches them by name", async () => {
    const id = await connect();
    await store.scanRedisKeys(id, 0, false);
    const names = store.redisKeysOf(id, 0).names;
    await store.redisKeyInfos(id, 0, names);
    expect(env.infosAsked).toEqual([names]);
    expect(store.keyInfoOf(id, 0, "a:1")).toEqual({ name: "a:1", kind: "string", ttlMs: null });
    // Asked again, the cached names are not read a second time.
    await store.redisKeyInfos(id, 0, names);
    expect(env.infosAsked).toHaveLength(1);
    // A key changed behind the index: its info is read again once forgotten.
    store.forgetKeyInfos(id, 0, ["a:1"]);
    await store.redisKeyInfos(id, 0, names);
    expect(env.infosAsked).toEqual([names, ["a:1"]]);
  });
});
