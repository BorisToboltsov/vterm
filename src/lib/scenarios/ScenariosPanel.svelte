<script lang="ts">
  // The Scenarios panel (ADR 0071, 0072, 0091): the library — the user's
  // recipes and playbooks («Mine», where the shipped ones are written once),
  // the folders they added, the projects pinned or found — in one tree with
  // the folders the user made, and the runs of recipes on servers of the
  // catalog. Not a panel of a session: it works with no tab open, like the
  // server tree. This file is the frame: the header of one line, the runs, the
  // «+» menu and the dialogs; the list itself is `LibraryTree`, the card of
  // whatever is picked is `RecipeForm`. The questions (prod, delete) stand
  // beside the panel's root, never inside its container (`panelcontainer.guard`).
  import { untrack } from "svelte";
  import { wideWhen } from "../actions/panelwide.svelte";
  import { tooltip } from "../actions/tooltip";
  import { pickRecipeFiles, pickRecipeFolder, readLocalText } from "../api";
  import { isProdServer } from "../ai/aiexec";
  import { t } from "../i18n";
  import { settings } from "../settings/settings.svelte";
  import { hostEnv } from "../stores/hostenv.svelte";
  import {
    clearRecipeRuns,
    deleteLibraryProject,
    deleteRecipe,
    hostDone,
    importProjectIntoLibrary,
    isLibraryProject,
    library,
    libraryError,
    libraryLoading,
    loadLibrary,
    loadProjectPlaybooks,
    projectPlaybooks,
    projectKindOf,
    recipeRuns,
    restoreShipped,
    saveRecipe,
    startRecipeRun,
    stopRecipeRun,
    type EnsureSession,
    type RecipeRunRecord,
    type RunHost,
  } from "../stores/scenarios.svelte";
  import { notifyError, notifyInfo, notifySuccess } from "../stores/toasts.svelte";
  import ConfirmDialog from "../ui/ConfirmDialog.svelte";
  import ContextMenu from "../ui/ContextMenu.svelte";
  import EmptyState from "../ui/EmptyState.svelte";
  import FilterField from "../ui/FilterField.svelte";
  import Icon from "../ui/Icon.svelte";
  import Modal from "../ui/Modal.svelte";
  import type { OpenMenu } from "../ui/ctxmenu";
  import type { ServerProfile } from "../types";
  import { folderName, isPinned, sanitizeSources, togglePin, type LibraryFolder, type ProjectBookmark } from "./bookmarks";
  import type { ProjectKind } from "./project";
  import LibraryTree from "./LibraryTree.svelte";
  import RecipeForm, { type RunAsk } from "./RecipeForm.svelte";
  import { freeFileName, playbookFileName, playbookTemplate, recipeFileName, recipeTemplate } from "./recipe";
  import { itemName, type LibraryItem, type LibraryRecipe } from "./recipelib";
  import {
    buildLibraryRows,
    moveMembers,
    projectEntries,
    projectKey,
    removeFolder,
    type Pick,
    type ProjectEntry,
  } from "./libtree";
  import RunHosts from "./RunHosts.svelte";

  let {
    visible = true,
    servers,
    connected,
    ensureSession,
    openSessionOf = () => null,
    onOpenProject,
    onEditRecipe,
    onRunPlaybook,
    onRunProjectPlaybook,
    onAsk,
    onNewProject,
  }: {
    visible?: boolean;
    servers: ServerProfile[];
    /** Servers whose session is open now. */
    connected: ReadonlySet<string>;
    /** The session a run uses on a server: an open one, or one the page opens. */
    ensureSession: EnsureSession;
    /** A server's session that is already open, or null — without opening one. */
    openSessionOf?: (serverId: string) => string | null;
    onOpenProject: (b: ProjectBookmark) => void;
    /** A recipe or playbook file of this computer in the editor. */
    onEditRecipe: (path: string) => void;
    /** A playbook of the library opened where it runs (a server's id, or null — this computer), its dialog open. */
    onRunPlaybook: (path: string, node: string | null, action: "check" | "run") => void;
    /** A playbook of a project, run the project's way: its view with the run dialog open. */
    onRunProjectPlaybook: (b: ProjectBookmark, file: string) => void;
    /** A failed server's answer to the assistant (its session). */
    onAsk?: (sessionId: string, context: string) => void;
    /** "New Ansible project" — in the folder the file panel shows. */
    onNewProject?: () => void;
  } = $props();

  // The library is read when the panel is first on screen, and on "refresh";
  // the playbooks of the projects come with it, and again whenever the set of
  // connected servers changes (a project on a server is read through its
  // session, and only through one that is already open).
  let read = false;
  $effect(() => {
    if (!visible || read) return;
    read = true;
    untrack(() => {
      void hostEnv.resolve();
      void loadLibrary().then(() => loadProjectPlaybooks(openSessionOf));
    });
  });
  $effect(() => {
    if (!visible) return;
    void connected;
    untrack(() => {
      void loadProjectPlaybooks(openSessionOf);
    });
  });

  let wide = $state(false);
  let query = $state("");
  let pick = $state<Pick>(null);
  let collapsed = $state.raw<ReadonlySet<string>>(new Set());
  let menu = $state<OpenMenu | null>(null);
  let runsOpen = $state(false);
  let dragGhost = $state<{ label: string; icon: "folder" | "package" | "script"; x: number; y: number } | null>(null);

  const lib = $derived(library());
  const all = $derived([...lib.own, ...lib.sources]);
  const item = $derived.by(() => {
    const p = pick;
    return p?.kind === "item" ? (all.find((r) => r.id === p.id) ?? null) : null;
  });

  /** A project of the list: pinned, or found in a folder the library reads (`source`). */
  const projects = $derived(projectEntries(settings.scenarioProjects, lib.projects));
  const entry = $derived.by(() => {
    const p = pick;
    const key = p?.kind === "project" ? p.key : p?.kind === "playbook" ? p.parent : null;
    return key ? (projects.find((e) => projectKey(e.b) === key) ?? null) : null;
  });

  const rows = $derived(
    buildLibraryRows({
      folders: settings.scenarioFolders,
      members: settings.scenarioMembers,
      projects,
      items: all,
      collapsed,
      playbooks: new Map(Object.entries(projectPlaybooks())),
      query,
    }),
  );
  const total = $derived(projects.length + all.length);
  const shownCount = $derived(rows.filter((r) => r.kind !== "playbook").length);

  const serverName = (id: string | null) => (id ? (servers.find((s) => s.id === id)?.alias ?? t("scenarios.project.goneServer")) : t("scenarios.project.thisComputer"));

  function toggle(key: string) {
    const next = new Set(collapsed);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    collapsed = next;
  }

  // ── Where a playbook runs ─────────────────────────────────────────────────
  /** The place picked last; a server since removed is this computer again. */
  const node = $derived(settings.playbookNode && servers.some((s) => s.id === settings.playbookNode) ? settings.playbookNode : null);

  // ── Runs ──────────────────────────────────────────────────────────────────
  const runs = $derived(recipeRuns());
  const running = $derived(runs.filter((r) => r.endedAt === null).length);
  let asking = $state<{ recipe: LibraryRecipe; ask: RunAsk; prod: string[] } | null>(null);

  function requestRun(r: LibraryRecipe, ask: RunAsk) {
    const prod = servers.filter((s) => ask.serverIds.includes(s.id) && isProdServer(s)).map((s) => s.alias);
    if (ask.mode === "apply" && prod.length) {
      asking = { recipe: r, ask, prod };
      return;
    }
    void run(r, ask);
  }

  async function run(r: LibraryRecipe, ask: RunAsk) {
    const picked = servers.filter((s) => ask.serverIds.includes(s.id)).map((server) => ({ server, prod: isProdServer(server) }));
    await startRecipeRun(
      { recipe: r, name: itemName(r), values: ask.values, servers: picked, mode: ask.mode, elevation: ask.elevation, password: ask.password },
      ensureSession,
    );
  }

  function askAi(run: RecipeRunRecord, h: RunHost) {
    if (!onAsk || !h.sessionId) return;
    onAsk(
      h.sessionId,
      [
        `Recipe: ${run.name} (${run.mode === "check" ? "check: what would change" : "apply"})`,
        `Server: ${h.alias}`,
        h.exit !== null ? `Exit code: ${h.exit}` : null,
        h.output ? `Output (last part):\n${h.output.slice(-4000)}` : h.summary ? `Error: ${h.summary}` : null,
      ]
        .filter(Boolean)
        .join("\n"),
    );
  }

  // ── The folders of the list ───────────────────────────────────────────────
  // A move or a removal changes only these settings: files, sources and
  // projects stay where they are, so nothing is asked and nothing is said.
  let folderAsk = $state<{ mode: "new"; parent: string | null } | { mode: "rename"; id: string } | null>(null);
  let folderNameInput = $state("");
  let folderProblem = $state("");
  let removing = $state<LibraryFolder | null>(null);

  function newFolder(parent: string | null) {
    folderAsk = { mode: "new", parent };
    folderNameInput = "";
    folderProblem = "";
  }

  function renameFolder(id: string) {
    folderAsk = { mode: "rename", id };
    folderNameInput = settings.scenarioFolders.find((f) => f.id === id)?.name ?? "";
    folderProblem = "";
  }

  function saveFolder() {
    const name = folderNameInput.trim();
    if (!name) {
      folderProblem = t("scenarios.new.nameRequired");
      return;
    }
    const ask = folderAsk;
    folderAsk = null;
    if (!ask) return;
    if (ask.mode === "new") {
      settings.scenarioFolders = [...settings.scenarioFolders, { id: crypto.randomUUID(), name, parent: ask.parent }];
    } else {
      settings.scenarioFolders = settings.scenarioFolders.map((f) => (f.id === ask.id ? { ...f, name } : f));
    }
  }

  function confirmRemoveFolder() {
    const f = removing;
    removing = null;
    if (!f) return;
    const next = removeFolder(settings.scenarioFolders, settings.scenarioMembers, f.id);
    settings.scenarioFolders = next.folders;
    settings.scenarioMembers = next.members;
  }

  function move(keys: readonly string[], target: string | null) {
    settings.scenarioMembers = moveMembers(settings.scenarioMembers, keys, target);
  }

  function moveFolder(id: string, target: string | null) {
    settings.scenarioFolders = settings.scenarioFolders.map((f) => (f.id === id ? { ...f, parent: target } : f));
  }

  /** Pin or unpin: an unpinned project that was only pinned leaves the list — a found one stays. */
  function pin(e: ProjectEntry) {
    settings.scenarioProjects = togglePin(settings.scenarioProjects, e.b);
    const key = projectKey(e.b);
    if (e.source === null && ((pick?.kind === "project" && pick.key === key) || (pick?.kind === "playbook" && pick.parent === key))) pick = null;
  }

  // ── The library's files ───────────────────────────────────────────────────
  let creating = $state<"recipe" | "playbook" | null>(null);
  let newName = $state("");
  let newProblem = $state("");
  let deleting = $state<LibraryItem | null>(null);

  function startCreating(kind: "recipe" | "playbook") {
    newName = "";
    newProblem = "";
    creating = kind;
  }

  async function createItem() {
    const name = newName.trim();
    if (!name) {
      newProblem = t("scenarios.new.nameRequired");
      return;
    }
    const playbook = creating === "playbook";
    const file = freeFileName(
      playbook ? playbookFileName(name) : recipeFileName(name),
      lib.own.map((r) => r.file),
    );
    const text = playbook ? playbookTemplate(name, t("scenarios.new.description")) : recipeTemplate(name, t("scenarios.new.description"));
    try {
      const path = await saveRecipe(file, text);
      creating = null;
      pick = { kind: "item", id: path };
      onEditRecipe(path);
    } catch (e) {
      newProblem = String(e);
    }
  }

  async function copyToMine(r: LibraryItem) {
    const file = freeFileName(r.file, lib.own.map((x) => x.file));
    try {
      const path = await saveRecipe(file, r.text);
      pick = { kind: "item", id: path };
      notifySuccess(t("scenarios.recipe.copied", { file }), { source: "scenarios" });
    } catch (e) {
      notifyError(t("scenarios.recipe.copyFailed", { error: String(e) }), { source: "scenarios" });
    }
  }

  async function confirmDelete() {
    const r = deleting;
    deleting = null;
    if (!r) return;
    try {
      await deleteRecipe(r.id);
      if (pick?.kind === "item" && pick.id === r.id) pick = null;
    } catch (e) {
      notifyError(t("scenarios.recipe.deleteFailed", { error: String(e) }), { source: "scenarios" });
    }
  }

  async function addSource() {
    const dir = await pickRecipeFolder(t("scenarios.sources.pick"));
    if (!dir) return;
    settings.scenarioSources = sanitizeSources([...settings.scenarioSources, dir]);
    await loadLibrary();
    await loadProjectPlaybooks(openSessionOf);
  }

  function removeSource(dir: string) {
    settings.scenarioSources = settings.scenarioSources.filter((d) => d !== dir);
    void loadLibrary().then(() => loadProjectPlaybooks(openSessionOf));
  }

  async function importFiles() {
    const paths = await pickRecipeFiles(t("scenarios.import.pick"));
    let done = 0;
    const taken = lib.own.map((r) => r.file);
    for (const p of paths) {
      try {
        const file = await readLocalText(p, 64 * 1024);
        const name = freeFileName(p.split(/[\\/]/).pop() ?? "recipe.sh", taken);
        taken.push(name);
        await saveRecipe(name, file.content);
        done++;
      } catch (e) {
        notifyError(t("scenarios.import.failed", { file: p, error: String(e) }), { source: "scenarios" });
      }
    }
    if (done) notifySuccess(t("scenarios.import.done", { count: done }), { source: "scenarios" });
  }

  // ── A project added or removed ────────────────────────────────────────────
  /** "Add a project folder…": a folder of this computer that is a project, waiting on the choice of what to do with it. */
  let importAsk = $state<{ dir: string; kind: ProjectKind; name: string } | null>(null);
  let importing = $state(false);

  /** "Add a project folder…": a folder of this computer; a project is asked how it lands (ADR 0095). */
  async function addProject() {
    const dir = await pickRecipeFolder(t("scenarios.addProject.pick"));
    if (!dir) return;
    try {
      const kind = await projectKindOf(dir);
      if (!kind) {
        notifyError(t("scenarios.addProject.notProject", { dir }), { source: "scenarios" });
        return;
      }
      importAsk = { dir, kind, name: folderName(dir) };
    } catch (e) {
      notifyError(t("scenarios.addProject.failed", { error: String(e) }), { source: "scenarios" });
    }
  }

  /** The choice made: a copy into the library's folder (ADR 0095), pinned there. */
  async function importProject() {
    const a = importAsk;
    if (!a || importing) return;
    importing = true;
    try {
      const root = await importProjectIntoLibrary(a.dir);
      const b: ProjectBookmark = { kind: a.kind, root, serverId: null };
      if (!isPinned(settings.scenarioProjects, b)) settings.scenarioProjects = togglePin(settings.scenarioProjects, b);
      importAsk = null;
      pick = { kind: "project", key: projectKey(b) };
      await loadProjectPlaybooks(openSessionOf);
    } catch (e) {
      notifyError(t("scenarios.addProject.importFailed", { error: String(e) }), { source: "scenarios" });
    } finally {
      importing = false;
    }
  }

  /** The choice made: the folder stays where it is, remembered by its path. */
  function keepProject() {
    const a = importAsk;
    importAsk = null;
    if (!a) return;
    const b: ProjectBookmark = { kind: a.kind, root: a.dir, serverId: null };
    if (!isPinned(settings.scenarioProjects, b)) settings.scenarioProjects = togglePin(settings.scenarioProjects, b);
    pick = { kind: "project", key: projectKey(b) };
    notifySuccess(t("scenarios.addProject.added", { name: a.name }), { source: "scenarios" });
    void loadProjectPlaybooks(openSessionOf);
  }

  /** A project of the library's folder, asked to be deleted — its files with it. */
  let deletingProject = $state<ProjectEntry | null>(null);

  async function confirmDeleteProject() {
    const e = deletingProject;
    deletingProject = null;
    if (!e) return;
    try {
      await deleteLibraryProject(e.b.root);
      settings.scenarioProjects = togglePin(settings.scenarioProjects, e.b);
      const key = projectKey(e.b);
      if ((pick?.kind === "project" && pick.key === key) || (pick?.kind === "playbook" && pick.parent === key)) pick = null;
      notifySuccess(t("scenarios.project.deleted", { name: folderName(e.b.root) }), { source: "scenarios" });
    } catch (err) {
      notifyError(t("scenarios.project.deleteFailed", { error: String(err) }), { source: "scenarios" });
    }
  }

  async function restore() {
    try {
      const count = await restoreShipped();
      if (count) notifySuccess(t("scenarios.restore.done", { count }), { source: "scenarios" });
      else notifyInfo(t("scenarios.restore.none"), { source: "scenarios" });
    } catch (e) {
      notifyError(t("scenarios.restore.failed", { error: String(e) }), { source: "scenarios" });
    }
  }

  function addMenu(e: MouseEvent) {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    menu = {
      x: r.left,
      y: r.bottom + 2,
      items: [
        { icon: "filePlus", label: t("scenarios.menu.newRecipe"), onSelect: () => startCreating("recipe") },
        { icon: "gearPlay", label: t("scenarios.menu.newPlaybook"), onSelect: () => startCreating("playbook") },
        { icon: "folderPlus", label: t("scenarios.folder.new"), onSelect: () => newFolder(null) },
        { icon: "upload", label: t("scenarios.menu.import"), onSelect: () => void importFiles() },
        { icon: "folder", label: t("scenarios.menu.addSource"), onSelect: () => void addSource() },
        { kind: "separator" as const },
        { icon: "pin", label: t("scenarios.menu.addProject"), onSelect: () => void addProject() },
        ...(onNewProject ? [{ icon: "gearPlay" as const, label: t("scenarios.menu.newProject"), onSelect: () => onNewProject?.() }] : []),
        { kind: "separator" as const },
        { icon: "listCheck", label: t("scenarios.menu.restore"), onSelect: () => void restore() },
      ],
    };
  }
</script>

{#snippet head()}
  <div class="flex shrink-0 items-center gap-1 border-b border-edge px-2 py-1">
    {#if runsOpen}
      <button type="button" class="rounded p-0.5 text-muted hover:bg-edge hover:text-text" aria-label={t("scenarios.back")} onclick={() => (runsOpen = false)}>
        <Icon name="chevronLeft" size={14} />
      </button>
      <span class="truncate text-xs text-text">{t("scenarios.tab.runs")}</span>
      {#if runs.length}
        <button type="button" class="ml-auto rounded px-1.5 text-meta text-muted hover:bg-edge hover:text-text" onclick={clearRecipeRuns}>{t("scenarios.runs.clear")}</button>
      {/if}
    {:else}
      <FilterField bind:value={query} placeholder={t("scenarios.filter")} shown={query ? shownCount : null} total={query ? total : null} class="min-w-0 flex-1" testid="scenarios-filter" />
      <span class="flex shrink-0 items-center gap-0.5">
        <button
          type="button"
          class="flex items-center gap-1 rounded px-1.5 py-1 text-meta {running ? 'text-accent' : 'text-muted'} hover:bg-edge hover:text-text"
          aria-label={t("scenarios.tab.runs")}
          use:tooltip={t("scenarios.tab.runs")}
          data-testid="scenarios-runs-tab"
          onclick={() => (runsOpen = true)}
        >
          <Icon name="history" size={13} />
          {#if wide}<span>{t("scenarios.tab.runs")}</span>{/if}
          {#if runs.length}<span class="rounded bg-panel-alt px-1 text-caption {running ? 'text-accent' : 'text-muted'}">{running || runs.length}</span>{/if}
        </button>
        <button type="button" class="rounded p-1 text-muted hover:bg-edge hover:text-text" aria-label={t("scenarios.refresh")} use:tooltip={t("scenarios.refresh")} onclick={() => void loadLibrary().then(() => loadProjectPlaybooks(openSessionOf))}>
          <Icon name="refresh" size={13} class={libraryLoading() ? "animate-spin" : ""} />
        </button>
        <button type="button" class="rounded p-1 text-muted hover:bg-edge hover:text-text" aria-label={t("scenarios.menu.add")} use:tooltip={t("scenarios.menu.add")} data-testid="scenarios-add" onclick={addMenu}>
          <Icon name="plus" size={13} />
        </button>
      </span>
    {/if}
  </div>
{/snippet}

{#snippet scanNotes()}
  {#if libraryError()}
    <p class="px-2.5 py-1 text-meta text-danger">{t("scenarios.libraryFailed", { error: libraryError() ?? "" })}</p>
  {/if}
  {#each lib.scan?.unreadable ?? [] as dir (dir)}
    <p class="px-2.5 py-0.5 text-meta text-warn">{t("scenarios.sources.unreadable", { dir })}</p>
  {/each}
  {#if lib.notPlaybooks}
    <p class="px-2.5 py-1 text-caption text-muted">{t("scenarios.notPlaybooks", { count: lib.notPlaybooks })}</p>
  {/if}
{/snippet}

{#snippet detail()}
  {#if item || entry}
    <RecipeForm
      {item}
      {entry}
      internal={entry ? isLibraryProject(entry.b.root) : false}
      playbookFile={pick?.kind === "playbook" ? pick.file : null}
      playbooks={(e) => projectPlaybooks()[projectKey(e.b)]}
      {servers}
      {connected}
      {serverName}
      {ensureSession}
      {node}
      windows={hostEnv.isWindows}
      onnode={(n) => (settings.playbookNode = n)}
      onrun={(ask) => {
        if (item?.kind === "recipe") requestRun(item, ask);
      }}
      onrunplaybook={(action) => {
        if (item) onRunPlaybook(item.id, node, action);
      }}
      onrunprojectplaybook={onRunProjectPlaybook}
      onopenproject={(b) => onOpenProject(b)}
      onpin={pin}
      onedit={item ? () => onEditRecipe(item.id) : undefined}
      ondeleteproject={entry && isLibraryProject(entry.b.root) ? () => (deletingProject = entry) : undefined}
      ondelete={item?.origin === "own" ? () => (deleting = item) : undefined}
      onback={wide ? undefined : () => (pick = null)}
      onask={onAsk ? askAi : undefined}
    />
  {:else}
    <EmptyState icon="listCheck" title={t("scenarios.pick")} hint={t("scenarios.pickHint")} />
  {/if}
{/snippet}

<div class="flex h-full min-h-0 flex-col @container" use:wideWhen={(w) => (wide = w)} data-testid="scenarios-panel">
  {#if runsOpen}
    {@render head()}
    <div class="min-h-0 flex-1 overflow-y-auto" data-testid="scenarios-runs">
      {#if runs.length === 0}
        <EmptyState icon="listCheck" title={t("scenarios.runs.none")} hint={t("scenarios.runs.noneHint")} />
      {:else}
        {#each runs as r (r.id)}
          {@const done = r.hosts.filter((h) => hostDone(h.state)).length}
          <section class="border-b border-edge px-2.5 py-1.5">
            <div class="flex items-center gap-2 text-xs">
              <span class="font-medium text-text">{r.name}</span>
              <span class="rounded px-1 text-caption {r.mode === 'check' ? 'bg-accent/15 text-accent' : 'bg-warn/15 text-warn'}">
                {r.mode === "check" ? t("scenarios.runs.check") : t("scenarios.runs.apply")}
              </span>
              <span class="text-meta text-muted">{new Date(r.startedAt).toLocaleTimeString()} · {done}/{r.hosts.length}</span>
              {#if r.endedAt === null}
                <button type="button" class="ml-auto rounded border border-edge px-1.5 text-meta text-text hover:border-danger hover:text-danger" disabled={r.stopping} onclick={() => stopRecipeRun(r.id)}>
                  {r.stopping ? t("scenarios.runs.stopping") : t("scenarios.runs.stop")}
                </button>
              {/if}
            </div>
            <RunHosts run={r} onask={onAsk ? (h) => askAi(r, h) : undefined} />
          </section>
        {/each}
      {/if}
    </div>
  {:else if !wide && pick && (item || entry)}
    {@render detail()}
  {:else}
    <div class="flex min-h-0 flex-1">
      <div class="flex min-h-0 min-w-0 flex-col {wide ? 'w-[40%] max-w-sm border-r border-edge' : 'flex-1'}">
        {@render head()}
        {@render scanNotes()}
        <LibraryTree
          {rows}
          {pick}
          folders={settings.scenarioFolders}
          members={settings.scenarioMembers}
          {collapsed}
          {query}
          {serverName}
          internal={isLibraryProject}
          sources={settings.scenarioSources}
          onRemoveSource={removeSource}
          bind:ghost={dragGhost}
          onmenu={(m) => (menu = m)}
          onpick={(p) => (pick = p)}
          ontoggle={toggle}
          onnewfolder={newFolder}
          onrenamefolder={renameFolder}
          onremovefolder={(id) => (removing = settings.scenarioFolders.find((f) => f.id === id) ?? null)}
          onedititem={(r) => onEditRecipe(r.id)}
          oncopyitem={(r) => void copyToMine(r)}
          ondeleteitem={(r) => (deleting = r)}
          onmove={move}
          onmovefolder={moveFolder}
          onopenproject={(e) => onOpenProject(e.b)}
          onpinproject={pin}
          onrunplaybookfile={onRunProjectPlaybook}
        />
      </div>
      {#if wide}
        <div class="flex min-h-0 min-w-0 flex-1 flex-col">{@render detail()}</div>
      {/if}
    </div>
  {/if}
</div>

<ContextMenu {menu} onclose={() => (menu = null)} />

<!-- The drag's ghost: fixed, so it stands here, beside the panel's query container. -->
{#if dragGhost}
  <div class="pointer-events-none fixed z-50 flex items-center gap-2 rounded border border-accent bg-panel-alt px-3 py-1.5 text-sm opacity-90 shadow-lg" style="left: {dragGhost.x + 12}px; top: {dragGhost.y + 8}px">
    <Icon name={dragGhost.icon} size={14} />
    <span class="max-w-56 truncate font-medium">{dragGhost.label}</span>
  </div>
{/if}

<ConfirmDialog
  open={asking !== null}
  title={asking ? t("scenarios.confirm.prodTitle", { recipe: itemName(asking.recipe) }) : ""}
  confirmLabel={t("scenarios.confirm.run")}
  danger
  onconfirm={() => {
    const a = asking;
    asking = null;
    if (a) void run(a.recipe, a.ask);
  }}
  oncancel={() => (asking = null)}
>
  {#if asking}
    <span class="block">{t("scenarios.confirm.prodBody", { names: asking.prod.join(", ") })}</span>
    <span class="mt-1 block text-meta text-muted">{t("scenarios.confirm.prodHint")}</span>
  {/if}
</ConfirmDialog>

<ConfirmDialog
  open={deleting !== null}
  title={deleting ? t("scenarios.confirm.deleteTitle", { file: deleting.file }) : ""}
  confirmLabel={t("scenarios.recipe.delete")}
  onconfirm={() => void confirmDelete()}
  oncancel={() => (deleting = null)}
>
  <span class="block">{t("scenarios.confirm.deleteBody")}</span>
</ConfirmDialog>

<ConfirmDialog
  open={removing !== null}
  title={removing ? t("scenarios.folder.remove") : ""}
  confirmLabel={t("scenarios.folder.remove")}
  onconfirm={() => confirmRemoveFolder()}
  oncancel={() => (removing = null)}
>
  {#if removing}
    <span class="block">{t("scenarios.folder.removeConfirm", { name: removing.name })}</span>
    <span class="mt-1 block text-meta text-muted">{t("scenarios.folder.removeHint")}</span>
  {/if}
</ConfirmDialog>

<ConfirmDialog
  open={deletingProject !== null}
  title={t("scenarios.project.deleteFromLibrary")}
  confirmLabel={t("scenarios.project.deleteFromLibrary")}
  danger
  onconfirm={() => void confirmDeleteProject()}
  oncancel={() => (deletingProject = null)}
>
  {#if deletingProject}
    <span class="block">{t("scenarios.project.deleteConfirmBody", { root: deletingProject.b.root })}</span>
    <span class="mt-1 block text-meta text-muted">{t("scenarios.project.deleteConfirmHint")}</span>
  {/if}
</ConfirmDialog>

<Modal open={importAsk !== null} title={t("scenarios.addProject.importTitle")} width="w-[30rem]" showClose onclose={() => (importAsk = null)}>
  {#if importAsk}
    <p class="break-all font-mono text-meta text-muted" data-testid="import-project-dir">{importAsk.dir}</p>
    <p class="mt-2 text-xs text-text">{t("scenarios.addProject.importBody")}</p>
    <p class="mt-1 text-meta text-muted">{t("scenarios.addProject.importHint")}</p>
    <div class="mt-3 flex justify-end gap-2">
      <button type="button" class="rounded border border-edge px-3 py-1 text-xs text-text" onclick={() => (importAsk = null)}>{t("common.cancel")}</button>
      <button type="button" class="rounded border border-edge px-3 py-1 text-xs text-text hover:border-accent" data-testid="addproject-keep" onclick={keepProject}>
        {t("scenarios.addProject.keepRef")}
      </button>
      <button
        type="button"
        class="rounded bg-accent px-3 py-1 text-xs text-panel disabled:opacity-50"
        disabled={importing}
        data-testid="addproject-import"
        onclick={() => void importProject()}
      >
        {importing ? t("scenarios.addProject.importing") : t("scenarios.addProject.importCopy")}
      </button>
    </div>
  {/if}
</Modal>

<Modal open={folderAsk !== null} title={folderAsk?.mode === "rename" ? t("tree.renameFolder") : t("scenarios.folder.new")} width="w-80" showClose onclose={() => (folderAsk = null)}>
  <form
    class="space-y-2"
    onsubmit={(e) => {
      e.preventDefault();
      saveFolder();
    }}
  >
    <label class="block text-xs text-muted" for="scenarios-folder-name">{t("scenarios.new.name")}</label>
    <input
      id="scenarios-folder-name"
      class="w-full rounded border border-edge bg-panel px-2 py-1 text-sm text-text outline-none focus:border-accent"
      bind:value={folderNameInput}
      oninput={() => (folderProblem = "")}
    />
    {#if folderProblem}<p class="text-meta text-danger" role="alert">{folderProblem}</p>{/if}
    <div class="flex justify-end gap-2">
      <button type="button" class="rounded border border-edge px-3 py-1 text-xs text-text" onclick={() => (folderAsk = null)}>{t("common.cancel")}</button>
      <button type="submit" class="rounded bg-accent px-3 py-1 text-xs text-panel">{t("common.save")}</button>
    </div>
  </form>
</Modal>

<Modal open={creating !== null} title={creating === "playbook" ? t("scenarios.newPlaybook.title") : t("scenarios.new.title")} width="w-96" showClose onclose={() => (creating = null)}>
  <form
    class="space-y-2"
    onsubmit={(e) => {
      e.preventDefault();
      void createItem();
    }}
  >
    <label class="block text-xs text-muted" for="new-recipe-name">{t("scenarios.new.name")}</label>
    <input
      id="new-recipe-name"
      class="w-full rounded border border-edge bg-panel px-2 py-1 text-sm text-text outline-none focus:border-accent"
      bind:value={newName}
      oninput={() => (newProblem = "")}
    />
    <p class="text-meta text-muted">{creating === "playbook" ? t("scenarios.newPlaybook.hint") : t("scenarios.new.hint")}</p>
    {#if newProblem}<p class="text-meta text-danger" role="alert">{newProblem}</p>{/if}
    <div class="flex justify-end gap-2">
      <button type="button" class="rounded border border-edge px-3 py-1 text-xs text-text" onclick={() => (creating = null)}>{t("common.cancel")}</button>
      <button type="submit" class="rounded bg-accent px-3 py-1 text-xs text-panel">{t("scenarios.new.create")}</button>
    </div>
  </form>
</Modal>
