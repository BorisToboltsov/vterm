<script lang="ts">
  // The server form's forwarding rules (ADR 0088): rows — a toggle that says
  // the rule rises with the session, the kind, the route — unfolded to edit
  // like the other logins (ADR 0074). The form owns the drafts; the pure half
  // (validation, routes, summaries) lives in `forwards.ts`.
  import { t } from "../i18n";
  import Icon from "../ui/Icon.svelte";
  import SegmentedControl from "../ui/SegmentedControl.svelte";
  import { tooltip } from "../actions/tooltip";
  import type { ForwardKind } from "../types";
  import { KIND_KEYS, draftProblem, newForwardDraft, routeText, type ForwardDraft } from "./forwards";

  let {
    drafts = $bindable([]),
    submitted = false,
  }: {
    drafts?: ForwardDraft[];
    /** The form was submitted: a wrong field is shown as such. */
    submitted?: boolean;
  } = $props();

  // The row unfolded for editing; a new one opens unfolded.
  let shown = $state<string | null>(null);

  const kindOptions = $derived<{ value: ForwardKind; label: string }[]>([
    { value: "local", label: t("fwd.kindLocal") },
    { value: "remote", label: t("fwd.kindRemote") },
    { value: "dynamic", label: t("fwd.kindSocks") },
  ]);

  function add() {
    const d = newForwardDraft();
    drafts = [...drafts, d];
    shown = d.id;
  }

  function remove(id: string) {
    drafts = drafts.filter((d) => d.id !== id);
    if (shown === id) shown = null;
  }

  /** The border of one field of row `d`: red when the submit found it wrong. */
  function fieldBad(d: ForwardDraft, field: "port" | "host" | "destPort"): string {
    return `w-full rounded border bg-panel-alt px-2 py-1 font-mono text-sm text-text outline-none focus:border-accent ${
      submitted && draftProblem(d) === field ? "border-danger" : "border-edge"
    }`;
  }
</script>

{#if drafts.length > 0}
  <ul class="mb-2 overflow-hidden rounded border border-edge" data-testid="forward-rules">
    {#each drafts as d, i (d.id)}
      {@const bad = submitted ? draftProblem(d) : null}
      <li class="border-b border-edge last:border-b-0 {shown === d.id ? 'bg-panel' : ''}">
        <div class="flex items-center gap-2 px-2 py-1.5 text-xs">
          <input
            type="checkbox"
            class="accent-accent"
            aria-label={t("fwd.autoStart")}
            data-testid="forward-enabled"
            bind:checked={drafts[i].enabled}
          />
          <button
            type="button"
            class="flex min-w-0 flex-1 items-center gap-2 text-left"
            aria-expanded={shown === d.id}
            data-testid="forward-row"
            onclick={() => (shown = shown === d.id ? null : d.id)}
          >
            <span class="shrink-0 rounded border border-edge px-1.5 text-caption text-muted">{t(KIND_KEYS[d.kind])}</span>
            <span class="truncate font-mono {bad ? 'text-danger' : 'text-text'}">{routeText(d)}</span>
            <Icon name={shown === d.id ? "chevronUp" : "chevronDown"} size={12} class="ml-auto shrink-0 text-muted" />
          </button>
        </div>
        {#if shown === d.id}
          <div class="grid grid-cols-[6.5rem_1fr] items-center gap-x-2 gap-y-1.5 px-2 pb-2 pl-7 text-xs text-muted">
            <span>{t("fwd.colType")}</span>
            <SegmentedControl bind:value={drafts[i].kind} options={kindOptions} label={t("fwd.colType")} testid="forward-kind" />
            {#if d.kind === "remote"}
              <span>{t("fwd.fieldRemotePort")}</span>
              <span class="flex gap-2">
                <input
                  type="number"
                  class="w-20 {fieldBad(d, 'port')}"
                  aria-invalid={bad === "port"}
                  data-testid="forward-port"
                  bind:value={drafts[i].listenPort}
                />
                <select
                  class="flex-1 rounded border border-edge bg-panel-alt px-2 py-1 font-mono text-sm text-text outline-none focus:border-accent"
                  aria-label={t("fwd.fieldBind")}
                  bind:value={drafts[i].remoteBind}
                >
                  <option value="127.0.0.1">127.0.0.1</option>
                  <option value="0.0.0.0">0.0.0.0</option>
                </select>
              </span>
            {:else}
              <span>{t("fwd.fieldListenPort")}</span>
              <input
                type="number"
                class="w-full {fieldBad(d, 'port')}"
                aria-invalid={bad === "port"}
                data-testid="forward-port"
                bind:value={drafts[i].listenPort}
              />
            {/if}
            {#if d.kind !== "dynamic"}
              <span>{d.kind === "remote" ? t("fwd.fieldDestLocal") : t("fwd.fieldDest")}</span>
              <span class="flex gap-2">
                <input
                  class="min-w-0 flex-1 {fieldBad(d, 'host')}"
                  aria-invalid={bad === "host"}
                  data-testid="forward-host"
                  spellcheck="false"
                  placeholder="10.1.30.42"
                  bind:value={drafts[i].destHost}
                />
                <input
                  type="number"
                  class="w-20 {fieldBad(d, 'destPort')}"
                  aria-invalid={bad === "destPort"}
                  data-testid="forward-dest-port"
                  bind:value={drafts[i].destPort}
                />
              </span>
            {/if}
            <span></span>
            <button
              type="button"
              class="justify-self-start text-caption text-danger hover:underline"
              data-testid="forward-remove"
              onclick={() => remove(d.id)}
            >
              {t("fwd.delete")}
            </button>
          </div>
        {/if}
      </li>
    {/each}
  </ul>
{/if}
<button type="button" class="mb-2 flex items-center gap-1 text-xs text-accent hover:underline" data-testid="forward-add" onclick={add}>
  <Icon name="plus" size={12} />{t("fwd.addRule")}
</button>
{#if submitted && drafts.some((d) => draftProblem(d) !== null)}
  <p class="-mt-1 mb-2 text-meta text-danger">{t("fwd.errFields")}</p>
{/if}
<p class="mb-3 text-meta text-muted" use:tooltip={t("fwd.autoStartHint")}>{t("fwd.autoStartLine")}</p>
