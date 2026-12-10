<script lang="ts">
  // "New scenario" (ADR 0092): which kind it is — a recipe or a playbook — and
  // the description form for a recipe, the name and the phrase for a playbook.
  // The file is written by the caller's `oncreate`, which also opens it in the
  // editor and picks it in the list; this only says what was asked for.
  import { t } from "../i18n";
  import Modal from "../ui/Modal.svelte";
  import HeaderForm from "./HeaderForm.svelte";
  import type { RecipeMeta } from "./recipe";

  let {
    open,
    kind,
    onkind,
    oncreate,
    onclose,
  }: {
    open: boolean;
    /** What is being made; the «+» menu picks the first one. */
    kind: "recipe" | "playbook";
    onkind: (kind: "recipe" | "playbook") => void;
    /** The recipe's description, or the playbook's name and phrase. */
    oncreate: (ask: { kind: "recipe"; meta: RecipeMeta } | { kind: "playbook"; name: string; description: string }) => void;
    onclose: () => void;
  } = $props();

  const EMPTY: RecipeMeta = { name: "", description: "", os: [], sudo: false, check: false, params: [] };

  let playbookName = $state("");
  let playbookDescription = $state("");

  $effect.pre(() => {
    if (!open) return;
    playbookName = "";
    playbookDescription = "";
  });

  const field = "w-full rounded border border-edge bg-panel px-2 py-1 text-sm text-text outline-none focus:border-accent";
</script>

<Modal {open} title={t("scenarios.new.title")} width="w-[46rem]" showClose {onclose}>
  {#if open}
    <div class="space-y-3">
      <div class="flex items-center gap-1.5 text-xs" role="radiogroup" aria-label={t("scenarios.new.kind")}>
        <span class="text-muted">{t("scenarios.new.kind")}:</span>
        {#each [["recipe", t("scenarios.menu.newRecipe")], ["playbook", t("scenarios.menu.newPlaybook")]] as [id, label] (id)}
          <button
            type="button"
            role="radio"
            aria-checked={kind === id}
            class="rounded border px-2 py-0.5 {kind === id ? 'border-accent/50 bg-accent/10 text-accent' : 'border-edge text-muted hover:bg-edge hover:text-text'}"
            onclick={() => onkind(id as "recipe" | "playbook")}
          >
            {label}
          </button>
        {/each}
      </div>
      {#if kind === "recipe"}
        {#key kind}
          <HeaderForm initial={EMPTY} submitLabel={t("scenarios.new.create")} onsave={(meta) => oncreate({ kind: "recipe", meta })} />
        {/key}
      {:else}
        <form
          class="space-y-2"
          onsubmit={(e) => {
            e.preventDefault();
            if (playbookName.trim()) oncreate({ kind: "playbook", name: playbookName, description: playbookDescription });
          }}
        >
          <label class="block text-xs text-muted" for="new-playbook-name">{t("scenarios.new.name")}</label>
          <input id="new-playbook-name" class={field} bind:value={playbookName} />
          <label class="block text-xs text-muted" for="new-playbook-description">{t("scenarios.new.description")}</label>
          <input id="new-playbook-description" class={field} bind:value={playbookDescription} />
          <p class="text-meta text-muted">{t("scenarios.newPlaybook.hint")}</p>
          <div class="flex justify-end gap-2">
            <button type="button" class="rounded border border-edge px-3 py-1 text-xs text-text" onclick={onclose}>{t("common.cancel")}</button>
            <button type="submit" class="rounded bg-accent px-3 py-1 text-xs text-panel disabled:opacity-40" disabled={!playbookName.trim()}>{t("scenarios.new.create")}</button>
          </div>
        </form>
      {/if}
    </div>
  {/if}
</Modal>
