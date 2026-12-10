<script lang="ts">
  // Temporary render page: the table document as it is (the real DbResultGrid and
  // its bars) and with the proposed changes switched on. The classes are the
  // document's own (DbTableView.svelte). Deleted before the PR.
  import { tooltip } from "#lib/actions/tooltip.ts";
  import { t } from "#lib/i18n/index.ts";
  import { uiPx } from "#lib/settings/settings.svelte.ts";
  import Icon from "#lib/ui/Icon.svelte";
  import DbResultGrid from "#lib/db/DbResultGrid.svelte";
  import DbValuePanel from "#lib/db/DbValuePanel.svelte";
  import ProtoGrid from "./ProtoGrid.svelte";
  import { editCount, setCell, toggleDelete, type Edits } from "#lib/db/dbedit.ts";
  import { edits, keys, outcome } from "./data";

  let {
    real = false,
    hl = "now",
    marker = "none",
    gutter = false,
    tint = "",
    mark = "",
    apply = "bottom",
    picker = false,
    start = null,
    focusInput = true,
    extra = false,
  }: {
    /** The grid and the bars as they are in the app. */
    real?: boolean;
    hl?: "now" | "tint" | "derived";
    marker?: "none" | "corner" | "stripe";
    gutter?: boolean;
    tint?: string;
    mark?: string;
    /** Where the changes' buttons stand: the bottom bar (as now), the toolbar, a strip over the rows, a floating pill. */
    apply?: "bottom" | "toolbar" | "strip" | "float";
    picker?: boolean;
    start?: { row: number; col: number } | null;
    focusInput?: boolean;
    /** The export button in the toolbar, and the value panel following the edit. */
    extra?: boolean;
  } = $props();

  let width = $state(0);
  const wide = $derived(width >= uiPx(640));
  let cell = $state<{ row: number; col: number } | null>({ row: 0, col: 2 });
  /** The changes as the prototype's edits leave them (the app keeps them in the store). */
  let local = $state<Edits>(edits);
  const pending = $derived(editCount(local));
  const record = (what: unknown) => {
    (window as unknown as { __edits: unknown[] }).__edits ??= [];
    (window as unknown as { __edits: unknown[] }).__edits.push(what);
  };
  const canEdit = () => true;
  const canDelete = () => true;
  const marks = (col: number): "pk" | "fk" | null => (col === 0 ? "pk" : col === 4 ? "fk" : null);
  const sort = { col: 5, dir: "DESC" };

  /** The answer as the rows show it now: the value panel reads the edit too. */
  const shownOutcome = $derived.by(() => {
    const rows = outcome.rows.map((row, r) => row.map((v, c) => (local.set[r] && c in local.set[r] ? local.set[r][c] : v)));
    return { ...outcome, rows };
  });

  const editsButtons = "flex items-center gap-1";
  const applyButton = "rounded border px-2 py-0.5 border-accent/60 text-accent disabled:opacity-40";
</script>

<div class="flex h-full min-h-0 flex-col bg-panel" bind:clientWidth={width} data-testid="db-table">
  <div class="flex shrink-0 flex-wrap items-center gap-1 whitespace-nowrap border-b border-edge px-2 py-1 text-xs">
    <div class="inline-flex overflow-hidden rounded border border-edge" role="tablist">
      {#each [["data", t("db.table.data")], ["structure", t("db.table.structure")], ["ddl", "DDL"]] as [id, label] (id)}
        <button
          type="button"
          role="tab"
          aria-selected={id === "data"}
          class="border-l border-edge px-2.5 py-0.5 first:border-l-0 {id === 'data' ? 'bg-accent/15 text-accent' : 'text-muted hover:bg-edge hover:text-text'}"
        >
          {label}
        </button>
      {/each}
    </div>
    <span class="ml-1 min-w-0 truncate font-mono text-meta text-muted">public.deployments</span>

    {#if apply === "toolbar" && pending > 0}
      <!-- As PyCharm's toolbar: the changes stand by the object they are about. The group wraps as one. -->
      <span class="flex shrink-0 items-center gap-1">
        <span class="mx-1 h-4 w-px shrink-0 bg-edge" aria-hidden="true"></span>
        <span class="flex shrink-0 items-center gap-1 text-warn" data-testid="db-table-edits-count"><Icon name="pencil" size={12} />{t("db.table.edits", { n: pending })}</span>
        <button type="button" class="rounded px-1 text-muted hover:bg-edge hover:text-text" data-testid="db-table-show-sql">SQL</button>
        <button type="button" class="rounded border border-edge px-2 py-0.5 text-text hover:border-accent" data-testid="db-edit-discard">{t("db.edit.discard")}</button>
        <button type="button" class={applyButton} data-testid="db-table-apply-edits">
          <Icon name="check" size={12} />{t("db.edit.apply")} <span class="text-caption text-muted">⌘↵</span>
        </button>
      </span>
    {/if}

    <span class="ml-auto min-w-0 flex-1 basis-16 truncate text-right text-meta text-muted">vterm-prod</span>
    <button type="button" class="rounded p-1 text-muted enabled:hover:bg-edge enabled:hover:text-text disabled:opacity-40" aria-label={t("db.table.refresh")} use:tooltip={t("db.table.refresh")}>
      <Icon name="refresh" size={13} />
    </button>
    <button type="button" class="flex items-center gap-1 rounded px-1.5 py-0.5 text-muted hover:bg-edge hover:text-text" use:tooltip={t("db.table.toConsoleHint")} data-testid="db-table-console">
      <Icon name="code" size={13} />{t("db.table.toConsole")}
    </button>
  </div>

  <div class="flex shrink-0 items-center gap-2 border-b border-edge px-2 py-1 text-meta text-muted">
    <span class="shrink-0 font-mono">WHERE</span>
    <div class="min-w-0 flex-[1.4]">
      <input class="h-[1.375rem] w-full rounded border border-edge bg-panel-alt px-1 font-mono text-meta text-text outline-none placeholder:text-muted focus:border-accent" placeholder={t("db.table.wherePlaceholder")} />
    </div>
    <span class="shrink-0 font-mono">ORDER BY</span>
    <div class="min-w-0 flex-1">
      <input class="h-[1.375rem] w-full rounded border border-edge bg-panel-alt px-1 font-mono text-meta text-text outline-none placeholder:text-muted focus:border-accent" placeholder={t("db.table.orderPlaceholder")} />
    </div>
    <button type="button" class="h-[1.375rem] shrink-0 rounded border border-edge px-2 text-text enabled:hover:border-accent disabled:opacity-40" data-testid="db-table-apply">{t("db.table.applyFilter")}</button>
  </div>

  {#if apply === "strip" && pending > 0}
    <!-- A strip over the rows: it is there while there are changes, and names what they touch. -->
    <div class="flex shrink-0 flex-wrap items-center gap-2 border-b border-edge bg-panel-alt px-2 py-1 text-meta text-muted" data-testid="db-table-pending">
      <span class="flex items-center gap-1 text-warn"><Icon name="pencil" size={12} />{t("db.table.edits", { n: pending })}</span>
      <span>3 строки: 4 ячейки, 1 на удаление</span>
      <span class={["flex items-center gap-1", "ml-auto"]}>
        <button type="button" class="rounded px-1 text-muted hover:bg-edge hover:text-text">SQL</button>
        <button type="button" class="rounded border border-edge px-2 py-0.5 text-text hover:border-accent">{t("db.edit.discard")}</button>
        <button type="button" class={applyButton} data-testid="db-table-apply-edits">
          <Icon name="check" size={12} />{t("db.edit.apply")} <span class="text-caption text-muted">⌘↵</span>
        </button>
      </span>
    </div>
  {/if}

  <div class="relative flex min-h-0 flex-1">
    <div class="min-w-0 flex-1">
      {#if real}
        <DbResultGrid
          outcome={outcome}
          edits={local}
          {canEdit}
          {canDelete}
          {sort}
          {marks}
          link={(_row, col) => marks(col) === "fk"}
          onselect={(c) => (cell = c)}
          onedit={(r, c, v) => {
            record(["set", r, c, v]);
            local = setCell(local, outcome, r, c, v);
          }}
        />
      {:else}
        <ProtoGrid
          outcome={outcome}
          edits={local}
          {canEdit}
          {canDelete}
          {sort}
          {marks}
          link={(_row, col) => marks(col) === "fk"}
          {hl}
          {marker}
          {gutter}
          {tint}
          {mark}
          {picker}
          {start}
          {focusInput}
          first={{ row: 0, col: 2 }}
          onselect={(c) => (cell = c)}
          onedit={(r, c, v) => {
            record(["set", r, c, v]);
            local = setCell(local, outcome, r, c, v);
          }}
          ondelete={(r) => {
            record(["delete", r]);
            local = toggleDelete(local, r);
          }}
        />
      {/if}
    </div>
    {#if wide}
      <div class="w-64 shrink-0 border-l border-edge">
        <DbValuePanel
          outcome={extra ? shownOutcome : outcome}
          {cell}
          kind="postgres"
          {keys}
          incoming={[]}
          full={null}
          backslashEscapes={false}
          onfollow={() => {}}
          onreadAll={() => {}}
        />
      </div>
    {/if}
    {#if apply === "float" && pending > 0}
      <div class="pointer-events-none absolute inset-x-0 top-2 z-30 flex justify-end px-2">
        <div class="{editsButtons} pointer-events-auto rounded-md border border-edge bg-panel-alt px-1.5 py-1 text-xs shadow-lg" data-testid="db-table-pending">
          <span class="mr-1 flex items-center gap-1 text-warn"><Icon name="pencil" size={12} />{t("db.table.edits", { n: pending })}</span>
          <button type="button" class="rounded px-1 text-muted hover:bg-edge hover:text-text">SQL</button>
          <button type="button" class="rounded border border-edge px-2 py-0.5 text-text hover:border-accent">{t("db.edit.discard")}</button>
          <button type="button" class={applyButton} data-testid="db-table-apply-edits">
            <Icon name="check" size={12} />{t("db.edit.apply")} <span class="text-caption text-muted">⌘↵</span>
          </button>
        </div>
      </div>
    {/if}
  </div>

  <div class="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-t border-edge bg-panel-alt px-2 py-1 text-meta text-muted">
    <span class="text-text" data-testid="db-table-range">1–14</span>
    <span class="text-text">≈ 12 тыс. строк, оценка</span>
    <button type="button" class="text-accent enabled:hover:underline disabled:opacity-40">{t("db.table.count")}</button>
    {#if extra}
      <!-- With the rows it copies, as the console has it — not in the toolbar, which is full. -->
      <button type="button" class="ml-auto flex items-center gap-1 rounded px-1.5 py-0.5 text-muted hover:bg-edge hover:text-text" data-testid="db-table-export">
        <Icon name="copy" size={12} />{t("db.export")}<Icon name="chevronDown" size={11} />
      </button>
    {/if}
    {#if apply === "bottom" && pending > 0}
      <span class="ml-auto text-warn">{t("db.table.edits", { n: pending })}</span>
      <button type="button" class="rounded px-1 hover:bg-edge hover:text-text" onclick={() => {}} data-testid="db-table-show-sql">SQL</button>
      <button type="button" class="rounded border border-edge px-2 py-0.5 text-text hover:border-accent">{t("db.edit.discard")}</button>
      <button type="button" class="rounded border px-2 py-0.5 border-accent/60 text-accent disabled:opacity-40" data-testid="db-table-apply-edits">{t("db.edit.apply")}</button>
    {/if}
  </div>
</div>
