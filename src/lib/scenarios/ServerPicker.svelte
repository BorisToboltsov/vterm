<script lang="ts">
  // The servers a recipe runs on, as the recipe's card shows them (ADR 0091):
  // by folder — a folder row collapses its group — each server a dot of its
  // session's state (open, or opened for the run; the meaning in a tooltip),
  // its alias, a prod chip. A picked row stands out. The filter field is the
  // card's: the picker only takes its text.
  import { tooltip } from "../actions/tooltip";
  import { isProdServer } from "../ai/aiexec";
  import { t } from "../i18n";
  import { defaultUser } from "../servers/logins";
  import type { ServerProfile } from "../types";
  import Icon from "../ui/Icon.svelte";

  let {
    servers,
    selected = $bindable([]),
    connected,
    query = $bindable(""),
  }: {
    servers: ServerProfile[];
    /** Ids of the servers picked. */
    selected?: string[];
    /** Servers whose session is open now. */
    connected: ReadonlySet<string>;
    /** The filter text, owned by the card's header. */
    query?: string;
  } = $props();

  const shown = $derived(
    servers.filter((s) => {
      const q = query.trim().toLowerCase();
      return !q || [s.alias, s.host, s.group ?? "", ...s.tags].some((x) => x.toLowerCase().includes(q));
    }),
  );
  const folders = $derived.by(() => {
    const out = new Map<string, ServerProfile[]>();
    for (const s of shown) out.set(s.group ?? "", [...(out.get(s.group ?? "") ?? []), s]);
    return [...out.entries()].sort(([a], [b]) => (a === "" ? 1 : b === "" ? -1 : a.localeCompare(b)));
  });

  let closed = $state.raw<ReadonlySet<string>>(new Set());

  function toggle(id: string) {
    selected = selected.includes(id) ? selected.filter((x) => x !== id) : [...selected, id];
  }
</script>

{#snippet row(s: ServerProfile, pad: string)}
  {@const prod = isProdServer(s)}
  {@const online = connected.has(s.id)}
  <label
    class="flex h-6 cursor-pointer items-center gap-2 border-b border-edge/40 px-2 {pad} text-xs hover:bg-edge/30 {selected.includes(s.id) ? 'bg-accent/10' : ''}"
    data-testid="target-row"
  >
    <input type="checkbox" class="accent-accent" checked={selected.includes(s.id)} onchange={() => toggle(s.id)} />
    <span class="min-w-0 truncate text-text">{s.alias}</span>
    {#if prod}<span class="shrink-0 rounded bg-danger/15 px-1 text-caption text-danger">prod</span>{/if}
    <span class="min-w-0 flex-1 truncate text-meta text-muted">{defaultUser(s)}@{s.host}{s.port === 22 ? "" : `:${s.port}`}</span>
    <span
      class="h-2 w-2 shrink-0 rounded-full {online ? 'bg-ok' : 'border border-muted'}"
      use:tooltip={online ? t("scenarios.picker.sessionOpen") : t("scenarios.picker.willConnect")}
    ></span>
  </label>
{/snippet}

<div class="flex min-h-0 flex-col" data-testid="server-picker">
  <div class="max-h-56 min-h-0 overflow-y-auto rounded border border-edge">
    {#if servers.length === 0}
      <div class="px-2 py-2 text-xs text-muted">{t("scenarios.targets.none")}</div>
    {/if}
    {#each folders as [folder, list] (folder)}
      {#if folder}
        {@const open = !closed.has(folder)}
        <button
          type="button"
          class="flex h-6 w-full items-center gap-1.5 border-b border-edge/50 bg-panel-alt px-2 text-left text-meta text-muted hover:text-text"
          aria-expanded={open}
          data-testid="picker-folder"
          onclick={() => {
            const next = new Set(closed);
            if (next.has(folder)) next.delete(folder);
            else next.add(folder);
            closed = next;
          }}
        >
          <Icon name={open ? "chevronDown" : "chevronRight"} size={12} />
          <Icon name="folder" size={11} />{folder}
          <span class="ml-auto">{list.filter((s) => selected.includes(s.id)).length}/{list.length}</span>
        </button>
        {#if open}
          {#each list as s (s.id)}{@render row(s, "pl-4")}{/each}
        {/if}
      {:else}
        {#each list as s (s.id)}{@render row(s, "")}{/each}
      {/if}
    {/each}
  </div>
</div>
