<script lang="ts">
  // The picker of a temporal cell (ADR 0090), as PyCharm's data editor has
  // one: a calendar beside the clock the value carries, under the cell being
  // edited. The cell's input stays where the typing happens — the picker only
  // writes its text — so a click inside it never takes the input's focus (the
  // edit would close on blur). What is not a date never opens it (dbdate.ts).
  import { tooltip } from "../actions/tooltip";
  import { t, currentLocale } from "../i18n";
  import { clampMenuPosition } from "../ui/ctxmenu";
  import Icon from "../ui/Icon.svelte";
  import { calendarDays, formatDbDate, nowParts, parseDbDate, type Temporal } from "./dbdate";

  let {
    anchor,
    viewportH,
    value,
    kind,
    onpick,
    onnull,
    onclose,
  }: {
    /** The cell on the page: the picker opens under it, or over it near the bottom. */
    anchor: { left: number; top: number; bottom: number };
    viewportH: number;
    /** The cell's text, as the database printed it or the person typed. */
    value: string;
    /** A `date` shows a calendar, a `time` — the clock alone, a `datetime` both. */
    kind: Temporal;
    onpick: (text: string) => void;
    onnull: () => void;
    onclose: () => void;
  } = $props();

  const pad = (n: number | string): string => String(n).padStart(2, "0");
  const two = (v: string, max: number) => pad(Math.max(0, Math.min(max, Number(v) || 0)));

  // The month the picker opens on: the value's own. Only the opening — the text typed later moves it in the effect below.
  // svelte-ignore state_referenced_locally
  const first = parseDbDate(value) ?? parseDbDate("2026-01-01")!;
  let year = $state(first.date?.y ?? 2026);
  let month = $state((first.date?.mo ?? 1) - 1);
  let day = $state(first.date?.d ?? 1);
  let time = $state(first.time ?? { hour: "00", minute: "00", second: "00", frac: "" });

  // The text typed in the cell moves the calendar — what does not parse leaves it where it was.
  $effect(() => {
    const v = parseDbDate(value);
    if (!v?.date) return;
    year = v.date.y;
    month = v.date.mo - 1;
    day = v.date.d;
    if (v.time) time = v.time;
  });

  /** The zone offset the database printed: «Now» writes this computer's clock into the cell's own zone. */
  const zone = $derived(parseDbDate(value)?.zone);

  /** The cell's new text: the day chosen, the clock as it stands, the offset as it was printed. */
  const text = (d: number, y = year, mo = month, t = time) =>
    formatDbDate({ date: { y, mo: mo + 1, d }, time: kind === "date" ? undefined : t, zone });

  const today = new Date();
  const isToday = (y: number, mo: number, d: number) => y === today.getFullYear() && mo === today.getMonth() && d === today.getDate();

  let w = $state(0);
  let h = $state(0);
  let innerW = $state(0);
  const pos = $derived.by(() => {
    const below = anchor.bottom + 2 + h <= (viewportH || 600);
    return clampMenuPosition(anchor.left, below ? anchor.bottom + 2 : anchor.top - h - 2, w, h, innerW || 1000, viewportH || 600);
  });

  const locale = $derived(currentLocale());
  const monthName = $derived.by(() => {
    const name = new Intl.DateTimeFormat(locale, { month: "long" }).format(new Date(year, month, 1));
    return `${name[0].toLocaleUpperCase(locale)}${name.slice(1)} ${year}`;
  });
  // Monday first: 2020-01-06 is a Monday.
  const weekdays = $derived(Array.from({ length: 7 }, (_, i) => new Intl.DateTimeFormat(locale, { weekday: "short" }).format(new Date(2020, 0, 6 + i))));
  const days = $derived(calendarDays(year, month));
  const clockFields = $derived([
    ["hour", time.hour],
    ["minute", time.minute],
    ["second", time.second],
  ] as const);

  function shift(which: "hour" | "minute" | "second", v: string) {
    const max = which === "hour" ? 23 : 59;
    const next = { ...time, [which]: two(v, max), frac: "" };
    time = next;
    onpick(text(day, year, month, next));
  }

  function now() {
    const fresh = { ...nowParts(kind), zone };
    if (fresh.date) {
      year = fresh.date.y;
      month = fresh.date.mo - 1;
      day = fresh.date.d;
    }
    if (fresh.time) time = fresh.time;
    onpick(formatDbDate(fresh));
  }
</script>

<svelte:window bind:innerWidth={innerW} />

<!-- The mouse stays in the cell's input: a click in the picker must not commit the cell. -->
<div
  class="fixed z-50 w-[15rem] rounded-md border border-edge bg-panel p-1.5 text-xs shadow-lg"
  bind:offsetWidth={w}
  bind:offsetHeight={h}
  style="left:{pos.x}px; top:{pos.y}px"
  role="dialog"
  aria-label={t("db.date.title")}
  tabindex="-1"
  data-testid="db-date-picker"
  onmousedown={(e) => e.preventDefault()}
  onkeydown={(e) => {
    // The keys of a focused menu belong to the menu: Esc closes it here, or it would close two layers.
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      onclose();
    }
  }}
>
  {#if kind !== "time"}
    <div class="flex items-center px-0.5 pb-1">
      <button
        type="button"
        class="rounded p-0.5 text-muted hover:bg-edge hover:text-text"
        aria-label={t("db.date.prevMonth")}
        onclick={() => {
          if (month === 0) {
            year -= 1;
            month = 11;
          } else month -= 1;
        }}
      >
        <Icon name="chevronLeft" size={13} />
      </button>
      <span class="min-w-0 flex-1 text-center font-medium text-text">{monthName}</span>
      <button
        type="button"
        class="rounded p-0.5 text-muted hover:bg-edge hover:text-text"
        aria-label={t("db.date.nextMonth")}
        onclick={() => {
          if (month === 11) {
            year += 1;
            month = 0;
          } else month += 1;
        }}
      >
        <Icon name="chevronRight" size={13} />
      </button>
    </div>
    <div class="grid grid-cols-7 text-center text-caption leading-5 text-muted">
      {#each weekdays as wd, i (i)}<span>{wd}</span>{/each}
    </div>
    <div class="grid grid-cols-7 text-center" role="grid">
      {#each days as d, i (i)}
        {@const on = !d.out && d.d === day}
        <button
          type="button"
          role="gridcell"
          aria-selected={on}
          class="h-6 rounded tabular-nums {on ? 'bg-accent font-medium text-panel-alt' : d.out ? 'text-muted/60 hover:bg-edge hover:text-muted' : 'text-text hover:bg-edge'} {isToday(d.y, d.mo, d.d) && !on ? 'outline outline-1 -outline-offset-1 outline-accent' : ''}"
          onclick={() => {
            day = d.d;
            onpick(text(d.d, d.y, d.mo));
          }}
        >
          {d.d}
        </button>
      {/each}
    </div>
  {/if}
  {#if kind !== "date"}
    <div class="{kind === "time" ? "" : "mt-1 "}flex items-center gap-1.5 border-t border-edge px-0.5 pt-1.5">
      <span class="text-muted">{t("db.date.time")}</span>
      <div class="ml-auto flex items-center font-mono text-text">
        {#each clockFields as [which, v] (which)}
          <input
            class="h-5 w-7 rounded border border-edge bg-panel-alt text-center text-xs text-text outline-none focus:border-accent"
            inputmode="numeric"
            maxlength="2"
            aria-label={t(which === "hour" ? "db.date.hour" : which === "minute" ? "db.date.minute" : "db.date.second")}
            value={v}
            oninput={(e) => shift(which, (e.currentTarget as HTMLInputElement).value)}
          />
          {#if which !== "second"}<span class="px-0.5 text-muted">:</span>{/if}
        {/each}
        <div class="ml-1 flex flex-col">
          <button
            type="button"
            class="rounded p-0.5 text-muted hover:bg-edge hover:text-text"
            aria-label={t("db.date.stepUp")}
            tabindex="-1"
            onclick={() => shift("minute", String((Number(time.minute) + 1) % 60))}
          >
            <Icon name="chevronUp" size={10} />
          </button>
          <button
            type="button"
            class="rounded p-0.5 text-muted hover:bg-edge hover:text-text"
            aria-label={t("db.date.stepDown")}
            tabindex="-1"
            onclick={() => shift("minute", String((Number(time.minute) + 59) % 60))}
          >
            <Icon name="chevronDown" size={10} />
          </button>
        </div>
      </div>
    </div>
  {/if}
  <div class="mt-1 flex items-center gap-1 border-t border-edge px-0.5 pt-1.5">
    <button type="button" class="rounded border border-edge px-1.5 py-0.5 text-muted hover:border-accent hover:text-text" onclick={onnull}>NULL</button>
    <button
      type="button"
      class="ml-auto rounded px-1.5 py-0.5 text-accent hover:bg-accent/15"
      use:tooltip={t("db.date.nowHint")}
      onclick={now}>{t(kind === "date" ? "db.date.today" : "db.date.now")}</button
    >
  </div>
</div>
