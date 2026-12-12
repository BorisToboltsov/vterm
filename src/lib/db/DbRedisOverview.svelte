<script lang="ts">
  // A Redis server's overview (ADR 0100): memory against its limit, keys,
  // commands, cache hits and connections as tiles; what asks for attention;
  // the slow commands and the sessions. Read every few seconds while the view
  // is on screen, one read in flight (`singleFlight`), a failing read said as
  // a strip. What the server refused to tell reads as «unavailable», never as
  // zero.
  import { onDestroy, untrack } from "svelte";
  import { tooltip } from "../actions/tooltip";
  import { diag } from "../api/diag";
  import { t } from "../i18n";
  import { sizeOf } from "../diag/diag";
  import { settings } from "../settings/settings.svelte";
  import { dbDoc, readRedisOverview } from "../stores/db.svelte";
  import type { DbProfile } from "../types";
  import Icon from "../ui/Icon.svelte";
  import PollFailStrip from "../ui/PollFailStrip.svelte";
  import { pollFailed, singleFlight, type PollFailure } from "../ui/poll";
  import { hitPct, overviewProblems, type RedisProblem } from "./redisoverview";
  import DbStatus from "./DbStatus.svelte";
  import { profileTitle } from "./dbprofile";

  let {
    docId,
    visible,
    profile,
    serverName,
  }: {
    docId: string;
    /** On screen: only then is the server read. */
    visible: boolean;
    profile: DbProfile | null;
    serverName: string;
  } = $props();

  const d = $derived(dbDoc(docId));
  const o = $derived(d?.activity?.redis ?? null);
  const problems = $derived(o ? overviewProblems(o) : []);
  const hit = $derived(o ? hitPct(o) : null);
  let failure = $state<PollFailure | null>(null);

  const read = singleFlight(async () => {
    if (!dbDoc(docId)?.conn) return;
    await readRedisOverview(docId);
    const now = dbDoc(docId)?.activity;
    if (now?.failedAt && now.error) {
      const next = pollFailed(failure, now.error, Date.now());
      failure = next.failure;
      // The server's words stay on the strip: they may quote what it holds.
      if (next.news) diag.warn("db", "the activity was not read: the view shows its last answer");
    } else failure = null;
  });

  let timer: ReturnType<typeof setInterval> | null = null;
  // Not the document: each answer is a new one, and the effect would read again at once.
  const polling = $derived(visible && d?.status === "ready");
  $effect(() => {
    const on = polling;
    const every = settings.dbActivitySec;
    untrack(() => {
      if (timer) clearInterval(timer);
      timer = null;
      if (!on) return;
      void read();
      timer = setInterval(() => void read(), every * 1000);
    });
  });
  onDestroy(() => {
    if (timer) clearInterval(timer);
  });

  /** How long a slow command took, as the eye reads it. */
  const took = (us: number) => (us >= 1000 ? `${(us / 1000).toLocaleString(undefined, { maximumFractionDigits: 1 })} ${t("db.ms")}` : `${us} µs`);

  /** When a slow command ran: `45 s ago`, and the time for the old ones. */
  const ago = (at: number) => {
    const s = Math.max(0, Math.round(Date.now() / 1000 - at));
    if (s < 60) return t("db.ro.agoS", { n: s });
    if (s < 3600) return t("db.ro.agoM", { n: Math.floor(s / 60) });
    return new Date(at * 1000).toLocaleTimeString();
  };

  function problemText(p: RedisProblem): string {
    switch (p.kind) {
      case "memory":
        return t("db.ro.p.memory", { pct: Math.round(p.value * 100), policy: o?.policy ?? "" });
      case "slow":
        return t("db.ro.p.slow", { n: p.value });
      case "conns":
        return t("db.ro.p.conns", { pct: Math.round(p.value * 100) });
    }
  }
</script>

{#snippet tile(label: string, value: string, sub: string, tone: string, bar: number | null = null)}
  <div class="min-w-32 flex-1 border-r border-edge px-3 py-2 last:border-r-0">
    <div class="truncate text-caption uppercase tracking-wider text-muted">{label}</div>
    <div class="text-sm {tone}">{value}</div>
    {#if bar !== null}
      <div class="mt-1 h-1 overflow-hidden rounded bg-edge"><div class="h-full rounded {tone.includes('warn') || tone.includes('bad') ? 'bg-warn' : 'bg-accent'}" style="width: {Math.min(100, bar)}%"></div></div>
    {/if}
    <div class="truncate text-meta text-muted">{sub}</div>
  </div>
{/snippet}

<div class="flex h-full min-h-0 flex-col bg-panel text-xs @container" data-testid="db-redis-overview">
  <div class="flex shrink-0 items-center gap-2 border-b border-edge px-2 py-1">
    <Icon name="activity" size={13} class="text-accent" />
    <span class="text-text">{profile ? profileTitle(profile) : ""}</span>
    <span class="text-meta text-muted">· {serverName}{#if d?.conn?.version} · {d.conn.version.split(" ")[0]}{/if}</span>
    <span class="ml-auto text-meta text-muted">{d?.activity?.at ? t("db.act.every", { s: settings.dbActivitySec }) : ""}</span>
    <button type="button" class="rounded p-1 text-muted hover:bg-edge hover:text-text" aria-label={t("db.act.read")} use:tooltip={t("db.act.read")} onclick={() => void read()}>
      <Icon name="refresh" size={13} />
    </button>
  </div>
  {#if d && d.status !== "ready"}
    <DbStatus {docId} {profile} />
  {/if}
  <PollFailStrip {failure} onretry={() => void read()} testid="db-activity-fail" />
  {#if o}
    <div class="min-h-0 flex-1 overflow-auto">
      <div class="flex flex-wrap border-b border-edge">
        {@render tile(
          t("db.ro.memory"),
          o.memory !== null ? sizeOf(o.memory) : "—",
          o.maxMemory === null ? t("db.act.unavailable") : o.maxMemory === 0 ? t("db.ro.noLimit") : `${t("db.ro.of", { size: sizeOf(o.maxMemory) })} · ${o.policy ?? "—"}`,
          problems.some((p) => p.kind === "memory") ? "text-warn" : "text-text",
          o.memory !== null && o.maxMemory ? (100 * o.memory) / o.maxMemory : null,
        )}
        {@render tile(
          t("db.ro.keys"),
          o.keys !== null ? o.keys.toLocaleString() : "—",
          t("db.ro.keysSub"),
          "text-text",
        )}
        {@render tile(
          t("db.ro.ops"),
          o.ops !== null ? o.ops.toLocaleString() : "—",
          t("db.ro.opsSub"),
          "text-text",
        )}
        {@render tile(
          t("db.ro.hit"),
          hit !== null ? `${hit} %` : "—",
          t("db.ro.hitSub"),
          "text-text",
        )}
        {@render tile(
          t("db.ro.conns"),
          o.conns !== null ? (o.maxConns ? `${o.conns} / ${o.maxConns}` : `${o.conns}`) : "—",
          o.maxConns === null ? t("db.act.unavailable") : o.maxConns === 0 ? t("db.ro.noLimit") : t("db.ro.connsSub"),
          problems.some((p) => p.kind === "conns") ? "text-warn" : "text-text",
          o.conns !== null && o.maxConns ? (100 * o.conns) / o.maxConns : null,
        )}
      </div>

      {#if problems.length}
        <div class="border-b border-edge px-2 py-1">
          <div class="text-caption uppercase tracking-wider text-muted">{t("db.act.attention")}</div>
          {#each problems as p, i (i)}
            <div class="flex flex-wrap items-center gap-x-2 gap-y-1 py-1 @wide:flex-nowrap" data-testid="db-problem">
              <Icon name={p.level === "bad" ? "octagon" : "alert"} size={13} class={p.level === "bad" ? "text-bad" : "text-warn"} />
              <span class="min-w-56 flex-1 text-text @wide:min-w-0 @wide:truncate">{problemText(p)}</span>
            </div>
          {/each}
        </div>
      {/if}

      <div class="min-w-0 border-b border-edge">
        <div class="px-2 pt-1 text-caption uppercase tracking-wider text-muted">{t("db.ro.slow")}</div>
        {#if o.slow.length === 0}
          <p class="px-2 py-1 text-meta text-muted">{t("db.ro.noSlow")}</p>
        {:else}
          {#each o.slow as e (e.id)}
            <div class="border-b border-edge/40 px-2 py-1">
              <div class="truncate font-mono text-meta text-text" use:tooltip={e.command}>{e.command || "—"}</div>
              <div class="flex items-center gap-2 text-meta text-muted">
                <span class="w-20">{took(e.us)}</span>
                <span class="ml-auto">{ago(e.at)}</span>
              </div>
            </div>
          {/each}
        {/if}
      </div>

      <div class="px-2 py-1">
        <div class="text-caption uppercase tracking-wider text-muted">{t("db.ro.clients")}</div>
        {#each o.clients as c (c.id)}
          <div class="flex flex-wrap items-center gap-x-2 gap-y-0.5 border-b border-edge/40 py-0.5 text-meta @wide:flex-nowrap" data-testid="db-client-row">
            <span class="w-12 shrink-0 font-mono text-text">{c.id}</span>
            <span class="w-44 shrink-0 truncate text-muted" use:tooltip={c.addr}>{c.addr}</span>
            <span class="w-24 shrink-0 truncate text-muted">{c.name || "—"}</span>
            <span class="w-14 shrink-0 text-right text-muted" use:tooltip={t("db.ro.age")}>{t("db.ro.ageV", { n: c.ageS })}</span>
            <span class="w-16 shrink-0 text-right text-muted" use:tooltip={t("db.ro.idle")}>{t("db.ro.idleV", { n: c.idleS })}</span>
            <span class="w-8 shrink-0 text-right text-muted">db{c.db}</span>
            <span class="min-w-0 flex-1 truncate text-right font-mono text-muted" use:tooltip={c.cmd}>{c.cmd}</span>
          </div>
        {/each}
      </div>
    </div>
  {:else if d?.status === "ready"}
    <div class="flex flex-1 items-center justify-center gap-2 text-muted"><Icon name="loader" size={13} class="animate-spin" />{t("db.act.reading")}</div>
  {/if}
</div>
