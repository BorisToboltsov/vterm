<script lang="ts">
  // Temporary render page of the branch zcode/db-table-polish: stills for the
  // discussion of the table document (icons of the view strip, the highlight of
  // an edited cell, the «Apply» button, the date picker). Deleted before the PR.
  import { onMount, untrack } from "svelte";
  import { page } from "$app/state";
  import { t } from "#lib/i18n/index.ts";
  import { setLocale } from "#lib/i18n/index.ts";
  import { applyRailPalette, applyUiPalette, getTheme, THEMES } from "#lib/appearance/themes.ts";
  import { contrastRatio, mixHex } from "#lib/appearance/colormix.ts";
  import { activeTabStrip } from "#lib/tabs/tabstrip.ts";
  import Icon from "#lib/ui/Icon.svelte";
  import ContextMenu from "#lib/ui/ContextMenu.svelte";
  import type { OpenMenu } from "#lib/ui/ctxmenu.ts";
  import Doc from "./Doc.svelte";
  import ProtoGrid from "./ProtoGrid.svelte";
  import Glyph from "./Glyph.svelte";
  import { dE, editedMark, editedTint, edits, outcome } from "./data";

  const q = (name: string) => page.url.searchParams.get(name);
  const one = <T extends string>(name: string, options: readonly T[], fallback: T): T => {
    const v = q(name);
    return options.includes(v as T) ? (v as T) : fallback;
  };

  const v = $derived(q("v") ?? "doc");
  const theme = $derived(getTheme(q("theme") ?? "deep-well"));
  const hl = $derived(one("hl", ["now", "tint", "derived"], "now"));
  const marker = $derived(one("marker", ["none", "corner", "stripe"], "none"));
  const gutter = $derived(q("gutter") === "1");
  const apply = $derived(one("apply", ["bottom", "toolbar", "strip", "float"], "bottom"));
  const start = $derived.by(() => {
    const m = /^(\d+):(\d+)$/.exec(q("edit") ?? "");
    return m ? { row: Number(m[1]), col: Number(m[2]) } : null;
  });
  const real = $derived(q("real") === "1");
  const extra = $derived(q("extra") === "1");
  const click = q("click");

  const tint = $derived(editedTint(theme.ui));
  const mark = $derived(editedMark(theme.ui));

  $effect(() => {
    const th = theme;
    // The palette goes onto the document; nothing of the state is read under it.
    untrack(() => {
      applyUiPalette(th.ui, th.group === "light");
      applyRailPalette(th.terminal, th.ui);
    });
  });

  // Once, outside any tracking: the locale re-seeds prompts, which an effect must not read and write.
  onMount(() => {
    setLocale("ru");
  });

  // A still with a cell selected: the real grid clears its selection when it mounts.
  $effect(() => {
    if (!click || v !== "doc" || !real) return;
    const timer = setTimeout(() => {
      const [r, c] = click.split(":").map(Number);
      document.querySelector(`[data-row="${r}"] [role="gridcell"]:nth-child(${c + 2})`)?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    }, 400);
    return () => clearTimeout(timer);
  });

  /** A glyph that is not in the registry yet: a document with a prompt — the console. */
  const CONSOLE = '<path d="M14 3v4a1 1 0 0 0 1 1h4"/><path d="M5 3h9l5 5v11a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1z"/><path d="M8.5 12.5l2.5 2-2.5 2M13 16.5h3"/>';
  type GlyphName = "file" | "table" | "database" | "code" | "activity" | "console" | "terminal";
  interface View {
    name: string;
    glyph: GlyphName;
    active: boolean;
    dot: boolean;
  }

  /** The views of a strip as +page.svelte draws it: the terminal, then the connection's documents. */
  function viewsOf(table: GlyphName, console: GlyphName, activity: GlyphName, dot = false): View[] {
    return [
      { name: t("workspace.terminal"), glyph: "terminal", active: false, dot: false },
      { name: "deployments · vterm-prod", glyph: table, active: true, dot },
      { name: "vterm-prod", glyph: console, active: false, dot: false },
      { name: `vterm-prod · ${t("db.panel.activity")}`, glyph: activity, active: false, dot: false },
    ];
  }

  const consoleGlyph = $derived(one("console", ["database", "code", "console"], "database"));
  const views = $derived(q("icons") === "now" ? viewsOf("file", "file", "file") : viewsOf("table", consoleGlyph, "activity", q("dot") === "1"));
  const strips = $derived.by(() => {
    if (q("icons") !== "all") return [];
    return [
      { label: "Сейчас", views: viewsOf("file", "file", "file") },
      { label: "Вариант A", views: viewsOf("table", "database", "activity") },
      { label: "Вариант B", views: viewsOf("table", "code", "activity") },
      { label: "Вариант C", views: viewsOf("table", "console", "activity") },
      { label: "Правки", views: viewsOf("table", "database", "activity", true) },
    ];
  });

  const few = $derived({ ...outcome, rows: outcome.rows.slice(0, 7) });

  /** The cell's menu with the one action proposed («return the value» — now only all the changes can be dropped). */
  const cellMenu: OpenMenu | null = $derived(
    q("menu") === "1"
      ? {
          x: 655,
          y: 262,
          items: [
            { icon: "copy", label: t("db.grid.copyValue"), onSelect: () => {} },
            { icon: "copy", label: t("db.grid.copyRow"), onSelect: () => {} },
            { icon: "copy", label: t("db.grid.copyColumn"), onSelect: () => {} },
            { kind: "separator" },
            { icon: "pencil", label: t("db.grid.edit"), onSelect: () => {} },
            { icon: "redo", label: "Вернуть значение", onSelect: () => {} },
            { icon: "circleOff", label: t("db.grid.setNull"), onSelect: () => {} },
            { icon: "trash", label: t("db.grid.deleteRow"), danger: true, onSelect: () => {} },
          ],
        }
      : null,
  );
</script>

{#snippet viewTab(item: View)}
  <div
    class="flex shrink-0 cursor-grab touch-none items-center border-r border-edge {item.active
      ? `bg-panel text-text ${activeTabStrip(false, 1)}`
      : 'text-muted hover:bg-edge'}"
  >
    <button type="button" role="tab" aria-selected={item.active} class="flex cursor-[inherit] items-center gap-1.5 py-1 pl-2" title={item.name}>
      {#if item.glyph === "console"}<Glyph markup={CONSOLE} size={13} />{:else}<Icon name={item.glyph} size={13} />{/if}
      <span class="max-w-32 truncate">{item.name}</span>
      {#if item.dot}<span class="h-1.5 w-1.5 rounded-full bg-accent" title="Есть неприменённые правки"></span>{/if}
    </button>
    <button type="button" class="rounded px-1.5 py-1 opacity-60 hover:text-danger hover:opacity-100" aria-label={t("common.close")}>
      <Icon name="close" size={12} />
    </button>
  </div>
{/snippet}

{#snippet strip(label: string, items: View[])}
  <div class="flex items-stretch bg-panel-alt">
    <span class="flex w-24 shrink-0 items-center border-b border-r border-edge px-2 text-caption uppercase tracking-wider text-muted">{label}</span>
    <div class="flex min-w-0 flex-1 items-stretch overflow-x-auto border-b border-edge bg-panel-alt text-xs" role="tablist">
      {#each items as item (item.name)}
        {@render viewTab(item)}
      {/each}
    </div>
  </div>
{/snippet}

<div class="flex h-dvh min-h-0 flex-col bg-panel text-text">
  {#if v === "doc"}
    <div class="flex h-7 shrink-0 select-none items-stretch border-b border-edge bg-panel-alt text-xs">
      <div class="flex min-w-0 flex-1 items-stretch overflow-x-auto" role="tablist">
        {#each views as item (item.name)}
          {@render viewTab(item)}
        {/each}
      </div>
    </div>
    <div class="min-h-0 flex-1">
      <Doc {real} {hl} {marker} {gutter} tint={tint.tint} mark={mark} {apply} picker={q("picker") === "1"} {start} focusInput={q("focus") !== "0"} {extra} />
    </div>
  {:else if v === "cells"}
    <div class="min-h-0 flex-1">
      <ProtoGrid
        outcome={few}
        {edits}
        canEdit={() => true}
        canDelete={() => true}
        {hl}
        {marker}
        {gutter}
        tint={tint.tint}
        mark={mark}
        first={{ row: 0, col: 2 }}
      />
    </div>
  {:else if v === "compare"}
    <!-- The cells as they are and as proposed, one under the other: a still at three times the scale. -->
    <div class="flex min-h-0 flex-1 flex-col">
      <span class="flex h-6 shrink-0 items-center border-b border-edge bg-panel-alt px-2 text-caption uppercase tracking-wider text-muted">Сейчас</span>
      <div class="h-[192px] shrink-0">
        <ProtoGrid outcome={few} {edits} canEdit={() => true} canDelete={() => true} hl="now" first={{ row: 0, col: 2 }} />
      </div>
      <span class="flex h-6 shrink-0 items-center border-b border-edge bg-panel-alt px-2 text-caption uppercase tracking-wider text-muted">Предлагаю — заливка темы и флажок правки</span>
      <div class="h-[192px] shrink-0">
        <ProtoGrid
          outcome={few}
          {edits}
          canEdit={() => true}
          canDelete={() => true}
          {hl}
          {marker}
          {gutter}
          tint={tint.tint}
          mark={mark}
          first={{ row: 0, col: 2 }}
        />
      </div>
    </div>
  {:else if v === "icons"}
    <div class="flex flex-col gap-4 p-4">
      <p class="text-xs text-muted">Полоса видов соединения: терминал, таблица, консоль, активность</p>
      {#each strips as s (s.label)}
        {@render strip(s.label, s.views)}
      {/each}
      <div class="flex flex-col gap-1 px-1 text-xs text-muted">
        <span><b class="font-medium text-text">A</b> — консоль: значок <code>database</code> (цилиндр, уже в реестре; так же помечена база в дереве панели)</span>
        <span><b class="font-medium text-text">B</b> — консоль: значок <code>code</code> (как у кнопки «В консоль»)</span>
        <span><b class="font-medium text-text">C</b> — консоль: новый глиф «документ с промптом» (надо добавить в реестр)</span>
        <span><b class="font-medium text-text">Правки</b> — точка на вкладке, пока есть неприменённые правки (как «не сохранён» у файла)</span>
      </div>
    </div>
  {:else if v === "sheet"}
    <div class="shrink-0 pb-1">
      <p class="px-2 pt-2 text-xs text-text">Изменённая ячейка на панели каждой из 18 тем</p>
      <p class="px-2 text-meta text-muted">ΔE — расстояние заливки от панели (до 10 — не разглядеть, 20 — ясно видно блок); «текст» — контраст текста ячейки на заливке</p>
      <div class="flex items-stretch bg-panel-alt text-xs text-muted">
        <span class="w-36 shrink-0 px-2 font-sans text-caption leading-6"></span>
        <span class="w-28 shrink-0 px-2 font-sans text-caption leading-6">ячейка</span>
        <span class="w-28 shrink-0 px-2 font-sans text-caption leading-6">сейчас · accent/15</span>
        <span class="w-28 shrink-0 px-2 font-sans text-caption leading-6">accent/30</span>
        <span class="w-28 shrink-0 px-2 font-sans text-caption leading-6">тинт темы + угол</span>
        <span class="w-28 shrink-0 px-2 font-sans text-caption leading-6">тинт темы + полоса</span>
      </div>
    </div>
    <div class="min-h-0 flex-1 overflow-hidden border-b border-edge">
      {#each THEMES as theme (theme.id)}
        {@const tnt = editedTint(theme.ui)}
        {@const mk = editedMark(theme.ui)}
        {@const now = mixHex(theme.ui.panel, theme.ui.accent, 15)}
        <div
          class="flex h-6 items-stretch border-b border-edge font-mono text-xs"
          style="--color-panel:{theme.ui.panel}; --color-panel-alt:{theme.ui.panelAlt}; --color-accent:{theme.ui.accent}; --color-text:{theme.ui.text}; --color-muted:{theme.ui.muted}; --color-edge:{theme.ui.edge}"
        >
          <span class="w-36 shrink-0 truncate px-2 font-sans text-xs leading-6 text-muted">{theme.name}</span>
          <span class="w-28 shrink-0 truncate bg-panel px-2 leading-6 text-text">failed</span>
          <span class="w-28 shrink-0 truncate bg-panel bg-accent/15 px-2 leading-6 text-text">deploying</span>
          <span class="w-28 shrink-0 truncate bg-panel bg-accent/30 px-2 leading-6 text-text">deploying</span>
          <span class="relative w-28 shrink-0 truncate bg-panel px-2 leading-6 text-text" style="background-color:{tnt.tint}">
            deploying
            <span class="absolute right-0 top-0 h-0 w-0 border-r-[5px] border-t-[5px] border-r-transparent" style="border-top-color:{mk}"></span>
          </span>
          <span class="w-28 shrink-0 truncate bg-panel px-2 leading-6 text-text" style="background-color:{tnt.tint}; box-shadow: inset 3px 0 0 {mk}">deploying</span>
          <span class="ml-auto truncate px-2 font-sans text-meta leading-6 text-muted">
            ΔE {dE(now, theme.ui.panel).toFixed(0)} → {tnt.dE.toFixed(0)} · текст {contrastRatio(theme.ui.text, now)!.toFixed(1)} → {tnt.text.toFixed(1)}
          </span>
        </div>
      {/each}
    </div>
  {/if}
</div>

{#if cellMenu}
  <ContextMenu menu={cellMenu} onclose={() => {}} />
{/if}
