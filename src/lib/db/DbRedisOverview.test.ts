import { cleanup, render, screen } from "@testing-library/svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RedisOverview } from "../types";

// A Redis server's overview over a mocked backend (ADR 0100): the tiles say
// what the server told and «unavailable» for what it refused — never zero —
// and the server is read only while the view is on screen.
const env = vi.hoisted(() => ({
  reads: 0,
  answer: null as null | RedisOverview,
}));

const overview = (over: Partial<RedisOverview> = {}): RedisOverview => ({
  error: null,
  memory: 1024 * 1024,
  maxMemory: 8 * 1024 * 1024,
  policy: "noeviction",
  maxConns: 10_000,
  keys: 12_480,
  ops: 43,
  hits: 75,
  misses: 25,
  conns: 12,
  slow: [{ id: 7, at: Math.round(Date.now() / 1000) - 30, us: 24_000, command: "KEYS *" }],
  clients: [{ id: "3", addr: "127.0.0.1:53718", name: "", ageS: 120, idleS: 1, db: 0, cmd: "client|list" }],
  ...over,
});

vi.mock("../api/db", () => ({
  dbLocalList: vi.fn(async () => []),
  dbSaveLocal: vi.fn(async (list: unknown) => list),
  setServerDatabases: vi.fn(async () => ({})),
  dbForgetPassword: vi.fn(async () => {}),
  dbConnect: vi.fn(async () => ({ opened: { connId: "c", version: "Redis 7.4.0", readOnly: false, prod: false, kind: "redis", rememberFailed: false }, refused: null })),
  dbQuery: vi.fn(async () => ({ columns: [], rows: [], cut: [], truncated: false, affected: null, elapsedMs: 1, notices: [], error: null, read: true, tx: "none", backslashEscapes: false })),
  dbApply: vi.fn(async () => ({ changed: [1], failure: null })),
  dbCancel: vi.fn(async () => {}),
  dbClose: vi.fn(async () => {}),
  dbRedisDbs: vi.fn(async () => ({ dbs: [], error: null })),
  dbRedisScan: vi.fn(async () => ({ cursor: 0, keys: [], error: null })),
  dbRedisKeyInfo: vi.fn(async () => []),
  dbRedisKey: vi.fn(async () => ({})),
  dbRedisOverview: vi.fn(async () => {
    env.reads++;
    if (env.answer) return env.answer;
    return overview();
  }),
}));

import * as store from "../stores/db.svelte";
import { setLocale } from "../i18n";
import DbRedisOverview from "./DbRedisOverview.svelte";

let n = 0;
async function openView(visible = true) {
  env.reads = 0;
  const id = `o-${++n}`;
  store.attachDb(id, { sessionId: "s", place: "srv", dbId: "d", kind: "redis", view: "activity" });
  await store.connectDb(id);
  render(DbRedisOverview, { docId: id, visible, profile: null, serverName: "db-prod-1" });
  // The view itself reads: only while it is on screen.
  if (visible) await vi.waitFor(() => expect(store.dbDoc(id)?.activity?.redis).toBeTruthy());
}

beforeEach(() => {
  setLocale("en");
  env.answer = null;
});
afterEach(() => {
  cleanup();
  store.forgetDb("s");
});

describe("redis overview", () => {
  it("draws the tiles, the problem, the slow commands and the sessions", async () => {
    await openView();
    expect(screen.getByText("12,480")).toBeTruthy();
    expect(screen.getByText("43")).toBeTruthy();
    expect(screen.getByText("75 %")).toBeTruthy();
    expect(screen.getByText("12 / 10000")).toBeTruthy();
    expect(screen.getByText("1 MB")).toBeTruthy();
    // The slow command's verb alone, and when it ran.
    expect(screen.getByText("KEYS *")).toBeTruthy();
    expect(screen.getByTestId("db-problem").textContent).toContain("slow commands in the last minute");
    expect(screen.getByTestId("db-client-row").textContent).toContain("127.0.0.1:53718");
  });

  it("says unavailable for what the server refused, never zero", async () => {
    env.answer = overview({ hits: null, misses: null, maxConns: null, maxMemory: null, keys: null });
    await openView();
    const strips = screen.getAllByText("not available");
    expect(strips.length).toBeGreaterThanOrEqual(2);
  });

  it("reads only while it is on screen", async () => {
    await openView(false);
    expect(env.reads).toBe(0);
    await openView(true);
    expect(env.reads).toBeGreaterThanOrEqual(1);
  });
});
