<script lang="ts">
  // A Redis key as a document of the connection (ADR 0099): its value as the
  // grid's answer, read on the tab's browse connection and read on as the list
  // is scrolled to its end. Hash fields and a string's value alone are edited —
  // shown as the commands they become and applied one after another. Its
  // expiry, its name and its deletion are one command each, asked about before
  // it runs; the other types read only.
  import { tooltip } from "../actions/tooltip";
  import { t } from "../i18n";
  import { sizeOf } from "../diag/diag";
  import {
    KEY_VALUE_FIELD,
    applyKeyEdits,
    cancelDb,
    connectDb,
    dbDoc,
    discardKeyEdits,
    forgetKeyInfos,
    forgetKeys,
    pendingKeyCount,
    pendingKeyStatements,
    readMoreRedisKey,
    readRedisKey,
    redisKeyCommand,
    renameKeyDoc,
    setKeyEdit,
    tableConn,
  } from "../stores/db.svelte";
  import type { EditorDoc } from "../stores/workspaces.svelte";
  import type { DbProfile } from "../types";
  import ConfirmDialog from "../ui/ConfirmDialog.svelte";
  import Icon from "../ui/Icon.svelte";
  import Modal from "../ui/Modal.svelte";
  import DbResultGrid from "./DbResultGrid.svelte";
  import DbStatus from "./DbStatus.svelte";
  import { failureText } from "./dberror";
  import { keyOutcome, quoteRedis } from "./redisedit";
  import { KEY_STEP, ttlText, type TtlUnits } from "./rediskeys";

  let {
    doc,
    profile,
    serverName,
    onrename,
  }: {
    doc: EditorDoc;
    profile: DbProfile | null;
    serverName: string;
    /** The strip's title follows a rename. */
    onrename: (name: string) => void;
  } = $props();

  const d = $derived(dbDoc(doc.id));
  const key = $derived(d?.key ?? null);
  const browse = $derived(tableConn(doc.id));
  const conn = $derived(browse?.conn ?? null);
  const prod = $derived(conn?.prod ?? false);
  const readOnly = $derived(conn?.readOnly ?? false);
  const data = $derived(key?.data ?? null);
  const out = $derived(data ? keyOutcome(data) : null);
  const pending = $derived(d ? pendingKeyCount(doc.id) : 0);
  const units = $derived<TtlUnits>({ sec: t("db.redis.ttl.sec"), min: t("db.redis.ttl.min"), hour: t("db.redis.ttl.hour"), day: t("db.redis.ttl.day") });
  /** The value column: what a double click edits — a hash's fields, a string's value alone. */
  const editable = $derived(data !== null && (data.kind === "hash" || data.text !== null));
  const canEdit = $derived(editable ? (row: number, col: number) => col === (data?.kind === "hash" ? 1 : 0) : null);
  const canDelete = $derived(data?.kind === "hash" ? (row: number) => row >= 0 : null);

  let tab = $state<"value" | "info">("value");
  let showSql = $state(false);
  let applying = $state(false);
  let discarding = $state(false);
  let discardingResolve = $state<((yes: boolean) => void) | null>(null);
  let lifting = $state<{ command: string } | null>(null);
  let expiry = $state(false);
  let renaming = $state(false);
  let deleting = $state(false);
  // The dialogs' fields: they stand as typed until their dialog is answered.
  let ttlAmount = $state("1");
  let ttlUnit = $state<"sec" | "min" | "hour" | "day">("hour");
  let ttlNone = $state(false);
  let newName = $state("");

  const ttl = (ms: number | null) => ttlText(ms, units);
  const moreLeft = $derived(data?.total !== null && data?.total !== undefined ? Math.max(0, data.total - data.rows.length) : null);

  function fieldOf(row: number): string {
    return data?.rows[row]?.[0] ?? "";
  }

  function editCell(row: number, _col: number, value: string | null) {
    if (!d?.key?.data) return;
    // A string edits its value alone; a hash edits a field's value (never NULL — a field without a value is deleted, by the row's mark).
    if (d.key.data.text !== null) setKeyEdit(doc.id, KEY_VALUE_FIELD, value ?? "");
    else setKeyEdit(doc.id, fieldOf(row), value ?? "");
  }

  function more() {
    if (data?.next && !key?.loading) void readMoreRedisKey(doc.id);
  }

  /** An action that replaces the value asks first when edits stand unapplied, as closing does. */
  function mayDiscard(): Promise<boolean> {
    if (pendingKeyCount(doc.id) === 0) return Promise.resolve(true);
    return new Promise((resolve) => {
      discardingResolve = resolve;
      discarding = true;
    });
  }

  function answerDiscard(yes: boolean) {
    if (yes) discardKeyEdits(doc.id);
    discarding = false;
    discardingResolve?.(yes);
    discardingResolve = null;
  }

  /**
   * `⌘/Ctrl+Enter` applies the edits from anywhere in the document. While a
   * read runs or a question is asked — nothing, as the button is disabled then.
   */
  function docKey(e: KeyboardEvent) {
    if (e.key !== "Enter" || !(e.metaKey || e.ctrlKey)) return;
    if (!conn || key?.loading || key?.applying || pending === 0) return;
    e.preventDefault();
    applying = true;
  }

  /** Run one command over the key; a read-only refusal comes back as the question to lift it. */
  async function run(command: string, writable = false): Promise<boolean> {
    const answer = await redisKeyCommand(doc.id, command, writable);
    if (answer === "readOnly" && !writable) {
      lifting = { command };
      return false;
    }
    return answer !== null;
  }

  /** The seconds the dialog stands for: null — no expiry, undefined — not a number to run with. */
  const ttlSeconds = (): number | null | undefined => {
    if (ttlNone) return null;
    const n = Number(ttlAmount.trim());
    if (!Number.isFinite(n) || n <= 0) return undefined;
    return Math.round(n * { sec: 1, min: 60, hour: 3600, day: 86400 }[ttlUnit]);
  };

  async function applyTtl() {
    const key2 = key;
    if (!key2 || !(await mayDiscard())) return;
    const seconds = ttlSeconds();
    if (seconds === undefined) return;
    expiry = false;
    const command = seconds === null ? `PERSIST ${quoteRedis(key2.name)}` : `EXPIRE ${quoteRedis(key2.name)} ${seconds}`;
    if (await run(command)) {
      if (d?.via) forgetKeyInfos(d.via, key2.db, [key2.name]);
      void readRedisKey(doc.id);
    }
  }

  async function applyRename() {
    const key2 = key;
    if (!key2 || !(await mayDiscard())) return;
    if (!newName.trim() || newName.trim() === key2.name) return;
    renaming = false;
    const to = newName.trim();
    if (await run(`RENAMENX ${quoteRedis(key2.name)} ${quoteRedis(to)}`)) {
      if (d?.via) forgetKeys(d.via, key2.db, [], [{ from: key2.name, to }]);
      onrename(to);
      renameKeyDoc(doc.id, to);
    }
  }

  async function applyDelete() {
    const key2 = key;
    if (!key2 || !(await mayDiscard())) return;
    deleting = false;
    if (await run(`DEL ${quoteRedis(key2.name)}`)) {
      if (d?.via) forgetKeys(d.via, key2.db, [key2.name]);
      void readRedisKey(doc.id);
    }
  }
</script>

<!-- Not a query container: a `fixed` menu of the grid inside one would stand in the wrong place (panelcontainer.guard). -->
<!-- The keydown is the ⌘/Ctrl+Enter chord alone, not an interaction with the container itself. -->
<!-- svelte-ignore a11y_no_static_element_interactions -->
<div class="flex h-full min-h-0 flex-col bg-panel" onkeydown={docKey} data-testid="db-key">
  <div class="flex shrink-0 flex-wrap items-center gap-1 whitespace-nowrap border-b border-edge px-2 py-1 text-xs">
    <div class="inline-flex overflow-hidden rounded border border-edge" role="tablist">
      {#each [["value", t("db.key.value")], ["info", t("db.key.info")]] as [id, label] (id)}
        <button
          type="button"
          role="tab"
          aria-selected={tab === id}
          class="border-l border-edge px-2.5 py-0.5 first:border-l-0 {tab === id ? 'bg-accent/15 text-accent' : 'text-muted hover:bg-edge hover:text-text'}"
          onclick={() => (tab = id as typeof tab)}
          data-testid="db-key-tab-{id}">{label}</button
        >
      {/each}
    </div>
    <span class="ml-1 min-w-0 truncate font-mono text-meta text-muted">{key?.name ?? ""}</span>
    {#if pending > 0}
      <span class="flex shrink-0 items-center gap-1">
        <span class="mx-1 h-4 w-px shrink-0 bg-edge" aria-hidden="true"></span>
        <span class="flex shrink-0 items-center gap-1 text-warn" data-testid="db-key-edits-count"><Icon name="pencil" size={12} />{t("db.key.edits", { n: pending })}</span>
        <button type="button" class="rounded px-1 hover:bg-edge hover:text-text {showSql ? 'text-accent' : 'text-muted'}" onclick={() => (showSql = !showSql)} data-testid="db-key-show-sql">{t("db.key.commands")}</button>
        <button type="button" class="rounded border border-edge px-2 py-0.5 text-text hover:border-accent" onclick={() => void discardKeyEdits(doc.id)} data-testid="db-key-discard">{t("db.edit.discard")}</button
        >
        <button
          type="button"
          class="flex items-center gap-1 rounded border px-2 py-0.5 {prod || readOnly ? 'border-danger/60 text-danger' : 'border-accent/60 text-accent'} disabled:opacity-40"
          disabled={!conn || key?.loading || key?.applying}
          use:tooltip={t("db.edit.applyHint")}
          onclick={() => (applying = true)}
          data-testid="db-key-apply-edits"
        >
          <Icon name="check" size={12} />{t("db.edit.apply")} <span class="text-caption text-muted">⌘↵</span>
        </button>
      </span>
    {/if}
    {#if readOnly}
      <span class="flex items-center gap-1 rounded border border-warn/40 px-1.5 text-meta text-warn" use:tooltip={prod ? t("db.readOnlyProd") : t("db.readOnlyProfile")}>
        <Icon name="lock" size={11} />{t("db.readOnly")}
      </span>
    {/if}
    <span class="ml-auto min-w-0 flex-1 basis-16 truncate text-right text-meta text-muted">{serverName}</span>
    {#if d?.running}
      <button type="button" class="flex items-center gap-1 rounded border border-danger/50 px-2 py-0.5 text-danger" onclick={() => void cancelDb(doc.id)} data-testid="db-key-stop">
        <Icon name="stop" size={12} />{t("db.stop")}
      </button>
    {/if}
    <button
      type="button"
      class="rounded p-1 text-muted enabled:hover:bg-edge enabled:hover:text-text disabled:opacity-40"
      disabled={!conn || !!d?.running}
      aria-label={t("db.table.refresh")}
      use:tooltip={t("db.table.refresh")}
      onclick={() => void readRedisKey(doc.id)}
    >
      <Icon name="refresh" size={13} />
    </button>
  </div>

  {#if d?.via && !browse}
    <!-- Its browse connection was disconnected: the key asks to connect it again. -->
    <span class="flex shrink-0 items-center gap-2 border-b border-edge px-3 py-2 text-xs text-warn">
      <Icon name="plug" size={13} />{t("db.table.disconnected")}
      <button type="button" class="rounded bg-edge px-2 py-0.5 text-text hover:bg-accent hover:text-panel-alt" onclick={() => void connectDb(doc.id)} data-testid="db-key-reconnect">{t("db.reconnect")}</button>
    </span>
  {:else if d?.via && browse?.status !== "ready"}
    <DbStatus docId={d.via} {profile} />
  {:else if d?.failure}
    <p class="shrink-0 border-b border-edge px-3 py-1.5 text-xs text-warn">{failureText(d.failure)}</p>
  {/if}

  {#if tab === "info"}
    <div class="min-h-0 flex-1 overflow-y-auto p-3" data-testid="db-key-info">
      {#if key?.loading && !data}
        <p class="flex items-center gap-2 text-xs text-muted"><Icon name="loader" size={13} class="animate-spin" />{t("db.table.reading")}</p>
      {:else if data}
        <dl class="grid max-w-md grid-cols-[auto_1fr] items-baseline gap-x-6 gap-y-1.5 text-xs">
          <dt class="text-muted">{t("db.key.kind")}</dt>
          <dd class="font-mono text-text">{data.kind}</dd>
          <dt class="text-muted">{t("db.key.encoding")}</dt>
          <dd class="font-mono text-text">{data.encoding ?? "—"}</dd>
          <dt class="text-muted">{t("db.key.length")}</dt>
          <dd class="text-text">{data.total !== null ? data.total.toLocaleString() : "—"}</dd>
          <dt class="text-muted">{t("db.key.memory")}</dt>
          <dd class="text-text">{data.memory !== null ? sizeOf(data.memory) : "—"}</dd>
          <dt class="text-muted">{t("db.key.ttl")}</dt>
          <dd class="text-text">{data.ttlMs !== null ? ttl(data.ttlMs) : t("db.key.noExpiry")}</dd>
          <dt class="text-muted">{t("db.key.idle")}</dt>
          <dd class="text-text">{data.idleS !== null ? `${data.idleS.toLocaleString()} ${t("db.redis.ttl.sec")}` : "—"}</dd>
        </dl>
      {:else if key?.error}
        <p class="text-xs text-bad">{key.error}</p>
      {/if}
    </div>
  {:else}
    <div class="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b border-edge px-2 py-1 text-meta text-muted">
      {#if data && data.kind !== "none"}
        <span class="font-mono text-text">{data.kind}</span>
        {#if data.total !== null}<span>{t("db.key.fields", { n: data.total.toLocaleString() })}</span>{/if}
        {#if data.memory !== null}<span>{t("db.key.memory", { size: sizeOf(data.memory) })}</span>{/if}
        <span>{data.ttlMs !== null ? t("db.key.expires", { ttl: ttl(data.ttlMs) }) : t("db.key.noExpiry")}</span>
      {:else if data}
        <span class="text-warn" data-testid="db-key-gone">{t("db.key.gone")}</span>
      {/if}
      <span class="ml-auto flex shrink-0 items-center gap-1">
        <button type="button" class="rounded px-1.5 py-0.5 hover:bg-edge hover:text-text disabled:opacity-40" disabled={!conn || data?.kind === "none"} onclick={() => { ttlAmount = "1"; ttlUnit = "hour"; ttlNone = data?.ttlMs === null; expiry = true; }} data-testid="db-key-expiry">{t("db.key.expiry")}</button>
        <button type="button" class="rounded px-1.5 py-0.5 hover:bg-edge hover:text-text disabled:opacity-40" disabled={!conn || data?.kind === "none"} onclick={() => { newName = key?.name ?? ""; renaming = true; }} data-testid="db-key-rename">{t("db.key.rename")}</button>
        <button type="button" class="rounded px-1.5 py-0.5 text-danger hover:bg-danger/10 disabled:opacity-40" disabled={!conn || data?.kind === "none"} onclick={() => (deleting = true)} data-testid="db-key-delete">{t("db.key.delete")}</button>
      </span>
    </div>
    {#if data && !editable && data.kind !== "none"}
      <p class="shrink-0 border-b border-edge px-3 py-1 text-meta text-warn" data-testid="db-key-readonly-type">{t("db.key.readOnlyType", { kind: data.kind })}</p>
    {/if}
    <div class="min-h-0 flex-1">
      {#if key?.loading && !data}
        <div class="flex h-full items-center justify-center gap-2 text-xs text-muted"><Icon name="loader" size={14} class="animate-spin" />{t("db.table.reading")}</div>
      {:else if key?.error}
        <div class="p-3 text-xs text-bad" data-testid="db-error">{key.error}</div>
      {:else if data?.error}
        <div class="space-y-1 p-3 text-xs" data-testid="db-error">
          <p class="text-bad">{data.error.message}</p>
          {#if data.error.detail}<p class="text-muted">{data.error.detail}</p>{/if}
          <p class="font-mono text-meta text-muted">{data.error.code}</p>
        </div>
      {:else if out}
        <DbResultGrid
          outcome={out}
          {canEdit}
          {canDelete}
          onselect={() => {}}
          onend={more}
          onedit={editCell}
          ondelete={(row) => data && setKeyEdit(doc.id, fieldOf(row), null)}
        />
      {/if}
    </div>
    {#if showSql && pending > 0}
      <div class="max-h-40 shrink-0 overflow-auto border-t border-edge bg-panel-alt">
        <pre class="p-2 font-mono text-meta text-text" data-testid="db-key-sql">{pendingKeyStatements(doc.id).join("\n")}</pre>
      </div>
    {/if}
    {#if data && data.kind !== "none"}
      <div class="flex shrink-0 items-center gap-x-3 border-t border-edge bg-panel-alt px-2 py-1 text-meta text-muted">
        {#if key?.loading}
          <span class="flex items-center gap-1"><Icon name="loader" size={11} class="animate-spin" />{t("db.table.reading")}</span>
        {:else if data.next && (moreLeft === null || moreLeft > 0)}
          <button
            type="button"
            class="text-accent enabled:hover:underline disabled:opacity-40"
            disabled={!conn}
            use:tooltip={t("db.table.moreHint", { n: moreLeft === null ? KEY_STEP : Math.min(moreLeft, KEY_STEP) })}
            onclick={more}
            data-testid="db-key-more">{t("db.table.more", { n: moreLeft === null ? KEY_STEP : Math.min(moreLeft, KEY_STEP) })}</button
          >
        {:else if moreLeft !== null && moreLeft > 0}
          <span class="text-warn" use:tooltip={t("db.table.cappedHint")} data-testid="db-key-capped">{t("db.table.capped", { n: data.rows.length })}</span>
        {:else if data.total !== null}
          <span class="text-text">{t("db.key.fields", { n: data.total.toLocaleString() })}</span>
        {/if}
      </div>
    {/if}
  {/if}
</div>

<ConfirmDialog
  open={discarding}
  title={t("db.key.discarding", { n: pending })}
  confirmLabel={t("db.edit.discard")}
  onconfirm={() => answerDiscard(true)}
  oncancel={() => answerDiscard(false)}
>
  <p class="text-xs text-muted">{t("db.edit.dropBody")}</p>
</ConfirmDialog>

<ConfirmDialog
  open={applying}
  title={t("db.key.applyTitle", { n: pendingKeyStatements(doc.id).length })}
  confirmLabel={t("db.edit.apply")}
  danger={prod || readOnly}
  onconfirm={() => {
    applying = false;
    void applyKeyEdits(doc.id, readOnly);
  }}
  oncancel={() => (applying = false)}
>
  <pre class="max-h-40 overflow-auto whitespace-pre-wrap rounded bg-panel-alt p-2 font-mono text-meta text-text">{pendingKeyStatements(doc.id).join("\n")}</pre>
  <p class="mt-2 text-xs text-muted">{t("db.key.applyBody")}</p>
  {#if readOnly}<p class="mt-2 text-xs text-warn">{t("db.edit.readOnly")}</p>{/if}
  {#if prod}<p class="mt-2 text-xs text-danger">{t("db.ask.prod", { server: serverName })}</p>{/if}
</ConfirmDialog>

<ConfirmDialog
  open={lifting !== null}
  title={t("db.ask.lift", { what: lifting?.command ?? "" })}
  confirmLabel={t("db.ask.run")}
  danger
  onconfirm={() => {
    const l = lifting;
    lifting = null;
    if (l) void run(l.command, true);
  }}
  oncancel={() => (lifting = null)}
>
  <pre class="overflow-auto whitespace-pre-wrap rounded bg-panel-alt p-2 font-mono text-meta text-text">{lifting?.command ?? ""}</pre>
  <p class="mt-2 text-xs text-warn">{prod ? t("db.ask.liftProdRedis") : t("db.ask.liftProfileRedis")}</p>
</ConfirmDialog>

<Modal open={expiry} title={t("db.key.ttlTitle")} width="w-[26rem]" showClose onclose={() => (expiry = false)}>
  <div class="space-y-3 p-4 pt-2 text-xs">
    <p class="text-muted">{t("db.key.ttlBody")}</p>
    <div class="flex items-center gap-2">
      <span class="shrink-0 text-muted">{t("db.key.ttlAmount")}</span>
      <input class="min-w-0 flex-1 rounded border border-edge bg-panel-alt px-2 py-1 font-mono text-text disabled:opacity-40" bind:value={ttlAmount} disabled={ttlNone} data-testid="db-key-ttl-amount" />
      <select class="shrink-0 rounded border border-edge bg-panel-alt px-1.5 py-1 text-text disabled:opacity-40" bind:value={ttlUnit} disabled={ttlNone} data-testid="db-key-ttl-unit">
        <option value="sec">{t("db.key.ttlUnit.sec")}</option>
        <option value="min">{t("db.key.ttlUnit.min")}</option>
        <option value="hour">{t("db.key.ttlUnit.hour")}</option>
        <option value="day">{t("db.key.ttlUnit.day")}</option>
      </select>
    </div>
    <label class="flex items-center gap-2">
      <input type="checkbox" bind:checked={ttlNone} data-testid="db-key-ttl-none" />
      <span>{t("db.key.ttlNone")}</span>
    </label>
    <div class="flex justify-end gap-2 pt-1">
      <button type="button" class="rounded border border-edge px-2.5 py-1 text-text hover:border-accent" onclick={() => (expiry = false)}>{t("common.cancel")}</button>
      <button type="button" class="rounded bg-accent px-2.5 py-1 font-medium text-panel-alt hover:brightness-110" onclick={() => void applyTtl()} data-testid="db-key-ttl-apply">{t("common.apply")}</button>
    </div>
  </div>
</Modal>

<Modal open={renaming} title={t("db.key.renameTitle")} width="w-[28rem]" showClose onclose={() => (renaming = false)}>
  <div class="space-y-3 p-4 pt-2 text-xs">
    <p class="text-muted">{t("db.key.renameBody")}</p>
    <div class="flex items-center gap-2">
      <span class="shrink-0 text-muted">{t("db.key.renameLabel")}</span>
      <input class="min-w-0 flex-1 rounded border border-edge bg-panel-alt px-2 py-1 font-mono text-text" bind:value={newName} data-testid="db-key-rename-name" />
    </div>
    <div class="flex justify-end gap-2 pt-1">
      <button type="button" class="rounded border border-edge px-2.5 py-1 text-text hover:border-accent" onclick={() => (renaming = false)}>{t("common.cancel")}</button>
      <button type="button" class="rounded bg-accent px-2.5 py-1 font-medium text-panel-alt hover:brightness-110 disabled:opacity-40" disabled={!newName.trim() || newName.trim() === key?.name} onclick={() => void applyRename()} data-testid="db-key-rename-apply">{t("common.apply")}</button>
    </div>
  </div>
</Modal>

<ConfirmDialog
  open={deleting}
  title={t("db.key.deleteTitle")}
  confirmLabel={t("db.key.delete")}
  danger
  onconfirm={() => void applyDelete()}
  oncancel={() => (deleting = false)}
>
  <p class="text-xs text-muted">{t("db.key.deleteBody")}</p>
  {#if prod}<p class="mt-2 text-xs text-danger">{t("db.ask.prod", { server: serverName })}</p>{/if}
</ConfirmDialog>
