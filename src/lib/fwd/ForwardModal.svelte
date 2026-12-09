<script lang="ts">
  // The rule editor of the forwarding panel (ADR 0088): one rule, its kind,
  // ports and destination — with the `ssh` command that would raise it, so the
  // rule never reads as magic. The edit happens on a copy; the parent decides
  // what a save means (the panel sends the whole list, the form keeps a draft).
  import { t } from "../i18n";
  import ForwardDiagram from "./ForwardDiagram.svelte";
  import InfoHint from "../ui/InfoHint.svelte";
  import Modal from "../ui/Modal.svelte";
  import SegmentedControl from "../ui/SegmentedControl.svelte";
  import {
    draftProblem,
    forwardsProblem,
    sshEquivalent,
    type ForwardDraft,
  } from "../servers/forwards";
  import type { ForwardKind } from "../types";

  let {
    open = $bindable(false),
    rule,
    others = [],
    sshTarget = "",
    onsave,
    onclose,
  }: {
    open?: boolean;
    /** The rule to edit; the fields write into a copy, `rule` itself is safe. */
    rule: ForwardDraft;
    /** The rules this one must not collide with (the same port, the same side). */
    others?: ForwardDraft[];
    /** `user@host` for the ssh line; empty hides it. */
    sshTarget?: string;
    /** Save asked for, with every field valid; the parent closes. */
    onsave?: (rule: ForwardDraft) => void;
    onclose?: () => void;
  } = $props();

  // A fresh copy per rule; the panel re-keys the dialog when the rule changes,
  // so the initial value is exactly the rule's own.
  // svelte-ignore state_referenced_locally
  let form = $state<ForwardDraft>({ ...rule });
  let submitted = $state(false);

  const kindOptions = $derived<{ value: ForwardKind; label: string }[]>([
    { value: "local", label: t("fwd.kindLocal") },
    { value: "remote", label: t("fwd.kindRemote") },
    { value: "dynamic", label: t("fwd.kindSocks") },
  ]);

  const bad = $derived(submitted ? draftProblem(form) : null);
  const clash = $derived(
    submitted && draftProblem(form) === null && forwardsProblem([form, ...others]) === "clash",
  );

  /** The border of one field: red when the submit found it wrong. */
  const fieldBad = (field: "port" | "host" | "destPort") =>
    `rounded border bg-panel px-2 py-1 font-mono text-sm text-text outline-none focus:border-accent ${
      bad === field ? "border-danger" : "border-edge"
    }`;

  function save() {
    submitted = true;
    if (draftProblem(form) !== null || forwardsProblem([form, ...others]) !== null) return;
    onsave?.(form);
  }

  function close() {
    submitted = false;
    onclose?.();
  }

  /** The ssh command the rule stands for, shown as the editor's explanation. */
  const sshLine = $derived(
    sshTarget
      ? sshEquivalent({ ...form, listenPort: Number(form.listenPort), destPort: Number(form.destPort) }, sshTarget)
      : "",
  );

  /** The diagram's right card names the server; `user@host` loses its user. */
  const serverName = $derived(sshTarget.split("@").pop() || "");
</script>

<Modal {open} title={t("fwd.ruleTitle")} width="w-[26rem]" showClose onclose={close}>
  <div class="mb-2"><SegmentedControl bind:value={form.kind} options={kindOptions} label={t("fwd.ruleTitle")} testid="fwd-kind" /></div>

  <ForwardDiagram
    kind={form.kind}
    listenPort={Number(form.listenPort)}
    remoteBind={form.remoteBind}
    destHost={form.destHost}
    destPort={Number(form.destPort)}
    serverName={serverName}
  />

  {#if form.kind === "local"}
    <p class="mb-1 mt-2 text-meta text-muted">{t("fwd.hintLocal")}</p>
  {:else if form.kind === "remote"}
    <p class="mb-1 mt-2 text-meta text-muted">{t("fwd.hintRemote")}</p>
  {:else}
    <p class="mb-1 mt-2 text-meta text-muted">{t("fwd.hintSocks")}</p>
  {/if}

  <div class="mt-2">
    {#if form.kind === "remote"}
      <span class="mb-1 block text-xs text-muted">{t("fwd.fieldRemotePort")}</span>
      <div class="flex gap-2">
        <input
          type="number"
          class="w-24 {fieldBad('port')}"
          aria-invalid={bad === "port"}
          data-testid="fwd-port"
          bind:value={form.listenPort}
        />
        <select
          class="flex-1 rounded border border-edge bg-panel px-2 py-1 font-mono text-sm text-text outline-none focus:border-accent"
          aria-label={t("fwd.fieldBind")}
          bind:value={form.remoteBind}
        >
          <option value="127.0.0.1">127.0.0.1</option>
          <option value="0.0.0.0">0.0.0.0</option>
        </select>
      </div>
      <p class="mt-1 flex items-center gap-1 text-meta text-muted">
        {t("fwd.hintGatewayPorts")}<InfoHint text={t("fwd.hintGatewayPortsLong")} />
      </p>
    {:else}
      <span class="mb-1 block text-xs text-muted">{t("fwd.fieldListenPort")}</span>
      <input
        type="number"
        class="w-full {fieldBad('port')}"
        aria-invalid={bad === "port"}
        data-testid="fwd-port"
        bind:value={form.listenPort}
      />
    {/if}
  </div>

  {#if form.kind !== "dynamic"}
    <div class="mt-2">
      <span class="mb-1 block text-xs text-muted">
        {form.kind === "remote" ? t("fwd.fieldDestLocal") : t("fwd.fieldDest")}
      </span>
      <div class="flex gap-2">
        <input
          class="min-w-0 flex-1 {fieldBad('host')}"
          aria-invalid={bad === "host"}
          data-testid="fwd-host"
          spellcheck="false"
          placeholder="10.1.30.42"
          bind:value={form.destHost}
        />
        <input
          type="number"
          class="w-24 {fieldBad('destPort')}"
          aria-invalid={bad === "destPort"}
          data-testid="fwd-dest-port"
          bind:value={form.destPort}
        />
      </div>
      {#if form.kind === "local"}<p class="mt-1 text-meta text-muted">{t("fwd.hintDest")}</p>{/if}
    </div>
  {/if}

  {#if sshLine}
    <p class="mt-3 overflow-x-auto rounded border border-edge bg-panel px-2 py-1 font-mono text-meta text-muted" data-testid="fwd-ssh">{sshLine}</p>
  {/if}

  <label class="mt-3 flex items-center gap-2 text-xs text-text">
    <input type="checkbox" class="accent-accent" bind:checked={form.enabled} data-testid="fwd-enabled" />
    {t("fwd.autoStart")}
  </label>

  {#if bad === "port" || bad === "destPort"}
    <p class="mt-2 text-meta text-danger">{t("fwd.errPort")}</p>
  {:else if bad === "host"}
    <p class="mt-2 text-meta text-danger">{t("fwd.errHost")}</p>
  {/if}
  {#if clash}
    <p class="mt-2 text-meta text-danger">{t("fwd.errClash")}</p>
  {/if}

  <div class="mt-3 flex items-center justify-end gap-2 border-t border-edge pt-3">
    <button type="button" class="rounded px-3 py-1 text-sm text-muted hover:text-text" onclick={close}>{t("common.cancel")}</button>
    <button type="button" class="rounded bg-accent px-3 py-1 text-sm text-panel-alt hover:bg-accent-hover" data-testid="fwd-save" onclick={save}>{t("common.save")}</button>
  </div>
</Modal>
