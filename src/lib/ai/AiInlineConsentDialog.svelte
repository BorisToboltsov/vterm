<script lang="ts">
  // Consent for inline AI completion (v1.37). The chat's consent previews the
  // exact context of one send; a completion fires on a pause in typing, so this
  // one explains the *shape* of what leaves — the current line, plus the recent
  // tail when that scope is on — and lasts for the session (per endpoint).
  import Modal from "../ui/Modal.svelte";
  import Icon from "../ui/Icon.svelte";
  import { t } from "../i18n";
  import type { CompletionScope } from "./aicomplete";

  let {
    open = false,
    endpointName,
    endpointUrl,
    scope = "line+tail",
    preview = "",
    onconfirm,
    oncancel,
  }: {
    open?: boolean;
    endpointName: string;
    endpointUrl: string;
    scope?: CompletionScope;
    /** The current line (and tail), already redacted. */
    preview?: string;
    onconfirm?: () => void;
    oncancel?: () => void;
  } = $props();

  const tail = $derived(scope === "line+tail" ? t("ai.consent.inlineTail", { count: "20" }) : "");
</script>

<Modal {open} title={t("ai.consent.inlineTitle")} width="w-[30rem]" onclose={oncancel}>
  <div class="space-y-3 text-xs" data-testid="ai-inline-consent">
    <p class="text-muted">{t("ai.consent.inlineSummary", { tail })}</p>

    <div class="flex items-center gap-2 rounded border border-edge bg-panel-alt px-2 py-1.5">
      <span class="h-1.5 w-1.5 shrink-0 rounded-full bg-ok"></span>
      <span class="truncate font-mono text-meta text-text">{endpointName}</span>
      <span class="ml-auto truncate text-meta text-muted">{endpointUrl}</span>
    </div>

    {#if preview}
      <div class="overflow-hidden rounded border border-edge bg-panel-alt">
        <div class="border-b border-edge px-2 py-1 text-caption text-muted">
          {scope === "line+tail"
            ? t("settings.aiInlineContextTail", { count: "20" })
            : t("settings.aiInlineContextLine")}
        </div>
        <pre
          data-testid="ai-inline-consent-preview"
          class="max-h-40 overflow-auto whitespace-pre-wrap break-words p-2 font-mono text-meta leading-relaxed text-text"
          >{preview}</pre
        >
      </div>
    {/if}

    <p class="flex items-start gap-1.5 text-meta text-muted">
      <Icon name="lock" size={12} class="mt-0.5 shrink-0 text-accent" />
      <span>{t("ai.consent.inlineNote")}</span>
    </p>
    <p class="text-meta text-muted">{t("ai.consent.inlineSession")}</p>
  </div>

  <div class="mt-4 flex justify-end gap-2">
    <button
      type="button"
      class="rounded px-3 py-1 text-sm text-muted hover:text-text"
      onclick={() => oncancel?.()}
    >
      {t("common.cancel")}
    </button>
    <button
      type="button"
      data-testid="ai-inline-consent-confirm"
      class="flex items-center gap-1 rounded bg-accent px-3 py-1 text-sm text-panel-alt hover:bg-accent-hover"
      onclick={() => onconfirm?.()}
    >
      <Icon name="arrowRight" size={13} />
      {t("ai.consent.send")}
    </button>
  </div>
</Modal>
