<script lang="ts">
  // Temporary render page: the real DbResultGrid with the proposed switches —
  // how an edited cell is painted, the marks of an edited row, the date picker of
  // a temporal cell. The classes are the grid's own. Deleted before the PR.
  import { tick, untrack } from "svelte";
  import Icon from "#lib/ui/Icon.svelte";
  import { nearEnd, windowRange } from "#lib/ui/virtuallist.ts";
  import { uiPx } from "#lib/settings/settings.svelte.ts";
  import type { DbOutcome } from "#lib/types";
  import type { Edits } from "#lib/db/dbedit";
  import { cellLine, columnChars } from "#lib/db/dbgrid.ts";
  import DatePicker from "./DatePicker.svelte";
  import Glyph from "./Glyph.svelte";

  /** The calendar of the picker's button: not in the registry yet. */
  const CALENDAR = '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/>';

  let {
    outcome,
    edits = null,
    canEdit = null,
    canDelete: _canDelete = null,
    onedit,
    ondelete: _ondelete,
    sort = null,
    onsort,
    marks,
    link,
    onlink,
    onselect,
    onend,
    hl = "now",
    marker = "none",
    gutter = false,
    tint = "",
    mark = "",
    picker = false,
    start = null,
    focusInput = true,
    first = null,
  }: {
    outcome: DbOutcome;
    edits?: Edits | null;
    canEdit?: ((row: number, col: number) => boolean) | null;
    canDelete?: ((row: number) => boolean) | null;
    onedit?: (row: number, col: number, value: string | null) => void;
    ondelete?: (row: number) => void;
    sort?: { col: number; dir: "ASC" | "DESC" } | null;
    onsort?: (col: number) => void;
    marks?: (col: number) => "pk" | "fk" | null;
    link?: (row: number, col: number) => boolean;
    onlink?: (row: number, col: number) => void;
    onselect?: (cell: { row: number; col: number } | null) => void;
    onend?: () => void;
    /** How an edited cell is painted: as now, a denser accent, or the theme's own tint (`tint`). */
    hl?: "now" | "tint" | "derived";
    /** A mark that does not depend on the tint: a corner of the cell, or a stripe at its left. */
    marker?: "none" | "corner" | "stripe";
    /** The number of a row with an edit is marked too. */
    gutter?: boolean;
    tint?: string;
    /** The solid colour of the marks. */
    mark?: string;
    picker?: boolean;
    /** The cell being edited when the page opens; on a temporal column its picker is open. */
    start?: { row: number; col: number } | null;
    focusInput?: boolean;
    first?: { row: number; col: number } | null;
  } = $props();

  const ROW_H = $derived(uiPx(24));
  let scrollTop = $state(0);
  let viewportH = $state(0);
  let scroller: HTMLDivElement | undefined = $state();
  let selected = $state<{ row: number; col: number } | null>(first);
  let editing = $state<{ row: number; col: number; value: string; touched: boolean; lines: boolean } | null>(null);
  /** Where the temporal cell being edited is on the page: its picker opens under it. */
  let anchor = $state<{ left: number; top: number; bottom: number } | null>(null);
  let innerH = $state(0);

  const widths = $derived(outcome.columns.map((_, c) => `calc(${columnChars(outcome, c) + 1}ch + 1.125rem)`));
  const win = $derived(windowRange(scrollTop, viewportH, ROW_H, outcome.rows.length));
  const rows = $derived(outcome.rows.slice(win.start, win.end).map((cells, i) => ({ index: win.start + i, cells })));

  const shown = (row: number, col: number): string | null => {
    const set = edits?.set[row];
    return set && col in set ? set[col] : outcome.rows[row][col];
  };
  const changed = (row: number, col: number): boolean => !!edits?.set[row] && col in edits.set[row];
  const rowChanged = (row: number): boolean => !!edits?.set[row] && !deleted(row);
  const deleted = (row: number): boolean => !!edits?.deleted.includes(row);
  const solid = $derived(mark || "var(--color-accent)");

  const changedClass = (row: number, col: number) =>
    !changed(row, col) ? "" : hl === "now" ? "bg-accent/15" : hl === "tint" ? "bg-accent/30" : "";
  const changedStyle = (row: number, col: number) =>
    !changed(row, col)
      ? ""
      : `${hl === "derived" ? `background-color:${tint};` : ""}${marker === "stripe" ? `box-shadow: inset 3px 0 0 ${solid};` : ""}`;
  const rowStyle = (row: number) => (gutter && rowChanged(row) ? `box-shadow: inset 3px 0 0 ${solid};` : "");

  const temporal = (col: number) => /^(date|time|timetz|timestamp|timestamptz|datetime)$/i.test(outcome.columns[col]?.typeName ?? "");

  $effect(() => {
    const cell = selected;
    untrack(() => onselect?.(cell ? { ...cell } : null));
  });
  $effect(() => {
    void outcome.rows.length;
    if (nearEnd(win, outcome.rows.length, viewportH, Math.ceil(viewportH / ROW_H))) untrack(() => onend?.());
  });

  async function startEdit(row: number, col: number) {
    if (!canEdit?.(row, col) || deleted(row)) return;
    const value = shown(row, col) ?? "";
    editing = { row, col, value, touched: false, lines: /[\r\n]/.test(value) };
    selected = { row, col };
    anchor = null;
    await tick();
    const box = scroller?.querySelector<HTMLInputElement | HTMLTextAreaElement>("[data-cell-input]");
    if (focusInput) {
      box?.focus({ preventScroll: true });
      box?.select();
    }
    if (picker && temporal(col)) await openPicker();
  }

  async function openPicker() {
    await tick();
    const el = scroller?.querySelector<HTMLElement>(`[data-cell="${editing?.row}:${editing?.col}"]`);
    if (!el) return;
    const r = el.getBoundingClientRect();
    anchor = { left: r.left, top: r.top, bottom: r.bottom };
  }

  function commit() {
    if (!editing) return;
    if (editing.touched) onedit?.(editing.row, editing.col, editing.value);
    editing = null;
    anchor = null;
  }

  function editKey(e: KeyboardEvent) {
    // The keys of the editor do not reach the grid's own: Enter has committed — the edit is over, not asked again.
    e.stopPropagation();
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      commit();
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      if (anchor) anchor = null;
      else editing = null;
    }
  }

  // The page opens with a cell being edited: the still of the picker.
  $effect(() => {
    if (!start) return;
    const cell = { ...start };
    untrack(() => void startEdit(cell.row, cell.col));
  });

  function onkey(e: KeyboardEvent) {
    if (editing || !selected) return;
    const { row, col } = selected;
    const move = (r: number, c: number) => {
      selected = { row: Math.max(0, Math.min(outcome.rows.length - 1, r)), col: Math.max(0, Math.min(outcome.columns.length - 1, c)) };
      e.preventDefault();
    };
    if (e.key === "ArrowDown") move(row + 1, col);
    else if (e.key === "ArrowUp") move(row - 1, col);
    else if (e.key === "ArrowRight") move(row, col + 1);
    else if (e.key === "ArrowLeft") move(row, col - 1);
    else if (e.key === "Enter" || e.key === "F2") {
      e.preventDefault();
      void startEdit(row, col);
    }
  }
</script>

<svelte:window bind:innerHeight={innerH} />

<div class="relative flex h-full min-h-0 flex-col">
  <div
    class="min-h-0 flex-1 overflow-auto font-mono text-xs outline-none [overflow-anchor:none]"
    bind:this={scroller}
    bind:clientHeight={viewportH}
    onscroll={(e) => (scrollTop = (e.currentTarget as HTMLElement).scrollTop - ROW_H)}
    onkeydown={onkey}
    tabindex="0"
    role="grid"
    aria-rowcount={outcome.rows.length}
    data-testid="db-grid"
  >
    <div class="min-w-max">
      <div class="sticky top-0 z-10 flex h-6 border-b border-edge bg-panel-alt text-muted" role="row">
        <div class="w-10 shrink-0 border-r border-edge px-1 text-right text-caption leading-6">#</div>
        {#each outcome.columns as c, i (i)}
          {@const mark2 = marks?.(i) ?? (c.key ? "pk" : null)}
          <div
            class="shrink-0 truncate border-r border-edge px-2 leading-6 {c.numeric ? 'text-right' : ''}"
            style="width: {widths[i]}"
            role="columnheader"
            aria-sort={sort?.col === i ? (sort.dir === "ASC" ? "ascending" : "descending") : undefined}
          >
            {#if onsort}
              <button type="button" class="w-full truncate {c.numeric ? 'text-right' : 'text-left'} hover:text-text" data-testid="db-sort">
                {c.name}{#if mark2 === "pk"}<span class="ml-1 text-warn">●</span>{:else if mark2 === "fk"}<Icon name="arrowRight" size={10} class="ml-1 inline text-accent" />{/if}{#if sort?.col === i}<Icon
                    name={sort.dir === "ASC" ? "arrowUp" : "arrowDown"}
                    size={11}
                    class="ml-1 inline text-accent"
                  />{/if}
              </button>
            {:else}
              {c.name}{#if mark2 === "pk"}<span class="ml-1 text-warn">●</span>{:else if mark2 === "fk"}<Icon name="arrowRight" size={10} class="ml-1 inline text-accent" />{/if}
            {/if}
          </div>
        {/each}
      </div>
      <div style="height: {win.totalHeight}px; position: relative;">
        <div style="transform: translateY({win.padTop}px);">
          {#each rows as { index, cells } (index)}
            <div
              class="flex h-6 border-b border-edge/40 {deleted(index) ? 'bg-bad/10 text-muted line-through' : ''}"
              style={rowStyle(index)}
              role="row"
              data-row={index}
            >
              <div class="w-10 shrink-0 border-r border-edge/60 px-1 text-right text-caption leading-6 {gutter && rowChanged(index) ? 'font-medium text-accent' : 'text-muted'}">{index + 1}</div>
              {#each cells as _cell, col (col)}
                {@const v = shown(index, col)}
                {@const isSel = selected?.row === index && selected?.col === col}
                {@const editingHere = editing?.row === index && editing.col === col}
                <div
                  class="shrink-0 {editingHere || (marker === 'corner' && changed(index, col)) ? 'relative' : 'truncate'} border-r border-edge/40 px-2 leading-6 {outcome.columns[col].numeric ? 'text-right' : ''} {changedClass(
                    index,
                    col,
                  )} {isSel ? 'outline outline-1 -outline-offset-1 outline-accent' : ''} {v === null ? 'italic text-muted' : 'text-text'}"
                  style="width: {widths[col]}; {changedStyle(index, col)}"
                  role="gridcell"
                  tabindex="-1"
                  data-cell="{index}:{col}"
                  onclick={() => (selected = { row: index, col })}
                  ondblclick={() => void startEdit(index, col)}
                  onkeydown={() => {}}
                >
                  {#if editingHere}
                    {#if picker && temporal(col)}
                      <!-- A temporal cell: its text stays editable, the calendar opens by the button. -->
                      <div class="absolute inset-y-0 left-0 z-20 flex w-full items-center rounded-sm border border-accent bg-panel pr-0.5">
                        <input
                          data-cell-input
                          class="h-full min-w-0 flex-1 bg-transparent px-1 text-xs text-text outline-none"
                          bind:value={editing.value}
                          oninput={() => editing && (editing.touched = true)}
                          onkeydown={editKey}
                          onblur={commit}
                        />
                        <button
                          type="button"
                          class="shrink-0 rounded p-0.5 text-muted hover:bg-edge hover:text-text {anchor ? 'bg-accent/15 text-accent' : ''}"
                          aria-label="Дата и время"
                          tabindex="-1"
                          onmousedown={(e) => e.preventDefault()}
                          onclick={() => (anchor ? (anchor = null) : void openPicker())}
                        >
                          <Glyph markup={CALENDAR} size={12} />
                        </button>
                      </div>
                    {:else if editing.lines}
                      <textarea
                        data-cell-input
                        rows="5"
                        class="absolute left-0 top-0 z-20 w-full min-w-40 resize-none rounded-sm border border-accent bg-panel px-1 text-xs text-text outline-none"
                        bind:value={editing.value}
                        oninput={() => editing && (editing.touched = true)}
                        onkeydown={editKey}
                        onblur={commit}
                      ></textarea>
                    {:else}
                      <input
                        data-cell-input
                        class="h-5 w-full rounded-sm border border-accent bg-panel px-1 text-xs text-text outline-none"
                        bind:value={editing.value}
                        oninput={() => editing && (editing.touched = true)}
                        onkeydown={editKey}
                        onblur={commit}
                      />
                    {/if}
                  {:else}
                    {cellLine(v)}{#if v !== null && link?.(index, col)}<button
                        type="button"
                        class="ml-1 rounded px-0.5 text-accent hover:bg-accent/15"
                        aria-label="Открыть строку, на которую указывает"
                        onclick={(e) => {
                          e.stopPropagation();
                          onlink?.(index, col);
                        }}
                        ondblclick={(e) => e.stopPropagation()}
                      ><Icon name="arrowRight" size={10} class="inline" /></button
                    >{/if}
                    {#if marker === "corner" && changed(index, col)}
                      <span class="pointer-events-none absolute right-0 top-0 h-0 w-0 border-r-[5px] border-t-[5px] border-r-transparent" style="border-top-color:{solid}" aria-hidden="true"></span>
                    {/if}
                  {/if}
                </div>
              {/each}
            </div>
          {/each}
        </div>
      </div>
    </div>
  </div>
</div>

{#if editing && anchor}
  <DatePicker
    {anchor}
    viewportH={innerH}
    value={editing.value}
    withTime={temporal(editing.col) && !/^date$/i.test(outcome.columns[editing.col].typeName)}
    onpick={(text) => {
      if (editing) {
        editing.value = text;
        editing.touched = true;
      }
    }}
    onnull={() => {
      if (editing) onedit?.(editing.row, editing.col, null);
      editing = null;
      anchor = null;
    }}
    onclose={() => (anchor = null)}
  />
{/if}
