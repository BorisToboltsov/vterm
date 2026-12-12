<script lang="ts">
  // The Databases panel (ADR 0080, 0081; a panel of the tab since ADR 0097):
  // the databases of one place — the server of this tab, or this computer for
  // a local one — each with its schema, read by itself on the database's
  // browse connection once the tab is connected, never by opening anything.
  // Its questions, its form and the password stand beside the panel's root,
  // never inside its container (`panelcontainer.guard`).
  import { tooltip } from "../actions/tooltip";
  import { isProdServer } from "../ai/aiexec";
  import { t } from "../i18n";
  import { untrack } from "svelte";
  import { writeClipboard } from "../app/clipboard";
  import {
    browseDoc,
    browseId,
    browseWork,
    catalogOf,
    closeBrowse,
    connectDb,
    countRows,
    dbAsk,
    exactCount,
    forgetKeys,
    forgetKeyInfos,
    keyInfoOf,
    redisKeysOf,
    keyspaceOf,
    loadLocalDbs,
    localDbs,
    openBrowse,
    openDocOf,
    profilesOf,
    redisKeyCommand,
    redisKeyInfos,
    REDIS_KEY_CAP,
    saveDbProfiles,
    scanRedisKeys,
    loadCatalog,
    tookDbAsk,
  } from "../stores/db.svelte";
  import { notifyError } from "../stores/toasts.svelte";
  import { dbFailure } from "./dberror";
  import type { DbProfile, ServerProfile } from "../types";
  import ConfirmDialog from "../ui/ConfirmDialog.svelte";
  import ContextMenu from "../ui/ContextMenu.svelte";
  import type { OpenMenu } from "../ui/ctxmenu";
  import EmptyState from "../ui/EmptyState.svelte";
  import FilterField from "../ui/FilterField.svelte";
  import Icon from "../ui/Icon.svelte";
  import Modal from "../ui/Modal.svelte";
  import { firstRowsSql, schemasOf, type CatTable, type Catalog } from "./dbcatalog";
  import { KEY_STEP, keyLabel, redisTree, shownKeys, ttlText, type RedisTree, type TtlUnits } from "./rediskeys";
  import { keyRead, quoteRedis } from "./redisedit";
  import { failureText } from "./dberror";
  import DbForm from "./DbForm.svelte";
  import DbStatus from "./DbStatus.svelte";
  import { newProfile, profileAddress, profileTitle } from "./dbprofile";
  import { fkOfColumn, keysOf, rowsText, type TableRef } from "./dbtable";

  let {
    sessionId,
    ready,
    place,
    servers,
    onOpen,
    onTable,
    onKey,
    onConsoleSql,
    onTerminal,
  }: {
    /** The tab this panel works on — its place is the one place shown. */
    sessionId: string;
    /** The tab's session is connected: the browse connections may open. */
    ready: boolean;
    /** The tab's place: the server's id, or null — this computer (a local tab). */
    place: string | null;
    servers: ServerProfile[];
    /** Open a database's console or its activity, in this tab. */
    onOpen: (sessionId: string, db: DbProfile, view: "console" | "activity") => void;
    /** Open a table of a database, on one of its views. */
    onTable: (sessionId: string, db: DbProfile, table: TableRef, tab: "data" | "structure") => void;
    /** Open a Redis key of a database, of its logical database. */
    onKey: (sessionId: string, db: DbProfile, key: string, logical: number) => void;
    /** Put a statement into the database's console. */
    onConsoleSql: (sessionId: string, db: DbProfile, sql: string) => void;
    /** The user's own client for it, typed into the tab's terminal. */
    onTerminal: (sessionId: string, db: DbProfile) => void;
  } = $props();

  /** The rows of a schema drawn before "more": a schema may hold thousands. */
  const STEP = 500;
  let filter = $state("");
  let drawn = $state<Record<string, number>>({});
  let open = $state<Record<string, boolean>>({});
  let menu = $state<OpenMenu | null>(null);
  let form = $state<{ place: string | null; profile: DbProfile; editing: boolean } | null>(null);
  let deleting = $state<{ place: string | null; db: DbProfile } | null>(null);
  let disconnecting = $state<{ sessionId: string; db: DbProfile } | null>(null);
  let password = $state<{ browse: string; db: DbProfile } | null>(null);
  let counting = $state<Record<string, boolean>>({});
  // A key asked about from its row in the tree (ADR 0099): the command runs on
  // the tab's browse connection.
  let keyAct = $state<{ browse: string; logical: number; name: string; act: "ttl" | "rename" | "delete" } | null>(null);
  let keyTtlAmount = $state("1");
  let keyTtlUnit = $state<"sec" | "min" | "hour" | "day">("hour");
  let keyTtlNone = $state(false);
  let keyNewName = $state("");
  let lifting = $state<{ browse: string; command: string } | null>(null);

  $effect(() => {
    if (place === null) void loadLocalDbs();
  });

  // An open database reads its schema by itself once the tab is connected —
  // once: a connection disconnected or failed opens again only when asked.
  // While the tab is still connecting, an open row does nothing; the effect
  // runs again when it becomes ready and opens the connection then.
  $effect(() => {
    if (!ready) return;
    for (const db of dbs) {
      if (!open[key(db.id)]) continue;
      untrack(() => browseDoc(sessionId, db.id) ?? openBrowse(sessionId, place, db.id, db.kind));
    }
  });

  // The password was taken: its window goes.
  $effect(() => {
    const p = password;
    if (p && browseDoc(...splitBrowse(p.browse))?.status === "ready") untrack(() => (password = null));
  });

  /** A browse connection's id back to its tab and database. */
  function splitBrowse(id: string): [string, string] {
    const rest = id.slice("browse:".length);
    const at = rest.lastIndexOf(":");
    return [rest.slice(0, at), rest.slice(at + 1)];
  }

  // A new connection asked for from outside the panel (⌘K, a container of the
  // Docker panel) — this tab's panel takes it, another tab's does not.
  $effect(() => {
    if (dbAsk.seq === 0 || dbAsk.sessionId !== sessionId) return;
    const start = dbAsk.profile;
    untrack(() => {
      tookDbAsk();
      form = { place, profile: start ? { ...start } : newProfile("postgres", crypto.randomUUID()), editing: false };
    });
  });

  const ttlUnits = $derived<TtlUnits>({ sec: t("db.redis.ttl.sec"), min: t("db.redis.ttl.min"), hour: t("db.redis.ttl.hour"), day: t("db.redis.ttl.day") });

  // An open logical database of an open Redis profile reads its keys by itself
  // (ADR 0099): once — a walk that reached its end stays ended, one cut by a
  // failure goes on only from its row or «Read the keys again».
  $effect(() => {
    if (!ready) return;
    for (const db of dbs) {
      if (db.kind !== "redis" || !open[key(db.id)]) continue;
      const id = browseId(sessionId, db.id);
      for (const rdb of keyspaceOf(id).dbs) {
        if (!open[`${key(db.id)}#db${rdb.db}`]) continue;
        untrack(() => void scanRedisKeys(id, rdb.db, false));
      }
    }
  });

  // The types and TTLs of the keys the tree shows: read lazily, in batches, cached by name.
  $effect(() => {
    if (!ready) return;
    for (const db of dbs) {
      if (db.kind !== "redis" || !open[key(db.id)]) continue;
      const id = browseId(sessionId, db.id);
      for (const rdb of keyspaceOf(id).dbs) {
        const bk = `${key(db.id)}#db${rdb.db}`;
        if (!open[bk]) continue;
        const q = filter.trim().toLowerCase();
        const idx = redisKeysOf(id, rdb.db);
        if (idx.names.length === 0) continue;
        const names = (q ? idx.names.filter((n) => n.toLowerCase().includes(q)) : idx.names).slice(0, KEY_STEP * 4);
        const tree = redisTree(names);
        const shown = shownKeys(tree, () => KEY_STEP, (prefix) => open[`${bk}:${prefix}`]);
        if (shown.length > 0) untrack(() => void redisKeyInfos(id, rdb.db, shown));
      }
    }
  });

  const key = (id: string) => `${place ?? "local"}/${id}`;
  const matches = (db: DbProfile) => {
    const q = filter.trim().toLowerCase();
    return !q || [db.name, db.database, db.host, db.user].some((v) => v.toLowerCase().includes(q));
  };

  /** The one place this panel shows: the tab's server, or this computer. */
  const server = $derived(place === null ? null : servers.find((s) => s.id === place) ?? null);
  const all = $derived(place === null ? localDbs() : server?.databases ?? []);
  const dbs = $derived(all.filter(matches));
  const label = $derived(place === null ? t("db.here") : server?.alias ?? place);
  const prod = $derived(place !== null && server !== null && isProdServer(server));

  function add() {
    form = { place, profile: newProfile("postgres", crypto.randomUUID()), editing: false };
  }

  function dbMenu(e: MouseEvent, db: DbProfile) {
    e.preventDefault();
    const sid = sessionId;
    const browsing = browseDoc(sid, db.id);
    menu = {
      x: e.clientX,
      y: e.clientY,
      items: [
        { icon: "code", label: t("db.panel.console"), onSelect: () => onOpen(sid, db, "console") },
        // A Redis server's overview (ADR 0100) is the activity view of its own.
        ...(db.kind === "redis"
          ? [{ icon: "activity" as const, label: t("db.panel.overview"), onSelect: () => onOpen(sid, db, "activity") }]
          : [{ icon: "activity" as const, label: t("db.panel.activity"), onSelect: () => onOpen(sid, db, "activity") }]),
        { icon: "terminal", label: t("db.openClient"), onSelect: () => onTerminal(sid, db) },
        ...(browsing
          ? [{ icon: "plug" as const, label: t("db.panel.disconnect"), onSelect: () => disconnectBrowse(sid, db) }]
          : []),
        { kind: "separator" },
        { icon: "pencil", label: t("db.panel.edit"), onSelect: () => (form = { place, profile: { ...db }, editing: true }) },
        { icon: "trash", label: t("db.panel.delete"), danger: true, onSelect: () => (deleting = { place, db }) },
      ],
    };
  }

  /** "Disconnect": asked first when a table of it holds work. */
  function disconnectBrowse(sessionId: string, db: DbProfile) {
    if (browseWork(sessionId, db.id)) disconnecting = { sessionId, db };
    else closeBrowse(sessionId, db.id);
  }

  function tableMenu(e: MouseEvent, db: DbProfile, tb: CatTable) {
    e.preventDefault();
    const ref = { schema: tb.schema, name: tb.name };
    const k = `${key(db.id)}#${tb.schema}.${tb.name}`;
    menu = {
      x: e.clientX,
      y: e.clientY,
      items: [
        { icon: "table", label: t("db.panel.openData"), hint: t("db.panel.openDataHint"), onSelect: () => onTable(sessionId, db, ref, "data") },
        { icon: "listCheck", label: t("db.panel.structure"), onSelect: () => onTable(sessionId, db, ref, "structure") },
        { icon: "code", label: t("db.panel.toConsole"), onSelect: () => onConsoleSql(sessionId, db, `${firstRowsSql(db.kind, ref)};`) },
        {
          icon: "hash",
          label: t("db.panel.countRows"),
          disabled: !browseDoc(sessionId, db.id)?.conn || counting[k],
          onSelect: () => {
            counting[k] = true;
            void countRows(browseId(sessionId, db.id), ref).finally(() => (counting[k] = false));
          },
        },
        { kind: "separator" },
        { icon: "copy", label: t("db.panel.copyName"), onSelect: () => void writeClipboard(`${tb.schema}.${tb.name}`) },
      ],
    };
  }

  /** A logical database's row menu: the one thing it offers is to walk its keys again. */
  function redisDbMenu(e: MouseEvent, id: string, logical: number) {
    e.preventDefault();
    menu = {
      x: e.clientX,
      y: e.clientY,
      items: [{ icon: "refresh", label: t("db.redis.rescan"), hint: t("db.redis.rescanHint"), onSelect: () => void scanRedisKeys(id, logical, true) }],
    };
  }

  /** A key's row menu (ADR 0099): its document, its expiry, its name, its deletion. */
  function redisKeyMenu(e: MouseEvent, db: DbProfile, id: string, logical: number, name: string) {
    e.preventDefault();
    const sid = sessionId;
    menu = {
      x: e.clientX,
      y: e.clientY,
      items: [
        { icon: "key", label: t("db.redis.openKey"), hint: t("db.redis.openKeyTip"), onSelect: () => onKey(sid, db, name, logical) },
        { icon: "clock", label: t("db.key.expiry"), onSelect: () => openKeyAct(id, logical, name, "ttl") },
        { icon: "pencil", label: t("db.key.rename"), onSelect: () => openKeyAct(id, logical, name, "rename") },
        { icon: "trash", label: t("db.key.delete"), danger: true, onSelect: () => openKeyAct(id, logical, name, "delete") },
        { kind: "separator" },
        { icon: "copy", label: t("db.redis.copyName"), onSelect: () => void writeClipboard(name) },
        { icon: "code", label: t("db.redis.toConsole"), onSelect: () => onConsoleSql(sid, db, keyRead(keyInfoOf(id, logical, name)?.kind ?? "string", name)) },
      ],
    };
  }

  function openKeyAct(browse: string, logical: number, name: string, act: "ttl" | "rename" | "delete") {
    keyTtlAmount = "1";
    keyTtlUnit = "hour";
    keyTtlNone = keyInfoOf(browse, logical, name)?.ttlMs === null;
    keyNewName = "";
    keyAct = { browse, logical, name, act };
  }

  /** One command over a key from the tree: on the tab's browse connection, a
   *  read-only refusal comes back as the question to lift it. */
  async function runKeyCommand(browse: string, command: string, writable = false): Promise<boolean> {
    const answer = await redisKeyCommand(browse, command, writable);
    if (answer === "readOnly" && !writable) {
      lifting = { browse, command };
      return false;
    }
    return answer !== null;
  }

  async function applyKeyAct() {
    const a = keyAct;
    if (!a) return;
    const quoted = quoteRedis(a.name);
    if (a.act === "delete") {
      keyAct = null;
      if (await runKeyCommand(a.browse, `DEL ${quoted}`)) forgetKeys(a.browse, a.logical, [a.name]);
      return;
    }
    if (a.act === "rename") {
      const to = keyNewName.trim();
      if (!to || to === a.name) return;
      keyAct = null;
      if (await runKeyCommand(a.browse, `RENAMENX ${quoted} ${quoteRedis(to)}`)) forgetKeys(a.browse, a.logical, [], [{ from: a.name, to }]);
      return;
    }
    const n = Number(keyTtlAmount.trim());
    if (keyTtlNone) {
      keyAct = null;
      if (await runKeyCommand(a.browse, `PERSIST ${quoted}`)) forgetKeyInfos(a.browse, a.logical, [a.name]);
    } else if (Number.isFinite(n) && n > 0) {
      keyAct = null;
      const seconds = Math.round(n * { sec: 1, min: 60, hour: 3600, day: 86400 }[keyTtlUnit]);
      if (await runKeyCommand(a.browse, `EXPIRE ${quoted} ${seconds}`)) forgetKeyInfos(a.browse, a.logical, [a.name]);
    }
  }

  async function remove() {
    const d = deleting;
    deleting = null;
    if (!d) return;
    try {
      await saveDbProfiles(
        d.place,
        profilesOf(d.place, servers).filter((x) => x.id !== d.db.id),
      );
    } catch (e) {
      notifyError(t("db.form.saveFailed", { error: failureText(dbFailure(e)) }), { source: "db" });
    }
  }

  const tableIcon = (tb: CatTable) => (tb.kind === "view" || tb.kind === "matview" ? "eye" : "table");
  const keyIcon = (kind: string | undefined) =>
    kind === "hash" ? "hash" : kind === "list" ? "listCheck" : kind === "set" ? "circle" : kind === "zset" ? "tag" : kind === "stream" ? "broadcast" : kind === "string" ? "code" : "key";
</script>

{#snippet columns(c: Catalog, tb: CatTable)}
  {@const keys = keysOf(c, { schema: tb.schema, name: tb.name })}
  {#each c.columns[`${tb.schema}.${tb.name}`] ?? [] as col (col.name)}
    {@const fk = fkOfColumn(keys, col.name)}
    <div class="flex items-center gap-1.5 py-0.5 pl-[4.5rem] pr-2 text-xs" data-testid="db-column-row">
      {#if keys.primary.includes(col.name)}
        <Icon name="key" size={11} class="shrink-0 text-warn" />
      {:else if fk}
        <Icon name="arrowRight" size={11} class="shrink-0 text-accent" />
      {:else}
        <Icon name="circle" size={6} class="mx-[2.5px] shrink-0 text-muted" />
      {/if}
      <span class="min-w-0 truncate text-text">{col.name}</span>
      <span class="ml-auto min-w-0 truncate text-caption text-muted">{col.type.toLowerCase()}{fk ? ` → ${fk.ref.name}` : ""}{col.nullable ? " · null" : ""}</span>
    </div>
  {/each}
{/snippet}

{#snippet schema(db: DbProfile)}
  {@const sid = sessionId}
  {@const browse = ready ? browseDoc(sid, db.id) : null}
  {@const docId = openDocOf(sid, place, db.id)}
  {@const cat = catalogOf(place, db.id)}
  {#if !cat?.catalog}
    {#if !ready}
      <div class="flex items-center gap-2 py-1 pl-8 pr-2 text-meta text-muted" data-testid="db-tab-connecting">
        <Icon name="loader" size={12} class="animate-spin" />
        <span class="min-w-0 flex-1">{t("db.panel.connecting")}</span>
      </div>
    {:else if browse?.status === "password"}
      <div class="flex items-center gap-2 py-1 pl-8 pr-2 text-meta text-muted" data-testid="db-needs-password">
        <Icon name="lock" size={12} class="shrink-0 text-warn" />
        <span class="min-w-0 flex-1">{t("db.panel.needsPassword")}</span>
        <button type="button" class="shrink-0 text-accent hover:underline" onclick={() => (password = { browse: browseId(sid, db.id), db })}>{t("db.panel.enterPassword")}</button>
      </div>
    {:else if browse && (browse.status === "failed" || browse.status === "closed")}
      <div class="flex items-center gap-2 py-1 pl-8 pr-2 text-meta" data-testid="db-browse-failed">
        <span class="min-w-0 flex-1 {browse.status === 'closed' ? 'text-warn' : 'text-bad'}">{browse.failure ? failureText(browse.failure) : t("db.err.closed")}</span>
        <button type="button" class="shrink-0 text-accent hover:underline" onclick={() => void connectDb(browseId(sid, db.id))}>{t("db.panel.retry")}</button>
      </div>
    {:else if cat?.error}
      <div class="py-1 pl-8 pr-2 text-meta text-bad">{cat.error}</div>
    {:else}
      <div class="flex items-center gap-2 py-1 pl-8 text-meta text-muted">
        <Icon name="loader" size={12} class="animate-spin" />{browse?.conn ? t("db.panel.reading") : t("db.panel.connecting")}
      </div>
    {/if}
  {:else}
    {@const c = cat.catalog}
    {#each schemasOf(c) as sch (sch)}
      {@const k = `${key(db.id)}#${sch}`}
      {@const tables = c.tables.filter((x) => x.schema === sch)}
      {@const most = drawn[k] ?? STEP}
      {@const routines = c.routines.filter((x) => x.schema === sch)}
      <button type="button" class="flex w-full items-center gap-1 py-0.5 pl-7 pr-2 text-left text-xs hover:bg-edge/40" onclick={() => (open[k] = !open[k])}>
        <Icon name={open[k] ? "chevronDown" : "chevronRight"} size={11} class="text-muted" />
        <Icon name="folder" size={12} class="text-muted" />
        <span class="min-w-0 flex-1 truncate text-text">{sch}</span>
        <span class="text-caption text-muted">{tables.length}</span>
      </button>
      {#if open[k]}
        {#each tables.slice(0, most) as tb (tb.name)}
          {@const tk = `${k}.${tb.name}`}
          {@const counted = exactCount(place, db.id, { schema: tb.schema, name: tb.name })}
          <div
            class="group flex w-full items-center gap-1 py-0.5 pl-10 pr-2 text-left text-xs hover:bg-edge/40"
            ondblclick={() => onTable(sessionId, db, { schema: tb.schema, name: tb.name }, "data")}
            oncontextmenu={(e) => tableMenu(e, db, tb)}
            role="treeitem"
            aria-selected="false"
            aria-expanded={!!open[tk]}
            tabindex="-1"
            use:tooltip={t("db.panel.openDataTip")}
            data-testid="db-table-row"
          >
            <button type="button" class="rounded p-0.5 text-muted hover:text-text" aria-label={t("db.panel.toggleTable")} onclick={() => (open[tk] = !open[tk])} ondblclick={(e) => e.stopPropagation()}>
              <Icon name={open[tk] ? "chevronDown" : "chevronRight"} size={11} />
            </button>
            <Icon name={tableIcon(tb)} size={12} class="shrink-0 text-muted" />
            <span class="min-w-0 flex-1 truncate text-text">{tb.name}</span>
            {#if counting[`${key(db.id)}#${tb.schema}.${tb.name}`]}
              <Icon name="loader" size={11} class="animate-spin text-muted" />
            {:else if counted !== null}
              <span class="text-caption text-text" use:tooltip={t("db.panel.exact")}>{counted.toLocaleString()}</span>
            {:else}
              <span class="text-caption text-muted" use:tooltip={t("db.panel.estimate")}>{rowsText(tb.rows)}</span>
            {/if}
            <button
              type="button"
              class="invisible rounded p-0.5 text-muted hover:text-accent group-hover:visible"
              aria-label={t("db.panel.more")}
              onclick={(e) => tableMenu(e, db, tb)}
              ondblclick={(e) => e.stopPropagation()}
            >
              <Icon name="dots" size={12} />
            </button>
          </div>
          {#if open[tk]}{@render columns(c, tb)}{/if}
        {/each}
        {#each routines.slice(0, most) as r, i (i)}
          <div class="flex items-center gap-1.5 py-0.5 pl-14 pr-2 text-xs">
            <Icon name="braces" size={12} class="text-muted" />
            <span class="min-w-0 flex-1 truncate text-muted">{r.name}({r.args})</span>
          </div>
        {/each}
        {#if tables.length > most || routines.length > most}
          <button type="button" class="py-0.5 pl-12 text-meta text-accent hover:underline" onclick={() => (drawn[k] = most + STEP)}>
            {t("db.panel.showMore", { n: Math.max(tables.length, routines.length) - most })}
          </button>
        {/if}
      {/if}
    {/each}
    {#if c.cut}<p class="py-0.5 pl-8 pr-2 text-meta text-warn">{t("db.panel.catalogCut")}</p>{/if}
    {#if docId}
      <button type="button" class="py-0.5 pl-8 text-meta text-muted hover:text-text" onclick={() => void loadCatalog(place, db.id, docId)}>{t("db.panel.reread")}</button>
    {:else if ready && !browse}
      <button type="button" class="py-0.5 pl-8 text-meta text-muted hover:text-text" onclick={() => openBrowse(sid, place, db.id, db.kind)}>{t("db.panel.reread")}</button>
    {/if}
  {/if}
{/snippet}

{#snippet keytree(db: DbProfile, id: string, logical: number, tree: RedisTree, prefix: string, depth: number)}
  {@const bk = `${key(db.id)}#db${logical}`}
  {@const fk = `${bk}:${prefix}`}
  {@const most = drawn[fk] ?? KEY_STEP}
  {#each tree.folders as f (f.prefix)}
    <button
      type="button"
      class="group flex w-full items-center gap-1 py-0.5 pr-2 text-left text-xs hover:bg-edge/40"
      style="padding-left: {(2.5 + depth * 0.75).toFixed(2)}rem"
      onclick={() => (open[fk] = !open[fk])}
      data-testid="db-redis-folder"
    >
      <Icon name={open[fk] ? "chevronDown" : "chevronRight"} size={11} class="shrink-0 text-muted" />
      <Icon name="folder" size={12} class="shrink-0 text-muted" />
      <span class="min-w-0 flex-1 truncate text-text">{keyLabel(f.prefix, prefix)}</span>
      <span class="shrink-0 text-caption text-muted">{f.total.toLocaleString()}</span>
    </button>
    {#if open[fk]}{@render keytree(db, id, logical, f.tree, f.prefix, depth + 1)}{/if}
  {/each}
  {#each tree.keys.slice(0, most) as k (k.name)}
    {@render keyrow(db, id, logical, k.name, prefix, depth)}
  {/each}
  {#if tree.keys.length > most}
    <button type="button" class="py-0.5 pr-2 text-meta text-accent hover:underline" style="padding-left: {(3.25 + depth * 0.75).toFixed(2)}rem" onclick={() => (drawn[fk] = most + KEY_STEP)}>
      {t("db.panel.showMore", { n: tree.keys.length - most })}
    </button>
  {/if}
{/snippet}

{#snippet keyrow(db: DbProfile, id: string, logical: number, name: string, prefix: string, depth: number)}
  {@const info = keyInfoOf(id, logical, name)}
  <div
    class="group flex w-full items-center gap-1 py-0.5 pr-2 text-left text-xs hover:bg-edge/40"
    style="padding-left: {(3.25 + depth * 0.75).toFixed(2)}rem"
    ondblclick={() => onKey(sessionId, db, name, logical)}
    oncontextmenu={(e) => redisKeyMenu(e, db, id, logical, name)}
    role="treeitem"
    aria-selected="false"
    tabindex="-1"
    use:tooltip={name}
    data-testid="db-redis-key"
  >
    <Icon name={keyIcon(info?.kind)} size={12} class="shrink-0 text-muted" />
    <span class="min-w-0 flex-1 truncate text-text">{keyLabel(name, prefix)}</span>
    {#if info && info.kind !== "none"}<span class="shrink-0 text-caption text-muted">{info.kind}</span>{/if}
    {#if info}<span class="shrink-0 text-caption text-muted" use:tooltip={info.ttlMs === null ? t("db.key.noExpiry") : t("db.key.expires", { ttl: ttlText(info.ttlMs, ttlUnits) })}>{ttlText(info.ttlMs, ttlUnits)}</span>{/if}
    <button
      type="button"
      class="invisible rounded p-0.5 text-muted hover:text-accent group-hover:visible"
      aria-label={t("db.panel.more")}
      onclick={(e) => redisKeyMenu(e, db, id, logical, name)}
      ondblclick={(e) => e.stopPropagation()}
    >
      <Icon name="dots" size={12} />
    </button>
  </div>
{/snippet}

{#snippet rediskeys(db: DbProfile)}
  {@const sid = sessionId}
  {@const browse = ready ? browseDoc(sid, db.id) : null}
  {#if !ready}
    <div class="flex items-center gap-2 py-1 pl-8 pr-2 text-meta text-muted" data-testid="db-tab-connecting">
      <Icon name="loader" size={12} class="animate-spin" />
      <span class="min-w-0 flex-1">{t("db.panel.connecting")}</span>
    </div>
  {:else if browse?.status === "password"}
    <div class="flex items-center gap-2 py-1 pl-8 pr-2 text-meta text-muted" data-testid="db-needs-password">
      <Icon name="lock" size={12} class="shrink-0 text-warn" />
      <span class="min-w-0 flex-1">{t("db.panel.needsPassword")}</span>
      <button type="button" class="shrink-0 text-accent hover:underline" onclick={() => (password = { browse: browseId(sid, db.id), db })}>{t("db.panel.enterPassword")}</button>
    </div>
  {:else if browse && (browse.status === "failed" || browse.status === "closed")}
    <div class="flex items-center gap-2 py-1 pl-8 pr-2 text-meta" data-testid="db-browse-failed">
      <span class="min-w-0 flex-1 {browse.status === 'closed' ? 'text-warn' : 'text-bad'}">{browse.failure ? failureText(browse.failure) : t("db.err.closed")}</span>
      <button type="button" class="shrink-0 text-accent hover:underline" onclick={() => void connectDb(browseId(sid, db.id))}>{t("db.panel.retry")}</button>
    </div>
  {:else}
    {@const id = browseId(sid, db.id)}
    {@const space = keyspaceOf(id)}
    {#if space.error}
      <div class="py-1 pl-8 pr-2 text-meta text-bad">{space.error}</div>
    {:else if space.loading && space.dbs.length === 0}
      <div class="flex items-center gap-2 py-1 pl-8 text-meta text-muted"><Icon name="loader" size={12} class="animate-spin" />{t("db.panel.reading")}</div>
    {:else if space.dbs.length === 0}
      <p class="py-1 pl-8 pr-2 text-meta text-muted">{t("db.redis.noKeys")}</p>
    {:else}
      {#each space.dbs as rdb (rdb.db)}
        {@const bk = `${key(db.id)}#db${rdb.db}`}
        {@const idx = redisKeysOf(id, rdb.db)}
        <button
          type="button"
          class="flex w-full items-center gap-1 py-0.5 pl-7 pr-2 text-left text-xs hover:bg-edge/40"
          onclick={() => (open[bk] = !open[bk])}
          oncontextmenu={(e) => redisDbMenu(e, id, rdb.db)}
          data-testid="db-redis-db"
        >
          <Icon name={open[bk] ? "chevronDown" : "chevronRight"} size={11} class="text-muted" />
          <Icon name="database" size={12} class="text-muted" />
          <span class="min-w-0 flex-1 truncate text-text">db{rdb.db}</span>
          <span class="shrink-0 text-caption text-muted" use:tooltip={t("db.redis.rescan")}>{t("db.redis.keysCount", { n: rdb.keys.toLocaleString() })}</span>
        </button>
        {#if open[bk]}
          {#if idx.scanning}
            <div class="flex items-center gap-2 py-0.5 pl-10 pr-2 text-meta text-muted" data-testid="db-redis-scanning">
              <Icon name="loader" size={11} class="animate-spin" />
              {t("db.redis.scanReading", { n: idx.count.toLocaleString() })}
            </div>
          {:else if idx.error}
            <div class="flex items-center gap-2 py-0.5 pl-10 pr-2 text-meta text-bad" data-testid="db-redis-scan-error">
              <span class="min-w-0 flex-1 truncate" use:tooltip={idx.error}>{idx.error}</span>
              <button type="button" class="shrink-0 text-accent hover:underline" onclick={() => void scanRedisKeys(id, rdb.db, false)}>{t("db.panel.retry")}</button>
            </div>
          {:else if idx.capped}
            <p class="py-0.5 pl-10 pr-2 text-meta text-warn" data-testid="db-redis-capped">{t("db.redis.capped", { n: REDIS_KEY_CAP.toLocaleString() })}</p>
          {:else if idx.names.length === 0}
            <p class="py-0.5 pl-10 pr-2 text-meta text-muted">{t("db.redis.noKeys")}</p>
          {:else}
            {@const q = filter.trim().toLowerCase()}
            {@const names = q ? idx.names.filter((n) => n.toLowerCase().includes(q)) : idx.names}
            {#if names.length === 0}
              <p class="py-0.5 pl-10 pr-2 text-meta text-muted">{t("db.panel.noMatch")}</p>
            {:else}
              {@render keytree(db, id, rdb.db, redisTree(names), "", 0)}
            {/if}
          {/if}
          {#if idx.names.length > 0 || idx.error}
            <button type="button" class="py-0.5 pl-10 pr-2 text-meta text-muted hover:text-text" onclick={() => void scanRedisKeys(id, rdb.db, true)} data-testid="db-redis-rescan">{t("db.redis.rescan")}</button>
          {/if}
        {/if}
      {/each}
    {/if}
  {/if}
{/snippet}

<div class="flex h-full min-h-0 flex-col @container" data-testid="db-panel">
  <div class="flex shrink-0 items-center gap-1 border-b border-edge px-2 py-1">
    <FilterField bind:value={filter} placeholder={t("db.panel.filter")} class="min-w-0 flex-1" shown={null} total={null} />
    <button type="button" class="rounded p-1 text-muted hover:bg-edge hover:text-text" aria-label={t("db.panel.add")} use:tooltip={t("db.panel.add")} onclick={add} data-testid="db-add">
      <Icon name="plus" size={13} />
    </button>
  </div>
  <div class="min-h-0 flex-1 overflow-y-auto">
    {#if all.length === 0}
      <EmptyState icon="database" title={t("db.panel.emptyTitle")} hint={t("db.panel.emptyHint")}>
        <button type="button" class="mt-2 rounded border border-edge px-2.5 py-1 text-xs text-text hover:border-accent" onclick={add}>{t("db.panel.add")}</button>
      </EmptyState>
    {:else if dbs.length === 0}
      <p class="px-3 py-2 text-meta text-muted">{t("db.panel.noMatch")}</p>
    {:else}
      <div class="flex items-center gap-1.5 px-2 pb-0.5 pt-2 text-caption uppercase tracking-wider text-muted">
        <Icon name={place === null ? "osUnknown" : "server"} size={12} />
        <span class="min-w-0 truncate normal-case tracking-normal text-meta text-text">{label}</span>
        {#if prod}<span class="rounded border border-bad/50 px-1 text-bad">prod</span>{/if}
      </div>
      {#each dbs as db (db.id)}
        {@const k = key(db.id)}
        {@const live = openDocOf(sessionId, place, db.id) !== null}
        <div class="group flex items-center gap-1 px-2 py-0.5 text-xs hover:bg-edge/40" data-testid="db-row" oncontextmenu={(e) => dbMenu(e, db)} role="treeitem" aria-selected="false" tabindex="-1">
          <button type="button" class="rounded p-0.5 text-muted hover:text-text" aria-label={t("db.panel.toggle")} onclick={() => (open[k] = !open[k])}>
            <Icon name={open[k] ? "chevronDown" : "chevronRight"} size={11} />
          </button>
          <button type="button" class="flex min-w-0 flex-1 items-center gap-1.5 text-left" ondblclick={() => onOpen(sessionId, db, "console")} onclick={() => (open[k] = !open[k])}>
            {#if db.kind === "redis"}
              <Icon name="bolt" size={13} class="text-accent" />
            {:else}
              <Icon name={db.container ? "container" : "database"} size={13} class={db.kind === "postgres" ? "text-accent" : "text-warn"} />
            {/if}
            <span class="min-w-0 truncate text-text">{profileTitle(db)}</span>
            {#if prod || db.readOnly}<span class="shrink-0 rounded border border-warn/40 px-1 text-caption text-warn">RO</span>{/if}
            {#if live}<span class="h-1.5 w-1.5 shrink-0 rounded-full bg-ok" use:tooltip={t("db.panel.open")} data-testid="db-live"></span>{/if}
            <span class="hidden min-w-0 flex-1 basis-0 truncate text-right text-meta text-muted @[16rem]:inline">{profileAddress(db)}</span>
          </button>
          <button type="button" class="invisible rounded p-0.5 text-muted hover:text-accent group-hover:visible" aria-label={t("db.panel.console")} use:tooltip={t("db.panel.console")} onclick={() => onOpen(sessionId, db, "console")}>
            <Icon name="play" size={12} />
          </button>
          <button type="button" class="invisible rounded p-0.5 text-muted hover:text-accent group-hover:visible" aria-label={t("db.panel.more")} onclick={(e) => dbMenu(e, db)}>
            <Icon name="dots" size={13} />
          </button>
        </div>
        {#if open[k]}
          {#if db.kind === "redis"}{@render rediskeys(db)}{:else}{@render schema(db)}{/if}
        {/if}
      {/each}
    {/if}
  </div>
</div>

<ContextMenu {menu} onclose={() => (menu = null)} />
<Modal open={password !== null} title={password ? t("db.panel.passwordTitle", { name: profileTitle(password.db) }) : ""} width="w-[28rem]" showClose onclose={() => (password = null)}>
  {#if password}<DbStatus docId={password.browse} profile={password.db} />{/if}
</Modal>
<ConfirmDialog
  open={disconnecting !== null}
  title={t("db.panel.disconnectTitle", { name: disconnecting ? profileTitle(disconnecting.db) : "" })}
  confirmLabel={t("db.panel.disconnect")}
  danger
  onconfirm={() => {
    const d = disconnecting;
    disconnecting = null;
    if (d) closeBrowse(d.sessionId, d.db.id);
  }}
  oncancel={() => (disconnecting = null)}
>
  <p class="text-xs text-muted">{t("db.panel.disconnectBody")}</p>
</ConfirmDialog>
<Modal open={keyAct?.act === "ttl"} title={t("db.key.ttlTitle")} width="w-[26rem]" showClose onclose={() => (keyAct = null)}>
  <div class="space-y-3 p-4 pt-2 text-xs">
    <p class="text-muted">{t("db.key.ttlBody")}</p>
    <p class="truncate font-mono text-meta text-text">{keyAct?.name ?? ""}</p>
    <div class="flex items-center gap-2">
      <span class="shrink-0 text-muted">{t("db.key.ttlAmount")}</span>
      <input class="min-w-0 flex-1 rounded border border-edge bg-panel-alt px-2 py-1 font-mono text-text disabled:opacity-40" bind:value={keyTtlAmount} disabled={keyTtlNone} data-testid="db-key-ttl-amount" />
      <select class="shrink-0 rounded border border-edge bg-panel-alt px-1.5 py-1 text-text disabled:opacity-40" bind:value={keyTtlUnit} disabled={keyTtlNone} data-testid="db-key-ttl-unit">
        <option value="sec">{t("db.key.ttlUnit.sec")}</option>
        <option value="min">{t("db.key.ttlUnit.min")}</option>
        <option value="hour">{t("db.key.ttlUnit.hour")}</option>
        <option value="day">{t("db.key.ttlUnit.day")}</option>
      </select>
    </div>
    <label class="flex items-center gap-2">
      <input type="checkbox" bind:checked={keyTtlNone} data-testid="db-key-ttl-none" />
      <span>{t("db.key.ttlNone")}</span>
    </label>
    <div class="flex justify-end gap-2 pt-1">
      <button type="button" class="rounded border border-edge px-2.5 py-1 text-text hover:border-accent" onclick={() => (keyAct = null)}>{t("common.cancel")}</button>
      <button type="button" class="rounded bg-accent px-2.5 py-1 font-medium text-panel-alt hover:brightness-110" onclick={() => void applyKeyAct()} data-testid="db-key-ttl-apply">{t("common.apply")}</button>
    </div>
  </div>
</Modal>

<Modal open={keyAct?.act === "rename"} title={t("db.key.renameTitle")} width="w-[28rem]" showClose onclose={() => (keyAct = null)}>
  <div class="space-y-3 p-4 pt-2 text-xs">
    <p class="text-muted">{t("db.key.renameBody")}</p>
    <p class="truncate font-mono text-meta text-text">{keyAct?.name ?? ""}</p>
    <div class="flex items-center gap-2">
      <span class="shrink-0 text-muted">{t("db.key.renameLabel")}</span>
      <input class="min-w-0 flex-1 rounded border border-edge bg-panel-alt px-2 py-1 font-mono text-text" bind:value={keyNewName} data-testid="db-key-rename-name" />
    </div>
    <div class="flex justify-end gap-2 pt-1">
      <button type="button" class="rounded border border-edge px-2.5 py-1 text-text hover:border-accent" onclick={() => (keyAct = null)}>{t("common.cancel")}</button>
      <button type="button" class="rounded bg-accent px-2.5 py-1 font-medium text-panel-alt hover:brightness-110 disabled:opacity-40" disabled={!keyNewName.trim() || keyNewName.trim() === keyAct?.name} onclick={() => void applyKeyAct()} data-testid="db-key-rename-apply">{t("common.apply")}</button>
    </div>
  </div>
</Modal>

<ConfirmDialog
  open={keyAct?.act === "delete"}
  title={t("db.key.deleteTitle")}
  confirmLabel={t("db.key.delete")}
  danger
  onconfirm={() => void applyKeyAct()}
  oncancel={() => (keyAct = null)}
>
  <p class="break-all font-mono text-xs text-text">{keyAct?.name ?? ""}</p>
  <p class="mt-2 text-xs text-muted">{t("db.key.deleteBody")}</p>
  {#if prod}<p class="mt-2 text-xs text-danger">{t("db.ask.prod", { server: label })}</p>{/if}
</ConfirmDialog>

<ConfirmDialog
  open={lifting !== null}
  title={t("db.ask.lift", { what: lifting?.command ?? "" })}
  confirmLabel={t("db.ask.run")}
  danger
  onconfirm={() => {
    const l = lifting;
    lifting = null;
    if (l) void runKeyCommand(l.browse, l.command, true);
  }}
  oncancel={() => (lifting = null)}
>
  <pre class="overflow-auto whitespace-pre-wrap rounded bg-panel-alt p-2 font-mono text-meta text-text">{lifting?.command ?? ""}</pre>
  <p class="mt-2 text-xs text-warn">{prod ? t("db.ask.liftProdRedis") : t("db.ask.liftProfileRedis")}</p>
</ConfirmDialog>

<DbForm open={form !== null} {servers} initial={form} fixedPlace onclose={() => (form = null)} />
<ConfirmDialog
  open={deleting !== null}
  title={t("db.panel.deleteTitle", { name: deleting ? profileTitle(deleting.db) : "" })}
  confirmLabel={t("db.panel.delete")}
  onconfirm={() => void remove()}
  oncancel={() => (deleting = null)}
>
  <p class="text-xs text-muted">{t("db.panel.deleteBody")}</p>
</ConfirmDialog>
