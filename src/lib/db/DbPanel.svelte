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
    loadLocalDbs,
    localDbs,
    openBrowse,
    openDocOf,
    profilesOf,
    saveDbProfiles,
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
        { icon: "activity", label: t("db.panel.activity"), onSelect: () => onOpen(sid, db, "activity") },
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
            <Icon name={db.container ? "container" : "database"} size={13} class={db.kind === "postgres" ? "text-accent" : "text-warn"} />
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
        {#if open[k]}{@render schema(db)}{/if}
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
