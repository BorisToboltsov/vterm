<script lang="ts">
  // Temporary render page: the date and time picker of a temporal cell, as PyCharm's data editor has one.
  import Icon from "#lib/ui/Icon.svelte";
  import { clampMenuPosition } from "#lib/ui/ctxmenu.ts";

  const WEEK = ["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"];
  const MONTHS = ["Январь", "Февраль", "Март", "Апрель", "Май", "Июнь", "Июль", "Август", "Сентябрь", "Октябрь", "Ноябрь", "Декабрь"];
  /** The cell's text as the database prints it: date, clock, the zone offset a timestamptz carries. */
  const VALUE = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2})(\.\d+)?)?)?(.*)$/;
  const pad = (n: number) => String(n).padStart(2, "0");
  const two = (v: string, max: number) => pad(Math.max(0, Math.min(max, Number(v) || 0)));

  let {
    anchor,
    viewportH,
    value,
    withTime,
    onpick,
    onnull,
    onclose,
  }: {
    /** The cell on the page: the picker opens under it, or over it near the bottom. */
    anchor: { left: number; top: number; bottom: number };
    viewportH: number;
    /** The cell's text, as the database printed it. */
    value: string;
    /** A timestamp or a time: the clock is beside the calendar. */
    withTime: boolean;
    onpick: (text: string) => void;
    onnull: () => void;
    onclose: () => void;
  } = $props();

  let w = $state(0);
  let h = $state(0);
  let innerW = $state(0);
  const pos = $derived.by(() => {
    const below = anchor.bottom + 2 + h <= (viewportH || 600);
    return clampMenuPosition(anchor.left, below ? anchor.bottom + 2 : anchor.top - h - 2, w, h, innerW || 1000, viewportH || 600);
  });

  const m = VALUE.exec(value) ?? VALUE.exec("2026-12-10 12:00:00")!;
  let year = $state(Number(m[1]));
  let month = $state(Number(m[2]) - 1);
  let time = $state({ hour: m[4] ?? "12", minute: m[5] ?? "00", second: m[6] ?? "00", frac: m[7] ?? "" });
  let day = $state(Number(m[3]));

  // The cell's text changed — typed in the input: the calendar follows it.
  $effect(() => {
    const v = VALUE.exec(value);
    if (!v) return;
    year = Number(v[1]);
    month = Number(v[2]) - 1;
    day = Number(v[3]);
    if (v[4]) time = { hour: v[4], minute: v[5] ?? "00", second: v[6] ?? "00", frac: v[7] ?? "" };
  });

  /** The cell's new text: the day, the clock (as it was, fractions too), and the zone offset the database printed. */
  const text = (d: number, y = year, mo = month, t = time) =>
    `${y}-${pad(mo + 1)}-${pad(d)}${withTime ? ` ${t.hour}:${t.minute}:${t.second}${t.frac}` : ""}${m[8] ?? ""}`;
  const today = new Date();
  const isToday = (y: number, mo: number, d: number) => y === today.getFullYear() && mo === today.getMonth() && d === today.getDate();

  /** From Monday; six weeks, less the last one when it holds no day of the month (days of the neighbouring months are muted). */
  const days = $derived.by(() => {
    const lead = (new Date(year, month, 1).getDay() + 6) % 7;
    const all = Array.from({ length: 42 }, (_, i) => {
      const date = new Date(year, month, 1 - lead + i);
      return { y: date.getFullYear(), mo: date.getMonth(), d: date.getDate(), out: date.getMonth() !== month };
    });
    return all.slice(35).every((x) => x.out) ? all.slice(0, 35) : all;
  });

  function shift(which: "hour" | "minute" | "second", v: string) {
    const max = which === "hour" ? 23 : 59;
    const next = { ...time, [which]: two(v, max), frac: "" };
    time = next;
    onpick(text(day, year, month, next));
  }

  function now() {
    const t = { hour: pad(today.getHours()), minute: pad(today.getMinutes()), second: pad(today.getSeconds()), frac: "" };
    time = t;
    onpick(text(today.getDate(), today.getFullYear(), today.getMonth(), t));
  }
</script>

<!-- The mouse stays in the cell's input: a click in the picker must not commit the cell. -->
<svelte:window bind:innerWidth={innerW} />

<div
  class="fixed z-50 w-[15rem] rounded-md border border-edge bg-panel p-1.5 text-xs shadow-lg"
  bind:offsetWidth={w}
  bind:offsetHeight={h}
  style="left:{pos.x}px; top:{pos.y}px"
  role="dialog"
  aria-label="Дата и время"
  tabindex="-1"
  onmousedown={(e) => e.preventDefault()}
  onkeydown={(e) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      onclose();
    }
  }}
>
  <div class="flex items-center px-0.5 pb-1">
    <button
      type="button"
      class="rounded p-0.5 text-muted hover:bg-edge hover:text-text"
      aria-label="Предыдущий месяц"
      onclick={() => {
        if (month === 0) {
          year -= 1;
          month = 11;
        } else month -= 1;
      }}
    >
      <Icon name="chevronLeft" size={13} />
    </button>
    <span class="min-w-0 flex-1 text-center font-medium text-text">{MONTHS[month]} {year}</span>
    <button
      type="button"
      class="rounded p-0.5 text-muted hover:bg-edge hover:text-text"
      aria-label="Следующий месяц"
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
    {#each WEEK as w (w)}<span>{w}</span>{/each}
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
  {#if withTime}
    <div class="mt-1 flex items-center gap-1.5 border-t border-edge px-0.5 pt-1.5">
      <span class="text-muted">Время</span>
      <div class="ml-auto flex items-center font-mono text-text">
        {#each [["hour", time.hour], ["minute", time.minute], ["second", time.second]] as [which, v] (which)}
          <input
            class="h-5 w-7 rounded border border-edge bg-panel-alt text-center text-xs text-text outline-none focus:border-accent"
            inputmode="numeric"
            maxlength="2"
            aria-label={which === "hour" ? "Часы" : which === "minute" ? "Минуты" : "Секунды"}
            value={v}
            oninput={(e) => shift(which, (e.currentTarget as HTMLInputElement).value)}
          />
          {#if which !== "second"}<span class="px-0.5 text-muted">:</span>{/if}
        {/each}
        <div class="ml-1 flex flex-col">
          <button type="button" class="rounded p-0.5 text-muted hover:bg-edge hover:text-text" aria-label="Минута вперёд" onclick={() => shift("minute", String((Number(time.minute) + 1) % 60))}>
            <Icon name="chevronUp" size={10} />
          </button>
          <button type="button" class="rounded p-0.5 text-muted hover:bg-edge hover:text-text" aria-label="Минута назад" onclick={() => shift("minute", String((Number(time.minute) + 59) % 60))}>
            <Icon name="chevronDown" size={10} />
          </button>
        </div>
      </div>
    </div>
  {/if}
  <div class="mt-1 flex items-center gap-1 border-t border-edge px-0.5 pt-1.5">
    <button type="button" class="rounded border border-edge px-1.5 py-0.5 text-muted hover:border-accent hover:text-text" onclick={onnull}>NULL</button>
    <button type="button" class="ml-auto rounded px-1.5 py-0.5 text-accent hover:bg-accent/15" onclick={now}>{withTime ? "Сейчас" : "Сегодня"}</button>
  </div>
</div>
