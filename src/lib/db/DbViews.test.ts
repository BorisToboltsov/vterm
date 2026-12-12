import { fireEvent, render, screen, waitFor } from "@testing-library/svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DbOutcome, DbProfile, ServerProfile } from "../types";

// The database views over a mocked backend (ADR 0080): what a person clicks,
// and what is — and is not — sent for it.
const env = vi.hoisted(() => ({
  ran: [] as { sql: string; writable: boolean }[],
  refuse: null as null | string,
  thrown: null as null | string,
  saved: [] as unknown[],
  saveError: null as null | string,
  connects: 0,
  reply: null as null | ((sql: string) => object | undefined),
  dbs: { dbs: [], error: null } as { dbs: { db: number; keys: number; expires: number }[]; error: null },
  scan: ((_cursor: number) => ({ cursor: 0, keys: [], error: null })) as (cursor: number) => { cursor: number; keys: string[]; error: null },
  scanCalls: [] as number[],
  keyReply: null as null | object,
}));

vi.mock("../api/db", () => {
  const answer = (over: object = {}) => ({ columns: [], rows: [], cut: [], truncated: false, affected: null, elapsedMs: 1, notices: [], error: null, read: true, tx: "none", backslashEscapes: false, ...over });
  return {
    dbLocalList: vi.fn(async () => []),
    dbSaveLocal: vi.fn(async (list: unknown) => {
      if (env.saveError) throw env.saveError;
      env.saved.push(list);
      return list;
    }),
    setServerDatabases: vi.fn(async (...a: unknown[]) => {
      env.saved.push(a);
      return {};
    }),
    dbForgetPassword: vi.fn(async () => {}),
    dbConnect: vi.fn(async () => {
      env.connects++;
      return { opened: { connId: "c", version: "16.6", readOnly: true, prod: true, kind: "postgres", rememberFailed: false }, refused: null };
    }),
    dbQuery: vi.fn(async (_id: string, sql: string, _rows: number, writable: boolean) => {
      env.ran.push({ sql, writable });
      if (sql === env.refuse && !writable) throw "db-read-only: the statement needs read-only lifted";
      if (env.thrown !== null && sql.trim().split(/\s+/)[0]?.toUpperCase() === env.thrown) throw `db-redis-state: ${env.thrown} changes the state of this connection`;
      return answer({ ...(env.reply?.(sql) ?? {}), ...(writable ? { read: false, affected: 1 } : {}) }) as DbOutcome;
    }),
    dbApply: vi.fn(async () => ({ changed: [], failure: null })),
    dbCancel: vi.fn(async () => {}),
    dbClose: vi.fn(async () => {}),
    dbRedisDbs: vi.fn(async () => env.dbs),
    dbRedisScan: vi.fn(async (_id: string, _db: number, cursor: number) => {
      env.scanCalls.push(cursor);
      return env.scan(cursor);
    }),
    dbRedisKeyInfo: vi.fn(async (_id: string, _db: number, keys: string[]) => keys.map((name) => ({ name, kind: "hash", ttlMs: null }))),
    dbRedisKey: vi.fn(async () => env.keyReply),
  };
});

// What «Copy as» put on the clipboard and said about it (ADR 0090).
const copied = vi.hoisted(() => ({ text: [] as string[], toasts: [] as string[] }));
vi.mock("../app/clipboard", () => ({
  writeClipboard: (text: string) => {
    copied.text.push(text);
    return Promise.resolve();
  },
}));
vi.mock("../stores/toasts.svelte", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../stores/toasts.svelte")>();
  return { ...actual, notifySuccess: (message: string) => copied.toasts.push(message) };
});
import * as store from "../stores/db.svelte";
import { setLocale } from "../i18n";
import type { EditorDoc } from "../stores/workspaces.svelte";
import DbConsole from "./DbConsole.svelte";
import DbForm from "./DbForm.svelte";
import DbPanel from "./DbPanel.svelte";
import { kindOfImage, newProfile } from "./dbprofile";
import { dbViewIcon } from "./dbviews";

const profile = (over: Partial<DbProfile> = {}): DbProfile => ({ ...newProfile("postgres", "d"), name: "billing", ...over });
const server = (databases: DbProfile[]): ServerProfile =>
  ({ id: "srv", alias: "db-prod-1", host: "10.0.0.5", port: 22, username: "ops", tags: [], prod: true, databases }) as unknown as ServerProfile;

/** What the panel is given: a tab's session, not connected yet, a server's place. */
const panelProps = (over: Partial<{ sessionId: string; ready: boolean; place: string | null }> = {}) => ({
  sessionId: "v",
  ready: false,
  place: "srv",
  servers: [] as ServerProfile[],
  onOpen: vi.fn(),
  onTable: vi.fn(),
  onKey: vi.fn(),
  onConsoleSql: vi.fn(),
  onTerminal: () => {},
  ...over,
});

let n = 0;
async function consoleWith(sql: string, kind: "postgres" | "redis" = "postgres"): Promise<void> {
  const id = `view-${++n}`;
  store.attachDb(id, { sessionId: "v", place: "srv", dbId: "d", kind, view: "console" });
  await store.connectDb(id);
  await new Promise((r) => setTimeout(r, 30));
  env.ran.length = 0;
  const doc = { id, content: sql, db: { place: "srv", dbId: "d", kind, view: "console" } } as unknown as EditorDoc;
  render(DbConsole, { sessionId: "v", doc, profile: profile(), serverName: "db-prod-1", onTerminal: () => {} });
  await fireEvent.click(screen.getByTestId("db-run"));
}

beforeEach(() => {
  setLocale("en");
  env.ran.length = 0;
  env.saved.length = 0;
  env.refuse = null;
  env.saveError = null;
  env.connects = 0;
  env.reply = null;
});
afterEach(() => store.forgetDb("v"));

describe("console", () => {
  it("sends a write only after its question, and lifted for it", async () => {
    await consoleWith("UPDATE invoices SET a = 1 WHERE id = 1");
    await screen.findByText("UPDATE invoices SET a = 1 WHERE id = 1", { selector: "pre" });
    expect(env.ran).toEqual([]);
    await fireEvent.click(screen.getByRole("button", { name: "Run" }));
    await waitFor(() => expect(env.ran).toEqual([{ sql: "UPDATE invoices SET a = 1 WHERE id = 1", writable: true }]));
  });

  it("sends nothing when the answer is no", async () => {
    await consoleWith("DELETE FROM invoices");
    await screen.findByText("DELETE FROM invoices", { selector: "pre" });
    await fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await new Promise((r) => setTimeout(r, 20));
    expect(env.ran).toEqual([]);
  });

  it("asks when the backend saw a change, and only then sends it lifted", async () => {
    env.refuse = "SELECT app.archive()";
    await consoleWith("SELECT app.archive()");
    await screen.findByText("SELECT app.archive()", { selector: "pre" });
    expect(env.ran).toEqual([{ sql: "SELECT app.archive()", writable: false }]);
    await fireEvent.click(screen.getByRole("button", { name: "Run" }));
    await waitFor(() => expect(env.ran.at(-1)).toEqual({ sql: "SELECT app.archive()", writable: true }));
  });

  it("runs a read without a question and shows it ran", async () => {
    await consoleWith("SELECT 1");
    await waitFor(() => expect(env.ran).toEqual([{ sql: "SELECT 1", writable: false }]));
  });

  it("copies its answer as — the same one path the table's cell menu takes", async () => {
    copied.text.length = 0;
    copied.toasts.length = 0;
    env.reply = () => ({ columns: [{ name: "id", typeName: "int4", numeric: true, table: "1650", column: "1", key: false }], rows: [["7"]] });
    await consoleWith("SELECT id FROM invoices");
    await screen.findByText("1 rows");
    await fireEvent.click(screen.getByRole("button", { name: "Copy as" }));
    await fireEvent.click(screen.getByRole("menuitem", { name: "JSON" }));
    expect(JSON.parse(copied.text.at(-1)!)).toEqual([{ id: "7" }]);
    expect(copied.toasts.at(-1)).toBe("1 rows copied");
    // INSERT names the table the statement read.
    await fireEvent.click(screen.getByRole("button", { name: "Copy as" }));
    await fireEvent.click(screen.getByRole("menuitem", { name: "INSERT statements" }));
    expect(copied.text.at(-1)).toContain('INSERT INTO "invoices"');
  });
});

describe("redis console", () => {
  it("runs a reading command without a question, and draws neither plan nor transaction nor stop", async () => {
    await consoleWith("GET k", "redis");
    await waitFor(() => expect(env.ran).toEqual([{ sql: "GET k", writable: false }]));
    expect(screen.queryByTestId("db-plan-menu")).toBeNull();
    expect(screen.queryByTestId("db-tx")).toBeNull();
    expect(screen.queryByTestId("db-stop")).toBeNull();
  });

  it("asks before a change, and the agreed one goes lifted", async () => {
    await consoleWith("DEL k", "redis");
    await screen.findByText("DEL k", { selector: "pre" });
    expect(env.ran).toEqual([]);
    await fireEvent.click(screen.getByRole("button", { name: "Run" }));
    await waitFor(() => expect(env.ran).toEqual([{ sql: "DEL k", writable: true }]));
  });

  it("asks of an unknown command too — the window has no list of writers", async () => {
    await consoleWith("JSON.GET k", "redis");
    await screen.findByText("JSON.GET k", { selector: "pre" });
    expect(env.ran).toEqual([]);
  });

  it("asks of FLUSHDB on any server, in its own words", async () => {
    await consoleWith("FLUSHDB", "redis");
    await screen.findByText(/every key of the database is erased/);
    expect(env.ran).toEqual([]);
  });

  it("shows the refusal of a state command and sends nothing", async () => {
    env.thrown = "MULTI";
    await consoleWith("MULTI", "redis");
    // The window cannot know it of its own: it asks, the backend refuses.
    await fireEvent.click(screen.getByRole("button", { name: "Run" }));
    await screen.findByText(/changes the state of this connection/);
    expect(env.ran).toEqual([{ sql: "MULTI", writable: true }]);
  });
});

describe("form", () => {
  it("saves no database of this computer at another machine's address", async () => {
    const onclose = vi.fn();
    render(DbForm, { open: true, servers: [], initial: { place: null, profile: profile({ host: "10.0.0.9" }), editing: false }, onclose });
    await fireEvent.submit(await screen.findByTestId("db-form"));
    expect(env.saved).toEqual([]);
    expect(screen.getByText(/A database of this computer is at/)).toBeTruthy();
    await fireEvent.input(screen.getByTestId("db-form-host"), { target: { value: "127.0.0.1" } });
    await fireEvent.submit(screen.getByTestId("db-form"));
    await waitFor(() => expect(onclose).toHaveBeenCalled());
    expect(env.saved).toHaveLength(1);
  });

  it("stays open when the profile was not kept", async () => {
    env.saveError = "db-bad-profile: x";
    const onclose = vi.fn();
    render(DbForm, { open: true, servers: [], initial: { place: null, profile: profile(), editing: false }, onclose });
    await fireEvent.submit(await screen.findByTestId("db-form"));
    await new Promise((r) => setTimeout(r, 20));
    expect(onclose).not.toHaveBeenCalled();
  });
});

describe("panel", () => {
  it("lists its place's databases only — another server's are not shown — and opens a console on its own session", async () => {
    const onOpen = vi.fn();
    render(DbPanel, {
      ...panelProps(),
      servers: [server([profile({ name: "ledger" })]), { ...server([profile({ id: "other", name: "elsewhere" })]), id: "srv2", alias: "another" } as unknown as ServerProfile],
      onOpen,
    });
    const row = screen.getByText("ledger").closest('[data-testid="db-row"]') as HTMLElement;
    expect(row.textContent).toContain("RO");
    expect(screen.queryByText("elsewhere")).toBeNull();
    await fireEvent.click(row.querySelector('button[aria-label="Open console"]') as HTMLElement);
    expect(onOpen).toHaveBeenCalledWith("v", expect.objectContaining({ id: "d" }), "console");
  });

  it("opens the form it was asked for once — and only the panel of the tab that was asked", async () => {
    store.askNewDb("v", "srv", profile({ id: "new", name: "found" }));
    const mine = render(DbPanel, { ...panelProps(), servers: [server([])] });
    expect(await screen.findByTestId("db-form")).toBeTruthy();
    mine.unmount();
    render(DbPanel, { ...panelProps(), servers: [server([])] });
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByTestId("db-form")).toBeNull();
    // Another tab's panel does not take an ask meant for it.
    store.askNewDb("v2", "srv", profile({ id: "new2", name: "not mine" }));
    render(DbPanel, { ...panelProps(), servers: [server([])] });
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByTestId("db-form")).toBeNull();
    const other = render(DbPanel, { ...panelProps({ sessionId: "v2" }), servers: [server([])] });
    expect(await screen.findByTestId("db-form")).toBeTruthy();
    other.unmount();
  });

  it("reads the schema by itself once its tab is connected — tables, their columns and keys — and opens a table on double-click", async () => {
    env.reply = (sql) =>
      sql.includes("c.relkind IN")
        ? { rows: [["public", "orders", "r", "1240000"]] }
        : sql.includes("information_schema.columns")
          ? { rows: [["public", "orders", "id", "bigint", "NO"], ["public", "orders", "customer_id", "bigint", "YES"]] }
          : sql.includes("contype IN ('p', 'f')")
            ? { rows: [["public", "orders", "p", "id", "", "", "", "orders_pkey"], ["public", "orders", "f", "customer_id", "public", "customers", "id", "orders_customer_fkey"]] }
            : sql === "SELECT current_schema()"
              ? { rows: [["public"]] }
              : undefined;
    const props = { ...panelProps({ ready: true }), servers: [server([profile({ id: "auto", name: "shop" })])] };
    render(DbPanel, props);
    await fireEvent.click(screen.getByRole("button", { name: "Show or hide the schema" }));
    await fireEvent.click(await screen.findByText("public"));
    const row = (await screen.findByText("orders")).closest('[data-testid="db-table-row"]') as HTMLElement;
    expect(env.connects).toBe(1);
    expect(row.textContent).toContain("1.2 M");
    await fireEvent.click(row.querySelector('button[aria-label="Show or hide the columns"]') as HTMLElement);
    const cols = screen.getAllByTestId("db-column-row").map((r) => r.textContent?.replace(/\s+/g, " ").trim());
    expect(cols).toEqual(["id bigint", "customer_id bigint → customers · null"]);
    await fireEvent.dblClick(row);
    expect(props.onTable).toHaveBeenCalledWith("v", expect.objectContaining({ id: "auto" }), { schema: "public", name: "orders" }, "data");
    // No console was opened for it.
    expect(props.onOpen).not.toHaveBeenCalled();
  });

  it("opens no browse connection while the tab is connecting, and one once it is connected", async () => {
    const props = { ...panelProps({ ready: false }), servers: [server([profile({ id: "warming", name: "shop" })])] };
    const view = render(DbPanel, props);
    await fireEvent.click(screen.getByRole("button", { name: "Show or hide the schema" }));
    expect(await screen.findByTestId("db-tab-connecting")).toBeTruthy();
    await new Promise((r) => setTimeout(r, 20));
    expect(env.connects).toBe(0);
    await view.rerender({ ...props, ready: true });
    await waitFor(() => expect(env.connects).toBe(1));
    // Still one: the effect that opened it does not open it twice.
    await new Promise((r) => setTimeout(r, 20));
    expect(env.connects).toBe(1);
  });

  it("takes for a database its image alone, not what stands beside it", () => {
    expect(kindOfImage("registry.local:5000/library/postgres:16")).toBe("postgres");
    expect(kindOfImage("mysql/mysql-server:8.0")).toBe("mysql");
    for (const image of ["prometheuscommunity/postgres-exporter", "prom/mysqld-exporter", "postgrest/postgrest", "percona/percona-toolkit", "mysql/mysql-router"])
      expect(kindOfImage(image), image).toBeNull();
  });
});

// The keys of a Redis database in the panel's tree (ADR 0099): read by SCAN
// once the logical database is opened, grouped by prefix, a key opened as a
// document of the tab on double-click.
// The keys of a Redis database in the panel's tree (ADR 0099): read by SCAN
// once the logical database is opened, grouped by prefix, a key opened as a
// document of the tab on double-click, the walk taken again from its row.
describe("redis panel", () => {
  const redisProfile = (): DbProfile => ({ ...newProfile("redis", "cache"), name: "cache", host: "10.0.0.5", port: 6379 } as DbProfile);
  let onKey: (sessionId: string, db: DbProfile, key: string, logical: number) => void;

  function open(): void {
    env.dbs = { dbs: [{ db: 0, keys: 3, expires: 1 }, { db: 1, keys: 1, expires: 0 }], error: null };
    env.scan = (cursor) => (cursor === 0 ? { cursor: 7, keys: ["session:1", "session:2"], error: null } : { cursor: 0, keys: ["cfg:port"], error: null });
    env.scanCalls.length = 0;
    onKey = vi.fn() as unknown as typeof onKey;
    render(DbPanel, { ...panelProps({ ready: true }), servers: [server([redisProfile()])], onKey });
  }

  it("lists the logical databases, walks their keys by SCAN and groups them by prefix", async () => {
    open();
    await fireEvent.click(screen.getByRole("button", { name: "Show or hide the schema" }));
    const rows = await screen.findAllByTestId("db-redis-db");
    expect(rows[0].textContent).toContain("db0");
    expect(rows[0].textContent).toContain("keys: 3");
    expect(rows[1].textContent).toContain("db1");
    expect(rows[1].textContent).toContain("keys: 1");
    await fireEvent.click(rows[0]);
    // Two steps of the walk: both cursors asked, in order.
    await vi.waitFor(() => expect(env.scanCalls).toEqual([0, 7]));
    // A folder of two keys under one prefix, and a key without it.
    expect(screen.getByTestId("db-redis-folder").textContent).toContain("2");
    await fireEvent.click(screen.getByTestId("db-redis-folder"));
    expect(screen.getAllByTestId("db-redis-key").map((r) => (r.textContent ?? "").trim().split(/\s+/)[0])).toEqual(["1", "2", "cfg:port"]);
  });

  it("opens the key document of the tab on double-click", async () => {
    open();
    await fireEvent.click(screen.getByRole("button", { name: "Show or hide the schema" }));
    await fireEvent.click((await screen.findAllByTestId("db-redis-db"))[1]);
    const key = await screen.findByTestId("db-redis-key");
    await fireEvent.dblClick(key);
    expect(onKey).toHaveBeenCalledWith("v", expect.objectContaining({ kind: "redis" }), "cfg:port", 1);
  });

  it("walks the keys again when asked, from the start", async () => {
    open();
    await fireEvent.click(screen.getByRole("button", { name: "Show or hide the schema" }));
    await fireEvent.click((await screen.findAllByTestId("db-redis-db"))[0]);
    await screen.findAllByTestId("db-redis-key");
    env.scanCalls.length = 0;
    await fireEvent.contextMenu((await screen.findAllByTestId("db-redis-db"))[0]);
    await fireEvent.click(screen.getByRole("menuitem", { name: /Read the keys again/ }));
    await vi.waitFor(() => expect(env.scanCalls).toEqual([0, 7]));
  });
});

// The strip of views tells a connection's documents apart by their icons
// (ADR 0090): a database document carries its view's, a file stays `file`.
describe("dbViewIcon", () => {
  it("gives each database view its own icon, a file keeps its own", () => {
    expect(dbViewIcon("table")).toBe("table");
    expect(dbViewIcon("console")).toBe("database");
    expect(dbViewIcon("activity")).toBe("activity");
    expect(dbViewIcon("key")).toBe("key");
    // Five documents of one connection, five icons: no two of them share one.
    expect(new Set([dbViewIcon("table"), dbViewIcon("console"), dbViewIcon("activity"), dbViewIcon("key"), "file"])).toHaveLength(5);
  });
});
