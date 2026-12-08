<script lang="ts">
  // Quick ask (v1.37): the assistant over the current terminal, not in a dock.
  //
  // It is a second view of the same per-session chat: messages, streaming and the
  // dialog loop live in stores/aichat, and the send path is the same startChat +
  // consent + redaction as the dock. What this adds is the surface — a panel
  // anchored to the bottom of the terminal, with the terminal still visible above
  // it, and actions that put a proposed command on the prompt without running it.
  import { tick } from "svelte";
  import { tooltip } from "../actions/tooltip";
  import { settings } from "../settings/settings.svelte";
  import {
    activeEndpoint,
    aiReady,
    defaultPrompt,
    effectiveExecMode,
    resolvePromptContent,
    usageSummary,
    type AiExecMode,
  } from "./ai";
  import {
    buildContext,
    contextSummary,
    textLines,
    type BuiltContext,
    type ContextTiers,
    type RawContext,
  } from "./aicontext";
  import { buildSystemPrompt, resolveReplyLanguage, type PromptVars } from "./aicore";
  import { parseChatSegments } from "./aiexec";
  import { ASK_PRESETS, chatBusy } from "./aiask";
  import {
    aiChatState,
    getChat,
    startChat,
    stopChat,
    confirmDialogStep,
    skipDialogStep,
    type SessionChat,
  } from "../stores/aichat.svelte";
  import { renderMarkdown } from "../markdown/markdown";
  import { mdLinks } from "../actions/mdlinks";
  import AiConsentDialog from "./AiConsentDialog.svelte";
  import Icon from "../ui/Icon.svelte";
  import { writeClipboard } from "../app/clipboard";
  import { notifySuccess, notifyInfo } from "../stores/toasts.svelte";
  import { diag, swallowed } from "../api/diag";
  import { aboutSession } from "../stores/diag.svelte";
  import { t } from "../i18n";

  let {
    open = false,
    sessionId,
    title = "",
    getContext,
    chatPromptId = null,
    serverExecMode = null,
    prod = false,
    noAi = false,
    isLocal = false,
    promptVars = {},
    selectionLines = 0,
    hasRecording = false,
    onclose,
    onOpenDock,
    onInsert,
  }: {
    open?: boolean;
    sessionId: string;
    /** The session's label (server alias) in the header. */
    title?: string;
    /** Reads the live session context (impure); omitted when there is none. */
    getContext?: () => Promise<RawContext> | RawContext;
    chatPromptId?: string | null;
    serverExecMode?: AiExecMode | null;
    prod?: boolean;
    noAi?: boolean;
    isLocal?: boolean;
    promptVars?: PromptVars;
    selectionLines?: number;
    hasRecording?: boolean;
    onclose: () => void;
    onOpenDock?: () => void;
    /** Put a proposed command on the terminal prompt, without running it. */
    onInsert?: (block: string) => void;
  } = $props();

  const EMPTY_CHAT: SessionChat = {
    messages: [],
    executed: {},
    streaming: false,
    error: null,
    dialogStep: 0,
    dialogRunning: false,
    pending: null,
    ask: null,
    attachment: null,
    context: { includeBuffer: false, includeRecording: false, includeMetadata: false },
  };
  $effect(() => {
    getChat(sessionId);
  });
  const chat = $derived(aiChatState.map[sessionId] ?? EMPTY_CHAT);
  const messages = $derived(chat.messages);
  const streaming = $derived(chat.streaming);
  const error = $derived(chat.error);
  const pending = $derived(chat.pending);
  const busy = $derived(chatBusy(chat));
  const attachment = $derived(chat.attachment);

  let input = $state("");
  let attach = $state(true);
  let consent = $state<{ question: string; built: BuiltContext; attached: boolean } | null>(null);
  let scrollEl = $state<HTMLElement>();
  let inputEl = $state<HTMLTextAreaElement>();

  const ready = $derived(aiReady(settings.ai));
  const endpoint = $derived(activeEndpoint(settings.ai));
  const canAttach = $derived(ready && !!getContext && !noAi);
  const execMode = $derived(effectiveExecMode(serverExecMode, settings.ai.execMode));
  const canExecute = $derived(ready && execMode !== "suggest" && !noAi);
  const summary = $derived(
    attach && canAttach
      ? contextSummary({
          attached: !!attachment,
          selectionLines,
          tiers: chat.context,
          hasRecording,
        })
          .map((p) => t(p.key, p.params))
          .join(" + ")
      : "",
  );
  const NO_TIERS: ContextTiers = { includeBuffer: false, includeRecording: false, includeMetadata: false };

  // Focus the question when the panel opens, and keep the newest turn in view.
  $effect(() => {
    if (!open) return;
    void tick().then(() => inputEl?.focus());
  });
  $effect(() => {
    void messages.length;
    void messages[messages.length - 1]?.content;
    void tick().then(() => {
      if (scrollEl) scrollEl.scrollTop = scrollEl.scrollHeight;
    });
  });

  async function send() {
    const att = noAi ? null : attachment;
    const text = input.trim() || (att ? t(ASK_PRESETS[att.source].question) : "");
    if (!text || busy || !ready || consent) return;
    const tiers = attach && !!getContext && !noAi;
    if (att || tiers) {
      let raw: RawContext = {};
      if (tiers && getContext) {
        try {
          raw = await getContext();
        } catch (e) {
          swallowed("ai", "the context was not collected: it is sent without it", e, "warn");
          raw = {};
        }
      }
      const attached = att ? { header: ASK_PRESETS[att.source].header, text: att.context } : undefined;
      const built = buildContext(raw, tiers ? chat.context : NO_TIERS, attached);
      if (built.text) {
        consent = { question: text, built, attached: !!att };
        return;
      }
    }
    doSend(text, "");
  }

  function confirmConsent() {
    if (!consent) return;
    const { question, built, attached } = consent;
    consent = null;
    diag.info(
      "ai",
      "context sent with consent",
      { lines: built.lines, masked: built.redactions, sources: built.sources.join(",") },
      { ...aboutSession(sessionId), code: "consent-given" },
    );
    if (doSend(question, built.text) && attached) chat.attachment = null;
  }

  function cancelConsent() {
    if (consent) {
      diag.info("ai", "context not sent: consent declined", { lines: consent.built.lines }, {
        ...aboutSession(sessionId),
        code: "consent-declined",
      });
    }
    consent = null;
  }

  function doSend(question: string, context: string): boolean {
    // The one-turn rule (aiask.ts): the dock and this overlay share the chat.
    if (chatBusy(chat)) {
      notifyInfo(t("ai.ask.busy"), { source: "ai", sessionId });
      return false;
    }
    input = "";
    void startChat({
      sessionId,
      question,
      context,
      system: buildSystemPrompt(personaPrompt, sessionFacts(context !== ""), promptVars),
      settings: settings.ai,
      execMode,
      prod,
      noAi,
    });
    return true;
  }

  const personaPrompt = $derived(
    resolvePromptContent(settings.ai.prompts.chat, chatPromptId, defaultPrompt("chat")),
  );

  function sessionFacts(hasContext: boolean) {
    return {
      kind: isLocal ? ("local" as const) : ("ssh" as const),
      canExecute,
      execMode,
      prod,
      hasContext,
      replyLanguage: resolveReplyLanguage(settings.ai.replyLanguage, settings.language),
    };
  }

  function copyBlock(block: string) {
    writeClipboard(block);
    notifySuccess(t("ai.exec.copied"), { source: "ai", sessionId });
  }

  function insertBlock(block: string) {
    onInsert?.(block);
  }

  function onKey(e: KeyboardEvent) {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      void send();
    } else if (e.key === "Escape" && !consent) {
      e.preventDefault();
      onclose?.();
    }
  }
</script>

{#if open}
  <div
    class="absolute inset-0 z-30 flex flex-col justify-end"
    data-testid="ai-quick"
    role="presentation"
    onpointerdown={(e) => {
      if (e.target === e.currentTarget) onclose?.();
    }}
  >
    <div class="pointer-events-none absolute inset-0 bg-gradient-to-t from-bg/85 via-bg/25 to-transparent"></div>
    <div
      class="relative mx-2 mb-2 flex max-h-[58%] min-h-64 flex-col overflow-hidden rounded-lg border border-edge bg-panel shadow-2xl"
      data-testid="ai-quick-panel"
    >
      <div class="flex h-9 shrink-0 items-center gap-2 border-b border-edge bg-panel-alt px-2.5">
        <span class="flex items-center gap-1.5 text-xs font-medium text-accent">
          <Icon name="aiMark" size={14} />
          {t("ai.quick.title")}
        </span>
        {#if title}<span class="text-meta text-muted">{title}</span>{/if}
        <span class="min-w-0 flex-1"></span>
        <span
          class="hidden min-w-0 max-w-[46%] truncate rounded-full border border-edge bg-panel px-2 py-0.5 text-meta text-muted sm:block"
          data-testid="ai-quick-context"
        >
          {summary || t("ai.quick.contextOff")}
        </span>
        {#if streaming}
          <span class="flex items-center gap-1 text-meta text-accent" data-testid="ai-quick-streaming">
            <span class="h-1.5 w-1.5 animate-pulse rounded-full bg-accent"></span>
            …
          </span>
        {/if}
        <button
          type="button"
          class="rounded p-1 text-muted hover:bg-edge hover:text-text"
          use:tooltip={t("ai.quick.openDock")}
          aria-label={t("ai.quick.openDock")}
          onclick={() => onOpenDock?.()}
        >
          <Icon name="popOut" size={13} />
        </button>
        <button
          type="button"
          class="rounded p-1 text-muted hover:bg-edge hover:text-text"
          use:tooltip={t("ai.quick.close")}
          aria-label={t("ai.quick.close")}
          onclick={() => onclose?.()}
        >
          <Icon name="close" size={13} />
        </button>
      </div>

      {#if noAi && ready}
        <div class="flex items-center gap-1 border-b border-edge bg-panel px-2 py-1 text-meta text-muted">
          <Icon name="lock" size={12} />
          {t("ai.noAiBanner")}
        </div>
      {/if}

      <div
        bind:this={scrollEl}
        class="min-h-0 flex-1 space-y-2 overflow-y-auto p-2 text-xs"
        data-testid="ai-quick-body"
        role="log"
      >
        {#if !ready}
          <p class="py-6 text-center text-meta text-muted">{t("ai.disabledHint")}</p>
        {:else if messages.length === 0}
          <p class="py-6 text-center text-meta text-muted">{t("ai.quick.empty")}</p>
        {/if}
        {#each messages as m, i (i)}
          <div
            class="rounded border border-edge p-2 {m.role === 'user' ? 'bg-panel-alt' : ''}"
            role="article"
          >
            <div class="mb-1 flex items-center gap-1 text-caption uppercase tracking-wider text-muted">
              <span>{m.role === "user" ? t("ai.you") : t("ai.assistant")}</span>
              {#if m.withContext}
                <span class="flex items-center gap-0.5 text-accent" use:tooltip={t("ai.context.attached")}>
                  <Icon name="paperclip" size={10} />
                </span>
              {/if}
            </div>
            {#if m.role === "assistant"}
              {#each parseChatSegments(m.content) as seg, si (si)}
                {#if seg.kind === "text"}
                  <div class="markdown-preview" use:mdLinks>{@html renderMarkdown(seg.content)}</div>
                {:else}
                  <div class="my-1 overflow-hidden rounded border border-edge" data-testid="ai-quick-code">
                    <div class="flex items-center justify-between gap-2 border-b border-edge bg-panel px-2 py-0.5">
                      <span class="text-caption uppercase tracking-wider text-muted">{seg.lang || "code"}</span>
                      <div class="flex items-center gap-1">
                        <button
                          type="button"
                          class="flex items-center gap-0.5 rounded px-1 py-0.5 text-caption text-muted hover:text-text"
                          aria-label={t("ai.quick.copy")}
                          use:tooltip={t("ai.quick.copy")}
                          onclick={() => copyBlock(seg.content)}
                        >
                          <Icon name="copy" size={11} />
                        </button>
                        {#if seg.closed && seg.runnable && sessionId}
                          <button
                            type="button"
                            class="flex items-center gap-0.5 rounded bg-edge px-1.5 py-0.5 text-caption hover:bg-accent hover:text-panel-alt"
                            data-testid="ai-quick-insert"
                            aria-label={t("ai.quick.insert")}
                            use:tooltip={t("ai.quick.insertHint")}
                            onclick={() => insertBlock(seg.content)}
                          >
                            <Icon name="arrowRight" size={11} />
                            {t("ai.quick.insert")}
                          </button>
                        {/if}
                      </div>
                    </div>
                    <pre class="overflow-x-auto p-2 text-meta leading-relaxed text-text"><code
                        >{seg.content}</code
                      ></pre>
                  </div>
                {/if}
              {/each}
              {#if !streaming || i !== messages.length - 1}
                {@const u = usageSummary(m.usage, m.elapsedMs)}
                {#if u}
                  <div class="mt-1.5 flex items-center gap-2.5 whitespace-nowrap border-t border-edge pt-1 text-caption text-muted">
                    {#if u.input}<span>{u.input}</span>{/if}
                    {#if u.output}<span>{u.output}</span>{/if}
                    {#if u.elapsed}<span>{u.elapsed}</span>{/if}
                  </div>
                {/if}
              {/if}
            {:else}
              <div class="whitespace-pre-wrap break-words">{m.content}</div>
            {/if}
          </div>
        {/each}
        {#if error}
          <p class="text-meta text-danger" data-testid="ai-quick-error">{error}</p>
        {/if}
      </div>

      {#if pending}
        <div class="border-t border-edge bg-panel px-2 py-2" data-testid="ai-quick-pending">
          <div class="mb-1 text-caption uppercase tracking-wider text-muted">
            {t("ai.dialog.confirmTitle")}
          </div>
          <pre class="mb-1.5 overflow-x-auto rounded bg-panel-alt p-2 font-mono text-meta text-text"
            >{pending.command}</pre
          >
          <div class="flex justify-end gap-2">
            <button
              type="button"
              class="rounded px-2 py-1 text-meta text-muted hover:text-text"
              onclick={() => skipDialogStep(sessionId)}>{t("ai.dialog.skip")}</button
            >
            <button
              type="button"
              class="flex items-center gap-1 rounded bg-accent px-2 py-1 text-meta text-panel-alt hover:bg-accent-hover"
              onclick={() => confirmDialogStep(sessionId)}
            >
              <Icon name="play" size={12} />
              {t("ai.dialog.run")}
            </button>
          </div>
        </div>
      {/if}

      <div class="shrink-0 border-t border-edge bg-panel-alt p-2">
        {#if attachment}
          <div
            class="mb-1 flex items-center gap-1 rounded border border-edge bg-panel px-1.5 py-0.5 text-meta text-muted"
            data-testid="ai-quick-attachment"
          >
            <Icon name="paperclip" size={11} class="shrink-0 text-accent" />
            <span class="truncate text-text">{t(ASK_PRESETS[attachment.source].label)}</span>
            <span class="shrink-0">· {t("ai.attach.lines", { count: String(textLines(attachment.context)) })}</span>
            <button
              type="button"
              class="ml-auto shrink-0 rounded p-0.5 hover:text-text"
              aria-label={t("ai.attach.remove")}
              use:tooltip={t("ai.attach.remove")}
              onclick={() => (chat.attachment = null)}
            >
              <Icon name="close" size={11} />
            </button>
          </div>
        {/if}
        <div class="flex items-end gap-1.5">
          <button
            type="button"
            class="flex h-[1.375rem] shrink-0 items-center justify-center rounded border border-edge bg-panel px-1.5 disabled:opacity-40 {attach
              ? 'text-accent'
              : 'text-muted hover:text-text'}"
            disabled={!canAttach}
            aria-pressed={attach}
            use:tooltip={t("ai.context.toggleHint")}
            onclick={() => (attach = !attach)}
          >
            <Icon name="paperclip" size={13} />
          </button>
          <textarea
            data-testid="ai-quick-input"
            bind:this={inputEl}
            rows="1"
            placeholder={!ready ? t("ai.disabledHint") : attachment ? t("ai.attach.placeholder") : t("ai.quick.placeholder")}
            disabled={!ready || busy}
            class="min-h-[1.375rem] max-h-24 min-w-0 flex-1 resize-none rounded border border-edge bg-panel px-2 py-1.5 text-xs text-text outline-none focus:border-accent disabled:opacity-50"
            bind:value={input}
            onkeydown={onKey}
          ></textarea>
          {#if streaming}
            <button
              type="button"
              data-testid="ai-quick-stop"
              class="flex h-[1.375rem] shrink-0 items-center gap-1 rounded border border-edge bg-panel px-2 text-caption text-muted hover:text-text"
              use:tooltip={t("ai.quick.stop")}
              onclick={() => stopChat(sessionId)}
            >
              <Icon name="stop" size={11} />
            </button>
          {:else}
            <button
              type="button"
              data-testid="ai-quick-send"
              class="flex h-[1.375rem] shrink-0 items-center justify-center rounded bg-accent px-2 text-panel-alt hover:bg-accent-hover disabled:opacity-50"
              disabled={!ready || busy || (input.trim() === "" && !attachment)}
              aria-label={t("ai.send")}
              use:tooltip={t("ai.send")}
              onclick={() => void send()}
            >
              <Icon name="arrowRight" size={13} />
            </button>
          {/if}
        </div>
        <div class="mt-1 flex items-center justify-between gap-2 text-meta text-muted">
          <span>{t("ai.quick.enter")} · {t("ai.quick.shiftEnter")} · {t("ai.quick.esc")}</span>
          {#if messages.length > 1}<span>{t("ai.quick.historyHint")}</span>{/if}
        </div>
      </div>
    </div>
  </div>

  <AiConsentDialog
    open={consent !== null && !!endpoint}
    context={consent?.built ?? { text: "", lines: 0, redactions: 0, sources: [] }}
    endpointName={endpoint?.name ?? ""}
    endpointUrl={endpoint?.baseUrl ?? ""}
    onconfirm={confirmConsent}
    oncancel={cancelConsent}
  />
{/if}
