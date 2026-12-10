<script lang="ts">
  // "New Ansible project" (ADR 0071, 0095): in the library's own folder by
  // default — it lives beside the recipes, and no tab has to be open — or in
  // the folder the file panel of the tab in focus shows (a server's too). The
  // inventory is of the servers picked from the catalog (no password in it — a
  // server that signs in with one is asked by Ansible), `site.yml` and a role
  // that only asks the servers to answer. Opens on its overview.
  import { t } from "../i18n";
  import { scaffoldAnsibleProject, scaffoldLibraryProject } from "../stores/scenarios.svelte";
  import Modal from "../ui/Modal.svelte";
  import type { ServerProfile } from "../types";
  import { catalogInventory } from "./inventory";
  import { projectFolderProblem } from "./scaffold";
  import TargetPicker from "./TargetPicker.svelte";

  /** The folder of the tab in focus, when there is one to make the project in. */
  export interface ProjectPlace {
    sessionId: string;
    local: boolean;
    parent: string;
    /** "server:path" as the dialog names the place. */
    where: string;
  }

  let {
    open,
    tab = null,
    servers,
    onclose,
    oncreate,
  }: {
    open: boolean;
    tab?: ProjectPlace | null;
    servers: ServerProfile[];
    onclose: () => void;
    oncreate: (root: string) => void;
  } = $props();

  let place = $state<"library" | "tab">("library");
  let name = $state("ansible");
  let picked = $state<string[]>([]);
  let problem = $state("");
  let busy = $state(false);

  // Each opening starts from the library, whatever was picked before.
  $effect.pre(() => {
    if (open) place = "library";
  });

  async function create() {
    const bad = projectFolderProblem(name);
    if (bad) return void (problem = bad === "empty" ? t("scenarios.newProject.nameRequired") : t("scenarios.newProject.nameBad"));
    busy = true;
    problem = "";
    try {
      const inTab = place === "tab" && tab;
      const inv = catalogInventory(
        servers.filter((s) => picked.includes(s.id)),
        inTab ? tab!.local : true,
      );
      oncreate(inTab ? await scaffoldAnsibleProject(tab!.sessionId, tab!.local, tab!.parent, name, inv.text) : await scaffoldLibraryProject(name, inv.text));
    } catch (e) {
      problem = t("scenarios.newProject.failed", { error: String(e) });
    } finally {
      busy = false;
    }
  }
</script>

<Modal {open} title={t("scenarios.newProject.title")} width="w-[32rem]" showClose {onclose}>
  <form
    class="space-y-2 text-xs"
    data-testid="new-project-dialog"
    onsubmit={(e) => {
      e.preventDefault();
      void create();
    }}
  >
    <div class="space-y-1.5" role="radiogroup" aria-label={t("scenarios.newProject.place")}>
      <label class="flex cursor-pointer items-start gap-2 rounded border border-edge px-2.5 py-2 hover:bg-edge/30" data-testid="new-project-place-library">
        <input type="radio" bind:group={place} value="library" class="mt-0.5" />
        <span>
          <span class="block text-sm text-text">{t("scenarios.newProject.placeLibrary")}</span>
          <span class="block text-caption text-muted">{t("scenarios.newProject.placeLibraryHint")}</span>
        </span>
      </label>
      {#if tab}
        <label class="flex cursor-pointer items-start gap-2 rounded border border-edge px-2.5 py-2 hover:bg-edge/30" data-testid="new-project-place-tab">
          <input type="radio" bind:group={place} value="tab" class="mt-0.5" />
          <span class="min-w-0">
            <span class="block text-sm text-text">{t("scenarios.newProject.placeTab")}</span>
            <span class="block truncate font-mono text-caption text-muted" title={tab.where}>{tab.where}</span>
          </span>
        </label>
      {/if}
    </div>
    <label class="block text-muted" for="new-project-name">{t("scenarios.newProject.name")}</label>
    <input
      id="new-project-name"
      class="w-full rounded border border-edge bg-panel px-2 py-1 font-mono text-sm text-text outline-none focus:border-accent"
      bind:value={name}
      oninput={() => (problem = "")}
    />
    <p class="text-muted">{t("scenarios.newProject.servers")}</p>
    <TargetPicker {servers} bind:selected={picked} testid="new-project-targets" />
    <p class="text-meta text-muted">{t("scenarios.newProject.hint")}</p>
    {#if problem}<p class="text-meta text-danger" role="alert">{problem}</p>{/if}
    <div class="flex justify-end gap-2">
      <button type="button" class="rounded border border-edge px-3 py-1 text-text" onclick={onclose}>{t("common.cancel")}</button>
      <button type="submit" class="rounded bg-accent px-3 py-1 text-panel disabled:opacity-50" disabled={busy}>{t("scenarios.newProject.create")}</button>
    </div>
  </form>
</Modal>
