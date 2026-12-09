<script lang="ts">
  // The session's forwarding panel (ADR 0088): the host's rules with their live
  // states — raised with the session or by hand, stopped the same way. The
  // states come as one snapshot: pushed on `fwd://state/{sid}`, read whole on
  // opening and on coming back to the panel. Editing goes through ForwardModal
  // and `set_server_forwards`; the backend brings the live session to what was
  // saved, so the panel never starts or stops rules behind its own back.
  import { t } from "../i18n";
  import ConfirmDialog from "../ui/ConfirmDialog.svelte";
  import EmptyState from "../ui/EmptyState.svelte";
  import FilterField from "../ui/FilterField.svelte";
  import Icon from "../ui/Icon.svelte";
  import { tooltip } from "../actions/tooltip";
  import { fwdList, fwdStart, fwdStop, onFwdState, setServerForwards } from "../api";
  import { notifyError, notifySuccess } from "../stores/toasts.svelte.ts";
  import { singleFlight } from "../ui/poll";
  import { KIND_KEYS, newForwardDraft, routeText, ruleOf, whyKey, type ForwardDraft } from "../servers/forwards";
  import ForwardModal from "./ForwardModal.svelte";
  import type { ForwardRule, ForwardState } from "../types";

  let {
    sessionId,
    visible = false,
    sessionReady = false,
    ssh = true,
    serverId = null,
    sshTarget = "",
  }: {
    sessionId: string;
    visible?: boolean;
    sessionReady?: boolean;
    /** False on a local tab: forwarding lives on SSH sessions alone. */
    ssh?: boolean;
    /** The host's profile id — where the panel's edits land. */
    serverId?: string | null;
    /** `user@host` for the editor's ssh line. */
    sshTarget?: string;
  } = $props();

  let states = $state<ForwardState[] | null>(null);
  let filter = $state("");
  /** The rule being added or edited, in the modal. */
  let editing = $state<ForwardDraft | null>(null);
  /** Whether the modal's rule is one that already stands (edit, not add). */
  let editingExisting = $state(false);
  let removing = $state<ForwardState | null>(null);

  const shown = $derived((states ?? []).filter((s) => {
    const needle = filter.trim().toLowerCase();
    if (!needle) return true;
    return `${routeText(s)} ${t(KIND_KEYS[s.kind])} ${s.destHost}`.toLowerCase().includes(needle);
  }));
  const activeCount = $derived((states ?? []).filter((s) => s.state === "active").length);

  const refresh = singleFlight(() =>
    fwdList(sessionId)
      .then((all) => {
        states = all;
      })
      .catch(() => {
        states = [];
      }),
  );

  // Hear every state change of this session's rules — also while the panel is
  // off-screen: the states are pushed, not polled, and cost nothing to keep.
  $effect(() => {
    const sid = sessionId;
    states = null;
    filter = "";
    let unlisten: (() => void) | null = null;
    let alive = true;
    void onFwdState(sid, (all) => (states = all)).then((un) => {
      if (alive) unlisten = un;
      else un();
    });
    return () => {
      alive = false;
      unlisten?.();
    };
  });

  // Coming back to the panel (or the session coming up) reads the states once:
  // the event only speaks to the window that shows the tab, and this window
  // might have been elsewhere while things changed.
  $effect(() => {
    if (visible && sessionReady && ssh) void refresh();
  });

  async function toggle(s: ForwardState) {
    try {
      const run = s.state === "active" ? fwdStop : fwdStart;
      states = await run(sessionId, s.id);
      if (s.state === "active") notifySuccess(t("fwd.stopped"));
      else notifySuccess(t("fwd.started"));
    } catch {
      notifyError(t("fwd.opFailed"), { source: "fwd", sessionId });
    }
  }

  function add() {
    editingExisting = false;
    editing = newForwardDraft();
  }

  function edit(s: ForwardState) {
    editingExisting = true;
    editing = {
      id: s.id,
      kind: s.kind,
      enabled: s.enabled,
      listenPort: s.listenPort,
      remoteBind: s.remoteBind,
      destHost: s.destHost,
      destPort: s.destPort,
    };
  }

  /** The whole list as it stands — read from the state, not the derived: an
   *  async handler's read of a `$derived` is the toolchain's business, the
   *  state's is everybody's. */
  function allRules(): ForwardRule[] {
    return (states ?? []).map((s) => ({
      id: s.id,
      kind: s.kind,
      enabled: s.enabled,
      listenPort: s.listenPort,
      remoteBind: s.remoteBind,
      destHost: s.destHost,
      destPort: s.destPort,
    }));
  }

  /** The modal's rule, applied to the whole list — the backend does the rest. */
  async function saveRule(draft: ForwardDraft) {
    if (!serverId) return;
    const next = editingExisting
      ? allRules().map((r) => (r.id === draft.id ? ruleOf(draft) : r))
      : [...allRules(), ruleOf(draft)];
    editing = null;
    try {
      await setServerForwards(serverId, next);
      states = await fwdList(sessionId);
    } catch {
      notifyError(t("fwd.opFailed"), { source: "fwd", sessionId });
    }
  }

  async function removeRule() {
    const gone = removing;
    removing = null;
    if (!serverId || !gone) return;
    try {
      await setServerForwards(
        serverId,
        allRules().filter((r) => r.id !== gone.id),
      );
      states = await fwdList(sessionId);
    } catch {
      notifyError(t("fwd.opFailed"), { source: "fwd", sessionId });
    }
  }
</script>

{#if !ssh}
  <EmptyState icon="network" title={t("fwd.sshOnly")} hint={t("fwd.sshOnlyHint")} />
{:else if states === null}
  <EmptyState icon="network" title={t("fwd.checking")} />
{:else if states.length === 0}
  <EmptyState icon="network" title={t("fwd.noRules")} hint={t("fwd.noRulesHint")}>
    <button
      type="button"
      class="rounded bg-edge px-3 py-1 text-sm hover:bg-accent hover:text-panel-alt"
      data-testid="fwd-add-empty"
      onclick={add}>{t("fwd.add")}</button
    >
  </EmptyState>
{:else}
  <div class="flex h-full min-h-0 flex-col" data-testid="fwd-panel">
    <header class="flex items-center gap-2 border-b border-edge px-2.5 py-1.5">
      <span class="text-caption uppercase tracking-wider text-muted">{t("fwd.rules")}</span>
      <span class="rounded bg-edge px-1.5 text-caption tabular-nums text-muted">{states.length}</span>
      {#if activeCount > 0}
        <span class="rounded bg-ok/15 px-1.5 text-caption tabular-nums text-ok">{activeCount}</span>
      {/if}
      <span class="ml-auto"></span>
      <FilterField
        bind:value={filter}
        placeholder={t("fwd.filter")}
        label={t("fwd.filter")}
        shown={filter ? shown.length : null}
        total={states.length}
        testid="fwd-filter"
      />
      <button
        type="button"
        class="flex items-center gap-1 rounded bg-accent px-2 py-1 text-meta text-panel-alt hover:bg-accent-hover"
        data-testid="fwd-add"
        onclick={add}
      >
        <Icon name="plus" size={12} />{t("fwd.add")}
      </button>
    </header>

    <div class="min-h-0 flex-1 overflow-y-auto">
      <table class="w-full border-collapse">
        <thead>
          <tr class="border-b border-edge text-left text-meta font-normal text-muted">
            <th class="px-2.5 py-1 font-normal">{t("fwd.colState")}</th>
            <th class="px-2.5 py-1 font-normal">{t("fwd.colType")}</th>
            <th class="px-2.5 py-1 font-normal">{t("fwd.colRoute")}</th>
            <th class="px-2.5 py-1 text-right font-normal"></th>
          </tr>
        </thead>
        <tbody>
          {#each shown as s (s.id)}
            <tr class="border-b border-edge last:border-b-0 hover:bg-edge" data-testid="fwd-row">
              <td class="px-2.5 py-1.5">
                <span class="flex items-center gap-1.5 whitespace-nowrap">
                  {#if s.state === "active"}
                    <span class="h-2 w-2 rounded-full bg-ok"></span>
                    <span class="text-meta text-ok">{t("fwd.stateActive")}</span>
                  {:else if s.state === "failed"}
                    <span class="h-2 w-2 rounded-full bg-bad"></span>
                    <span class="text-meta text-bad" use:tooltip={t("fwd.stateFailed")}>{t(whyKey(s.why) ?? "fwd.stateFailed")}</span>
                  {:else}
                    <span class="h-2 w-2 rounded-full bg-muted"></span>
                    <span class="text-meta text-muted">{t("fwd.stateStopped")}</span>
                  {/if}
                </span>
              </td>
              <td class="px-2.5 py-1.5">
                <span class="rounded bg-edge px-1.5 text-caption text-muted">{t(KIND_KEYS[s.kind])}</span>
              </td>
              <td class="px-2.5 py-1.5 font-mono text-xs text-text" title={t("fwd.conns", { count: s.connections })}>
                {routeText(s)}
                {#if s.connections > 0}
                  <span class="ml-1 text-caption tabular-nums text-muted">· {s.connections}</span>
                {/if}
              </td>
              <td class="px-2.5 py-1.5 text-right">
                <span class="flex items-center justify-end gap-1">
                  {#if s.state === "active"}
                    <button
                      type="button"
                      class="rounded p-1 text-muted hover:bg-edge hover:text-text"
                      aria-label={t("fwd.stop")}
                      data-testid="fwd-stop"
                      use:tooltip={t("fwd.stop")}
                      onclick={() => void toggle(s)}><Icon name="stop" size={13} /></button
                    >
                  {:else}
                    <button
                      type="button"
                      class="rounded p-1 text-accent hover:bg-edge"
                      aria-label={t("fwd.start")}
                      data-testid="fwd-start"
                      use:tooltip={t("fwd.start")}
                      onclick={() => void toggle(s)}><Icon name="play" size={13} /></button
                    >
                  {/if}
                  <button
                    type="button"
                    class="rounded p-1 text-muted hover:bg-edge hover:text-accent"
                    aria-label={t("fwd.edit")}
                    use:tooltip={t("fwd.edit")}
                    onclick={() => edit(s)}><Icon name="pencil" size={13} /></button
                  >
                  <button
                    type="button"
                    class="rounded p-1 text-muted hover:bg-edge hover:text-danger"
                    aria-label={t("fwd.delete")}
                    data-testid="fwd-delete"
                    use:tooltip={t("fwd.delete")}
                    onclick={() => (removing = s)}><Icon name="trash" size={13} /></button
                  >
                </span>
              </td>
            </tr>
          {/each}
        </tbody>
      </table>
    </div>
  </div>
{/if}

{#if editing}
  {@const being = editing}
  {#key being.id}
    <ForwardModal
      open
      rule={being}
      others={allRules().filter((r) => r.id !== being.id).map((r) => ({ ...r }))}
      {sshTarget}
      onsave={(rule) => void saveRule(rule)}
      onclose={() => (editing = null)}
    />
  {/key}
{/if}

{#if removing}
  <ConfirmDialog
    open
    title={t("fwd.removeTitle")}
    confirmLabel={t("common.delete")}
    danger
    onconfirm={() => void removeRule()}
    oncancel={() => (removing = null)}>{t("fwd.removeBody", { route: routeText(removing) })}</ConfirmDialog
  >
{/if}
