<script lang="ts">
  // The quick scenarios of one row of the server tree (ADR 0093): the recipes
  // whose names the row's menu offers. One dialog for a server and for a
  // folder — what it saves is the row's list; choosing a name in the menu
  // opens the recipe with the row's servers and runs nothing.
  import { t } from "../i18n";
  import FilterField from "../ui/FilterField.svelte";
  import Icon from "../ui/Icon.svelte";
  import Modal from "../ui/Modal.svelte";
  import { itemName, type LibraryRecipe } from "./recipelib";

  let {
    open,
    /** What the row is: its name, and the recipes it offers today. */
    row,
    recipes,
    onsave,
    onclose,
  }: {
    open: boolean;
    row: { name: string; picked: string[] } | null;
    recipes: LibraryRecipe[];
    onsave: (ids: string[]) => void;
    onclose: () => void;
  } = $props();

  let query = $state("");
  let picked = $state<string[]>([]);

  $effect.pre(() => {
    if (!open) return;
    query = "";
    picked = [...(row?.picked ?? [])];
  });

  const shown = $derived(
    recipes
      .filter((r) => r.meta && itemName(r).toLowerCase().includes(query.trim().toLowerCase()))
      .sort((a, b) => itemName(a).localeCompare(itemName(b)))
      .slice(0, 100),
  );

  function toggle(id: string) {
    picked = picked.includes(id) ? picked.filter((x) => x !== id) : [...picked, id].slice(0, 10);
  }
</script>

<Modal open={open} title={t("scenarios.quick.title")} width="w-96" showClose {onclose}>
  {#if open}
    <div class="space-y-2" data-testid="quick-recipes">
      <p class="text-xs text-muted">{t("scenarios.quick.body", { name: row?.name ?? "" })}</p>
      <FilterField bind:value={query} placeholder={t("scenarios.filter")} class="w-full" testid="quick-filter" />
      <div class="max-h-72 overflow-y-auto rounded border border-edge" data-testid="quick-list">
        {#if shown.length === 0}
          <p class="px-2 py-3 text-center text-xs text-muted">{t("common.nothingFound")}</p>
        {:else}
          {#each shown as r (r.id)}
            <label class="flex cursor-pointer items-center gap-2 border-b border-edge/40 px-2 py-1 text-xs last:border-b-0 hover:bg-edge/40">
              <input type="checkbox" class="accent-accent" checked={picked.includes(r.id)} onchange={() => toggle(r.id)} />
              <Icon name="script" size={12} class="text-accent" />
              <span class="min-w-0 flex-1 truncate text-text">{itemName(r)}</span>
            </label>
          {/each}
        {/if}
      </div>
      <div class="flex justify-end gap-2">
        <button type="button" class="rounded border border-edge px-3 py-1 text-xs text-text" onclick={onclose}>{t("common.cancel")}</button>
        <button type="button" class="rounded bg-accent px-3 py-1 text-xs text-panel" data-testid="quick-save" onclick={() => onsave([...picked])}>{t("common.save")}</button>
      </div>
    </div>
  {/if}
</Modal>
