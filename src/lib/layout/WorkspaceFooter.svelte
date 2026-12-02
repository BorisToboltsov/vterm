<script lang="ts">
  // The workspace action outlives the optional metrics row: a disconnected
  // session or hidden status bar must never remove the way back to the docks.
  import { tooltip } from "../actions/tooltip";
  import { settings } from "../settings/settings.svelte";
  import { cycleDockDisplay, dockDisplay } from "../stores/layout.svelte";
  import { dockDisplayAction } from "./dockui";
  import StatusBar from "../monitoring/StatusBar.svelte";
  import type { SectionId } from "../monitoring/monproblems";
  import Icon from "../ui/Icon.svelte";
  import { t } from "../i18n";

  let { sessionId = null, onopen }: {
    sessionId?: string | null;
    onopen?: (section: SectionId) => void;
  } = $props();
  const action = $derived(dockDisplayAction(dockDisplay.mode));
</script>

<div class="flex min-h-6 shrink-0 items-stretch border-t border-edge bg-panel-alt" data-testid="workspace-footer">
  {#if settings.showStatusBar && sessionId}
    <StatusBar {sessionId} {onopen} />
  {/if}
  <button
    type="button"
    data-testid="dock-display-toggle"
    data-mode={dockDisplay.mode}
    class="ml-auto flex w-9 shrink-0 items-center justify-center self-stretch border-l border-edge hover:text-text {dockDisplay.mode === 'normal' ? 'text-muted' : 'bg-accent/10 text-accent'}"
    use:tooltip={t(action.label)}
    aria-label={t(action.label)}
    onclick={cycleDockDisplay}
  >
    <Icon name={action.icon} size={16} strokeWidth={1.5} />
  </button>
</div>
