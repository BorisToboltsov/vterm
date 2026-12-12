import { cleanup, fireEvent, render, screen } from "@testing-library/svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";
import type { DbOutcome, RedisKey } from "../types";

// A key document and the tab's browse connection over a mocked backend
// (ADR 0099): hash fields and a string's value alone are edited — shown as
// the commands they become and applied after their question — the other types
// read only, and a key's deletion asks to lift read-only first, as the console does.
const env = vi.hoisted(() => ({
  ran: [] as { sql: string; writable: boolean }[],
  applied: [] as string[][],
  refuse: null as null | string,
  key: null as null | RedisKey,
  reads: 0,
}));

const answer = (over: Partial<DbOutcome> = {}): DbOutcome => ({
  columns: [],
  rows: [],
  cut: [],
  truncated: false,
  affected: null,
  elapsedMs: 1,
  notices: [],
  error: null,
  read: true,
  tx: "none",
  backslashEscapes: false,
  ...over,
});

vi.mock("../api/db", () => ({
  dbLocalList: vi.fn(async () => []),
  dbSaveLocal: vi.fn(async (list: unknown) => list),
  setServerDatabases: vi.fn(async () => ({})),
  dbForgetPassword: vi.fn(async () => {}),
  dbConnect: vi.fn(async () => ({ opened: { connId: "browse", version: "Redis 7.4.0", readOnly: true, prod: true, kind: "redis", rememberFailed: false }, refused: null })),
  dbQuery: vi.fn(async (_id: string, sql: string, _rows: number, writable: boolean) => {
    env.ran.push({ sql, writable });
    if (env.refuse !== null && sql === env.refuse && !writable) throw "db-read-only: the command needs read-only lifted";
    return answer(writable ? { read: false, affected: 1 } : {});
  }),
  dbApply: vi.fn(async (_id: string, statements: string[]) => {
    env.applied.push(statements);
    return { changed: [1], failure: null };
  }),
  dbCancel: vi.fn(async () => {}),
  dbClose: vi.fn(async () => {}),
  dbRedisDbs: vi.fn(async () => ({ dbs: [], error: null })),
  dbRedisScan: vi.fn(async () => ({ cursor: 0, keys: [], error: null })),
  dbRedisKeyInfo: vi.fn(async () => []),
  dbRedisKey: vi.fn(async () => {
    env.reads++;
    return env.key ?? gone();
  }),
}));

import * as store from "../stores/db.svelte";
import { setLocale } from "../i18n";
import type { EditorDoc } from "../stores/workspaces.svelte";
import DbKeyView from "./DbKeyView.svelte";

const hash = (): RedisKey => ({
  name: "session:1",
  kind: "hash",
  error: null,
  encoding: "listpack",
  memory: 128,
  total: 2,
  ttlMs: 49 * 60_000,
  idleS: 3,
  text: null,
  whole: true,
  columns: ["field", "value"],
  rows: [
    ["user", "amy"],
    ["role", "ops"],
  ],
  next: null,
});
const stringKey = (): RedisKey => ({
  name: "cfg:port",
  kind: "string",
  error: null,
  encoding: "int",
  memory: 56,
  total: null,
  ttlMs: null,
  idleS: 0,
  text: "5432",
  whole: true,
  columns: [],
  rows: [],
  next: null,
});
const listKey = (): RedisKey => ({ ...hash(), kind: "list", encoding: "quicklist", text: null, columns: ["index", "value"], rows: [["0", "a"]] });
const gone = (): RedisKey => ({ ...hash(), kind: "none", encoding: null, memory: null, total: null, ttlMs: null, idleS: null, text: null, columns: [], rows: [] });

let n = 0;
async function openKey(key: RedisKey): Promise<string> {
  env.key = key;
  const id = `k-${++n}`;
  store.attachDb(id, { sessionId: "s", place: "srv", dbId: "d", kind: "redis", view: "key", key: { name: key.name, db: 0 } });
  await store.connectDb(id);
  await vi.waitFor(() => expect(store.dbDoc(id)?.key?.data).toBeTruthy());
  env.ran.length = 0;
  env.applied.length = 0;
  env.reads = 0;
  const doc = { id, db: { place: "srv", dbId: "d", kind: "redis", view: "key" } } as unknown as EditorDoc;
  render(DbKeyView, { doc, profile: null, serverName: "db-prod-1", onrename: vi.fn() });
  return id;
}

beforeEach(() => {
  setLocale("en");
  env.ran.length = 0;
  env.applied.length = 0;
  env.refuse = null;
  env.reads = 0;
});
afterEach(() => {
  cleanup();
  store.forgetDb("s");
});

describe("key document", () => {
  it("edits a hash field, shows the command it becomes and applies the batch after its question", async () => {
    const id = await openKey(hash());
    const cells = screen.getAllByRole("gridcell");
    await fireEvent.dblClick(cells[1]);
    const input = cells[1].querySelector("input, textarea") as HTMLInputElement;
    await fireEvent.input(input, { target: { value: "bob" } });
    await fireEvent.keyDown(input, { key: "Enter" });
    expect(screen.getByTestId("db-key-edits-count").textContent).toBe("Edits: 1");
    await fireEvent.click(screen.getByTestId("db-key-show-sql"));
    expect(screen.getByTestId("db-key-sql").textContent).toBe('HSET "session:1" "user" "bob"');
    await fireEvent.click(screen.getByTestId("db-key-apply-edits"));
    expect(screen.getByText("Apply 1 commands to the key?")).toBeTruthy();
    await fireEvent.click(screen.getByTestId("confirm"));
    await vi.waitFor(() => expect(env.applied).toEqual([['HSET "session:1" "user" "bob"']]));
    // Applied — the value is read again.
    await vi.waitFor(() => expect(env.reads).toBe(1));
    await tick();
    expect(screen.queryByTestId("db-key-edits-count")).toBeNull();
    expect(store.dbDoc(id)?.key?.edits).toEqual({});
  });

  it("marks a hash field for deletion from its cell's menu and applies HDEL", async () => {
    await openKey(hash());
    const cells = screen.getAllByRole("gridcell");
    await fireEvent.contextMenu(cells[1]);
    await fireEvent.click(screen.getByRole("menuitem", { name: "Delete the row" }));
    expect(screen.getByTestId("db-key-edits-count").textContent).toBe("Edits: 1");
    await fireEvent.click(screen.getByTestId("db-key-show-sql"));
    expect(screen.getByTestId("db-key-sql").textContent).toBe('HDEL "session:1" "user"');
    await fireEvent.click(screen.getByTestId("db-key-discard"));
    await tick();
    expect(screen.queryByTestId("db-key-edits-count")).toBeNull();
  });

  it("edits a string's value alone, keeping its TTL", async () => {
    await openKey(stringKey());
    const cells = screen.getAllByRole("gridcell");
    await fireEvent.dblClick(cells[0]);
    const input = cells[0].querySelector("input, textarea") as HTMLInputElement;
    await fireEvent.input(input, { target: { value: "6543" } });
    await fireEvent.keyDown(input, { key: "Enter" });
    await fireEvent.click(screen.getByTestId("db-key-show-sql"));
    expect(screen.getByTestId("db-key-sql").textContent).toBe('SET "cfg:port" "6543" KEEPTTL');
  });

  it("says a list only reads here", async () => {
    await openKey(listKey());
    expect(screen.getByTestId("db-key-readonly-type").textContent).toContain("list");
    const cells = screen.getAllByRole("gridcell");
    await fireEvent.dblClick(cells[1]);
    expect(screen.getByTestId("db-key-readonly-type")).toBeTruthy();
    expect(cells[1].querySelector("input, textarea")).toBeNull();
  });

  it("deletes the key only after read-only is lifted for it", async () => {
    await openKey(hash());
    env.refuse = 'DEL "session:1"';
    await fireEvent.click(screen.getByTestId("db-key-delete"));
    expect(screen.getByText("Delete the key?")).toBeTruthy();
    await fireEvent.click(screen.getByTestId("confirm"));
    // The refusal came back as the question to lift, not as a failure.
    await vi.waitFor(() => expect(screen.getByText(/Lift read-only/)).toBeTruthy());
    await fireEvent.click(screen.getByTestId("confirm"));
    await vi.waitFor(() => expect(env.ran).toEqual([
      { sql: 'DEL "session:1"', writable: false },
      { sql: 'DEL "session:1"', writable: true },
    ]));
  });

  it("says the key is gone when the server no longer holds it", async () => {
    await openKey(gone());
    expect(screen.getByTestId("db-key-gone")).toBeTruthy();
    expect((screen.getByTestId("db-key-delete") as HTMLButtonElement).disabled).toBe(true);
  });

  it("renames the key and the document follows the new name", async () => {
    const renamed = vi.fn();
    env.key = hash();
    const id = `k-${++n}`;
    store.attachDb(id, { sessionId: "s", place: "srv", dbId: "d", kind: "redis", view: "key", key: { name: "session:1", db: 0 } });
    await store.connectDb(id);
    await vi.waitFor(() => expect(store.dbDoc(id)?.key?.data).toBeTruthy());
    const doc = { id, db: { place: "srv", dbId: "d", kind: "redis", view: "key" } } as unknown as EditorDoc;
    render(DbKeyView, { doc, profile: null, serverName: "db-prod-1", onrename: renamed });
    await fireEvent.click(screen.getByTestId("db-key-rename"));
    const field = screen.getByTestId("db-key-rename-name");
    await fireEvent.input(field, { target: { value: "session:2" } });
    await fireEvent.click(screen.getByTestId("db-key-rename-apply"));
    await vi.waitFor(() => expect(env.ran).toEqual([{ sql: 'RENAMENX "session:1" "session:2"', writable: false }]));
    await vi.waitFor(() => expect(renamed).toHaveBeenCalledWith("session:2"));
    expect(store.dbDoc(id)?.key?.name).toBe("session:2");
  });
});
