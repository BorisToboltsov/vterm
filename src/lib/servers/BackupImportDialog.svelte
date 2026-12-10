<script lang="ts" module>
  import type { ImportCatalog } from "../api/servers";
  import type { DbProfile } from "../types";
  import type { ImportMode, ImportPlan } from "./backupimport";

  /** What the user chose to import. */
  export interface ImportChoice {
    /** The catalog to write; null — the servers stay as they are. */
    catalog: ImportCatalog | null;
    plan: ImportPlan | null;
    mode: ImportMode;
    settings: boolean;
    recordings: boolean;
    /** The recipes of the library (ADR 0071). */
    scripts: boolean;
    /** The projects of the library (ADR 0095). */
    projects: boolean;
    /** The databases of this computer to add (ADR 0080); null — none. */
    localDatabases: DbProfile[] | null;
  }
</script>

<script lang="ts">
  // The import preview (v1.20), shown for every backup before anything is
  // written: what the backup holds and which parts to take; for its servers,
  // whether they replace the current ones or are added to them, and the logins
  // and key paths to change on the way — a backup made for someone else
  // carries the logins and home directory of whoever exported it. Everything
  // it decides is `backupimport.ts`; the parent writes the result.
  import { untrack } from "svelte";
  import Modal from "../ui/Modal.svelte";
  import InfoHint from "../ui/InfoHint.svelte";
  import type { BackupContents } from "../api/servers";
  import type { ServerProfile } from "../types";
  import {
    effectiveKeyPaths,
    importFolderDate,
    keyPathRows,
    loginRows,
    planImport,
    planLocalDbs,
    remapServers,
    type UsageRow,
  } from "./backupimport";
  import { keyPathExists } from "../api";
  import { t } from "../i18n";

  let {
    open = false,
    contents = null,
    fileName = "",
    current = [],
    currentFolders = [],
    currentDbs = [],
    onimport,
    oncancel,
  }: {
    open?: boolean;
    contents?: BackupContents | null;
    fileName?: string;
    /** The servers and folders there are now. */
    current?: ServerProfile[];
    currentFolders?: string[];
    /** The databases of this computer there are now. */
    currentDbs?: DbProfile[];
    onimport?: (choice: ImportChoice) => void;
    oncancel?: () => void;
  } = $props();

  let takeServers = $state(true);
  let takeSettings = $state(true);
  let takeRecordings = $state(true);
  let takeScripts = $state(true);
  let takeProjects = $state(true);
  let takeLocalDbs = $state(true);
  let mode = $state<ImportMode>("merge");
  let logins = $state<Record<string, string>>({});
  let keys = $state<Record<string, string>>({});
  // Adding (v1.34): skip what is here under another login, and put the added
  // servers into a folder of their own.
  let skipSameHost = $state(true);
  let intoFolder = $state(false);
  let folder = $state("");
  // Key paths as they will be written, checked on this computer: path → found.
  let found = $state<Record<string, boolean>>({});

  // Each backup starts afresh: everything it holds is taken, nothing is
  // renamed, and its servers are added — replacing is the choice that removes
  // something, so it is never the one already made.
  $effect(() => {
    if (!open || !contents) return;
    takeServers = contents.servers !== null;
    takeSettings = contents.settings;
    takeRecordings = contents.recordings !== null;
    takeScripts = (contents.scripts ?? null) !== null;
    takeProjects = (contents.projects ?? null) !== null;
    takeLocalDbs = (contents.localDatabases?.length ?? 0) > 0;
    mode = "merge";
    logins = {};
    keys = {};
    skipSameHost = true;
    intoFolder = false;
    folder = t("backup.folderDefault", { date: importFolderDate(new Date()) });
    found = {};
  });

  const servers = $derived(contents?.servers ?? null);
  const loginList = $derived(servers ? loginRows(servers) : []);
  const keyList = $derived(servers ? keyPathRows(servers) : []);
  const keyPaths = $derived(effectiveKeyPaths(keyList, keys));
  // Each path is asked once; a replacement typed in is asked when it changes.
  $effect(() => {
    if (!open) return;
    const paths = [...new Set(keyPaths.values())];
    // What it writes is not what it depends on: only the paths are.
    untrack(() => {
      for (const path of paths) {
        if (path in found) continue;
        found[path] = true;
        void keyPathExists(path)
          .then((yes) => (found[path] = yes))
          .catch(() => (found[path] = true));
      }
    });
  });
  const missing = (row: UsageRow): boolean => {
    const path = keyPaths.get(row.value);
    return path !== undefined && found[path] === false;
  };
  const plan = $derived(
    servers && takeServers
      ? planImport(
          mode,
          current,
          currentFolders,
          remapServers(servers, logins, keys, current),
          contents?.folders ?? [],
          { skipSameHost, into: intoFolder ? folder : null },
        )
      : null,
  );
  // The databases of this computer are only added (ADR 0080), whichever way the servers go.
  const localDbs = $derived(contents?.localDatabases?.length ? contents.localDatabases : null);
  const dbPlan = $derived(localDbs ? planLocalDbs(currentDbs, localDbs) : null);
  const holdsSomething = $derived(
    !!contents &&
      (contents.servers !== null ||
        contents.settings ||
        contents.recordings !== null ||
        (contents.scripts ?? null) !== null ||
        (contents.projects ?? null) !== null ||
        localDbs !== null),
  );
  const chosen = $derived(
    (takeServers && servers !== null) ||
      (takeSettings && !!contents?.settings) ||
      (takeRecordings && contents?.recordings != null) ||
      (takeScripts && contents?.scripts != null) ||
      (takeProjects && contents?.projects != null) ||
      (takeLocalDbs && localDbs !== null),
  );
  const removes = $derived(!!plan && plan.removed > 0);

  function usageText(row: UsageRow): string {
    const parts: string[] = [];
    if (row.servers > 0) parts.push(t("backup.usedBy", { servers: row.servers }));
    if (row.jumps > 0) parts.push(t("backup.usedByJumps", { jumps: row.jumps }));
    return parts.join(", ");
  }

  function submit() {
    if (!chosen) return;
    onimport?.({
      catalog: plan?.catalog ?? null,
      plan,
      mode,
      settings: takeSettings && !!contents?.settings,
      recordings: takeRecordings && contents?.recordings != null,
      scripts: takeScripts && contents?.scripts != null,
      projects: takeProjects && contents?.projects != null,
      localDatabases: takeLocalDbs && dbPlan ? dbPlan.add : null,
    });
  }
</script>

{#snippet remapTable(rows: UsageRow[], values: Record<string, string>, mono: boolean, testid: string, checkFile = false)}
  <div class="space-y-1" data-testid={testid}>
    {#each rows as row (row.value)}
      <div class="flex items-center gap-2">
        <div class="min-w-0 flex-1">
          <div class="truncate text-xs text-text {mono ? 'font-mono' : ''}" title={row.value}>{row.value}</div>
          <div class="text-caption text-muted">
            {usageText(row)}{#if checkFile && missing(row)}<span class="text-warn" data-testid="backup-key-missing"> · {t("backup.keyMissing")}</span>{/if}
          </div>
        </div>
        <input
          bind:value={values[row.value]}
          placeholder={t("backup.unchanged")}
          aria-label={t("backup.replaceWith", { value: row.value })}
          spellcheck="false"
          autocomplete="off"
          class="w-44 shrink-0 rounded border border-edge bg-panel px-2 py-1 text-xs text-text outline-none focus:border-accent {mono
            ? 'font-mono'
            : ''}"
        />
      </div>
    {/each}
  </div>
{/snippet}

<Modal {open} title={t("backup.title")} width="w-[36rem]" onclose={oncancel}>
  {#if contents}
    <p class="mb-3 break-all text-xs text-muted" data-testid="backup-file">{fileName}</p>

    {#if !holdsSomething}
      <p class="text-xs text-muted" data-testid="backup-empty">{t("settings.restoredNothing")}</p>
    {:else}
      <div class="mb-1 text-caption uppercase tracking-wider text-muted">{t("backup.what")}</div>
      <div class="space-y-1.5 text-xs">
        {#if contents.servers !== null}
          <label class="flex items-center gap-2 text-text">
            <input type="checkbox" bind:checked={takeServers} data-testid="backup-take-servers" />
            {t("backup.servers")}
            <span class="text-muted">
              {t("backup.serversCount", {
                servers: contents.servers.length,
                folders: contents.folders?.length ?? 0,
              })}
            </span>
          </label>
        {/if}
        {#if localDbs && dbPlan}
          <label class="flex items-center gap-2 text-text">
            <input type="checkbox" bind:checked={takeLocalDbs} data-testid="backup-take-local-dbs" />
            {t("backup.localDbs")}
            <span class="text-muted" data-testid="backup-local-dbs-plan">
              {t("backup.localDbsCount", { added: dbPlan.add.length, skipped: dbPlan.skipped })}
            </span>
          </label>
        {/if}
        {#if contents.settings}
          <label class="flex items-center gap-2 text-text">
            <input type="checkbox" bind:checked={takeSettings} data-testid="backup-take-settings" />
            {t("backup.settings")}
            <span class="text-muted">{t("backup.settingsHint")}</span>
          </label>
        {/if}
        {#if contents.recordings !== null}
          <label class="flex items-center gap-2 text-text">
            <input type="checkbox" bind:checked={takeRecordings} data-testid="backup-take-recordings" />
            {t("backup.recordings")}
            <span class="text-muted">{t("backup.recordingsCount", { count: contents.recordings })}</span>
          </label>
        {/if}
        {#if contents.scripts != null}
          <label class="flex items-center gap-2 text-text">
            <input type="checkbox" bind:checked={takeScripts} data-testid="backup-take-scripts" />
            {t("backup.scripts")}
            <span class="text-muted">{t("backup.scriptsCount", { count: contents.scripts })}</span>
          </label>
        {/if}
        {#if contents.projects != null}
          <label class="flex items-center gap-2 text-text">
            <input type="checkbox" bind:checked={takeProjects} data-testid="backup-take-projects" />
            {t("backup.projects")}
            <span class="text-muted">{t("backup.projectsCount", { count: contents.projects })}</span>
          </label>
        {/if}
      </div>

      {#if servers && takeServers}
        <div class="mb-1 mt-4 text-caption uppercase tracking-wider text-muted">{t("backup.mode")}</div>
        <div class="space-y-1.5" role="radiogroup" aria-label={t("backup.mode")}>
          <label class="flex cursor-pointer items-start gap-2 rounded border border-edge px-2.5 py-2 hover:bg-edge/30">
            <input type="radio" bind:group={mode} value="merge" data-testid="backup-mode-merge" />
            <span>
              <span class="block text-sm text-text">{t("backup.merge")}</span>
              <span class="block text-caption text-muted">{t("backup.mergeHint")}</span>
            </span>
          </label>
          <label class="flex cursor-pointer items-start gap-2 rounded border border-edge px-2.5 py-2 hover:bg-edge/30">
            <input type="radio" bind:group={mode} value="replace" data-testid="backup-mode-replace" />
            <span>
              <span class="block text-sm text-text">{t("backup.replace")}</span>
              <span class="block text-caption text-muted">{t("backup.replaceHint", { count: current.length })}</span>
            </span>
          </label>
        </div>

        {#if loginList.length > 0}
          <div class="mb-1 mt-4 flex items-center gap-1 text-caption uppercase tracking-wider text-muted">
            {t("backup.logins")}<InfoHint text={t("backup.loginsHint")} />
          </div>
          {@render remapTable(loginList, logins, false, "backup-logins")}
        {/if}
        {#if keyList.length > 0}
          <div class="mb-1 mt-4 flex items-center gap-1 text-caption uppercase tracking-wider text-muted">
            {t("backup.keyPaths")}<InfoHint text={t("backup.keyPathsHint")} />
          </div>
          {@render remapTable(keyList, keys, true, "backup-keys", true)}
        {/if}

        {#if mode === "merge"}
          <div class="mt-4 space-y-1.5 text-xs">
            {#if plan && plan.sameHost > 0}
              <label class="flex items-start gap-2 text-text">
                <input type="checkbox" class="mt-0.5" bind:checked={skipSameHost} data-testid="backup-skip-same-host" />
                <span>{t("backup.skipSameHost", { count: plan.sameHost })}</span>
              </label>
            {/if}
            <label class="flex items-center gap-2 text-text">
              <input type="checkbox" bind:checked={intoFolder} data-testid="backup-into-folder" />
              {t("backup.intoFolder")}
            </label>
            {#if intoFolder}
              <input
                bind:value={folder}
                aria-label={t("backup.intoFolderName")}
                spellcheck="false"
                autocomplete="off"
                data-testid="backup-folder-name"
                class="ml-6 w-64 rounded border border-edge bg-panel px-2 py-1 text-xs text-text outline-none focus:border-accent"
              />
            {/if}
          </div>
        {/if}

        <p class="mt-4 text-xs text-muted">{t("backup.secrets")}</p>
        {#if plan}
          <p class="mt-1 text-xs {removes ? 'text-warn' : 'text-muted'}" data-testid="backup-plan">
            {mode === "merge"
              ? t("backup.planMerge", { added: plan.added, skipped: plan.skipped })
              : t("backup.planReplace", { added: plan.added, removed: plan.removed })}
          </p>
        {/if}
      {/if}
    {/if}

    <div class="mt-4 flex items-center justify-end gap-2">
      {#if holdsSomething && !chosen}
        <span class="mr-auto text-xs text-muted" data-testid="backup-nothing">{t("backup.nothingChosen")}</span>
      {/if}
      <button type="button" class="rounded px-3 py-1 text-sm text-muted hover:text-text" onclick={() => oncancel?.()}>
        {t("common.cancel")}
      </button>
      {#if holdsSomething}
        <button
          type="button"
          data-testid="backup-import-confirm"
          disabled={!chosen}
          class="rounded px-3 py-1 text-sm text-panel-alt hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40 {removes
            ? 'bg-danger'
            : 'bg-accent hover:bg-accent-hover'}"
          onclick={submit}
        >
          {t("common.import")}
        </button>
      {/if}
    </div>
  {/if}
</Modal>
