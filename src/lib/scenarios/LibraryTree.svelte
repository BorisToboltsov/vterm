<script lang="ts">
  // The list of the Scenarios panel (ADR 0091): one tree — the user's folders,
  // the projects, their playbooks, the loose recipes and playbooks. Rows,
  // keyboard (a roving frame cursor: ↑ ↓ walk, → ← fold, Enter picks), the
  // right-click menus, and the pointer drag that files things into folders —
  // a move changes only membership in the settings; nothing on disk moves,
  // and no question is asked. Content-only: intents go out through callbacks,
  // the data and the dialogs are the panel's.
  import { tooltip } from "../actions/tooltip";
  import { cancelOnEscape, dropTargetAt, holdSelection, passedThreshold } from "../actions/drag";
  import { swallowed } from "../api/diag";
  import { t } from "../i18n";
  import Icon from "../ui/Icon.svelte";
  import type { MenuItem, OpenMenu } from "../ui/ctxmenu";
  import { folderName as folderNameOf } from "./bookmarks";
  import { nextCursor } from "../files/filekeys";
  import type { LibraryFolder, ProjectBookmark } from "./bookmarks";
  import { itemName, type LibraryItem, type LibraryRecipe } from "./recipelib";
  import { dropAllowed, memberKeyOfItem, memberKeyOfProject, type LibRow, type Pick, type ProjectEntry } from "./libtree";

  let {
    rows,
    pick,
    folders,
    members,
    collapsed,
    query,
    serverName,
    internal = () => false,
    sources,
    onRemoveSource,
    ghost = $bindable(null),
    onmenu,
    onpick,
    ontoggle,
    onnewfolder,
    onrenamefolder,
    onremovefolder,
    onedititem,
    oneditheaderitem,
    oncopyitem,
    ondeleteitem,
    onmove,
    onmovefolder,
    onopenproject,
    onpinproject,
    onrunplaybookfile,
  }: {
    rows: LibRow[];
    pick: Pick;
    folders: readonly LibraryFolder[];
    members: Readonly<Record<string, string>>;
    /** The keys (folders, projects) whose children are hidden. */
    collapsed: ReadonlySet<string>;
    query: string;
    serverName: (id: string | null) => string;
    /** Whether a project's root lies in the library's own folder (ADR 0095) — the badge it carries. */
    internal: (root: string) => boolean;
    /** The folders the library reads besides «Mine». */
    sources: readonly string[];
    onRemoveSource: (dir: string) => void;
    /** What the drag holds, drawn by the panel beside its root — a fixed
     *  element cannot stand inside the panel's query container. */
    ghost?: { label: string; icon: "folder" | "package" | "script"; x: number; y: number } | null;
    /** The right-click menu, opened at the pointer: the panel draws it. */
    onmenu: (menu: OpenMenu) => void;
    onpick: (pick: NonNullable<Pick>) => void;
    ontoggle: (key: string) => void;
    onnewfolder: (parent: string | null) => void;
    onrenamefolder: (id: string) => void;
    onremovefolder: (id: string) => void;
    onedititem: (item: LibraryItem) => void;
    /** A recipe of «Mine»: edit its description (ADR 0092); a source's is edited in the editor. */
    oneditheaderitem: (item: LibraryRecipe) => void;
    oncopyitem: (item: LibraryItem) => void;
    ondeleteitem: (item: LibraryItem) => void;
    /** Files a loose item or a project into a folder (null — out of every folder). */
    onmove: (keys: readonly string[], target: string | null) => void;
    onmovefolder: (id: string, target: string | null) => void;
    onopenproject: (e: ProjectEntry) => void;
    onpinproject: (e: ProjectEntry) => void;
    onrunplaybookfile: (b: ProjectBookmark, file: string) => void;
  } = $props();

  const pickedRow = (r: LibRow): boolean => {
    const p = pick;
    if (!p) return false;
    if (p.kind === "item") return r.kind === "item" && r.key === p.id;
    if (p.kind === "project") return r.kind === "project" && r.key === p.key;
    return r.kind === "playbook" && r.parent === p.parent && r.file === p.file;
  };

  // ── Keyboard: a roving frame cursor ────────────────────────────────────────
  let listEl = $state<HTMLDivElement>();
  let cursor = $state(-1);

  function scrollCursorIntoView(i: number) {
    const els = listEl?.querySelectorAll<HTMLElement>("[data-rowkey]");
    els?.[i]?.scrollIntoView({ block: "nearest" });
  }

  function pickRow(r: LibRow) {
    if (r.kind === "folder") ontoggle(r.key);
    else if (r.kind === "item") onpick({ kind: "item", id: r.key });
    else if (r.kind === "project") onpick({ kind: "project", key: r.key });
    else if (r.file) onpick({ kind: "playbook", parent: r.parent, file: r.file });
  }

  function onKeydown(event: KeyboardEvent) {
    if (rows.length === 0) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      const next = nextCursor(event.key, cursor, rows.length, 1);
      if (next === null) return;
      event.preventDefault();
      cursor = next;
      scrollCursorIntoView(next);
      return;
    }
    const row = rows[cursor];
    if (!row) return;
    const folds = row.kind === "folder" || (row.kind === "project" && row.entry.b.kind === "ansible");
    if (event.key === "Enter") {
      event.preventDefault();
      pickRow(row);
    } else if ((event.key === "ArrowRight" || event.key === "ArrowLeft") && folds) {
      event.preventDefault();
      ontoggle(row.key);
    }
  }

  // ── Right-click menus ──────────────────────────────────────────────────────
  // The menu itself is the panel's: a popup is fixed, and a fixed element
  // cannot stand inside the panel's query container. The tree only says what
  // the menu holds and where it opened.

  /** «Move to folder»: the folders, nested, and out of every folder. */
  function moveToItems(memberKey: string): MenuItem[] {
    const under = (parent: string | null): MenuItem[] =>
      [...folders]
        .filter((f) => f.parent === parent)
        .sort((a, b) => a.name.localeCompare(b.name))
        .map((f) => ({
          kind: "submenu" as const,
          key: `to-${f.id}`,
          icon: "folder" as const,
          label: f.name,
          items: [{ label: t("scenarios.moveToHere"), disabled: members[memberKey] === f.id, onSelect: () => onmove([memberKey], f.id) }, ...under(f.id)],
        }));
    return [
      ...under(null),
      { kind: "separator" as const },
      { label: t("scenarios.noFolder"), disabled: members[memberKey] === undefined, onSelect: () => onmove([memberKey], null) },
    ];
  }

  function openFolderMenu(e: MouseEvent, row: Extract<LibRow, { kind: "folder" }>) {
    e.preventDefault();
    e.stopPropagation();
    onmenu({
      x: e.clientX,
      y: e.clientY,
      items: [
        { icon: "folderPlus", label: t("scenarios.folder.new"), onSelect: () => onnewfolder(row.key) },
        { icon: "pencil", label: t("tree.renameFolder"), onSelect: () => onrenamefolder(row.key) },
        { kind: "separator" },
        { icon: "trash", danger: true, label: t("scenarios.folder.remove"), onSelect: () => onremovefolder(row.key) },
      ],
    });
  }

  function openItemMenu(e: MouseEvent, row: Extract<LibRow, { kind: "item" }>) {
    e.preventDefault();
    e.stopPropagation();
    const item = row.item;
    const memberKey = memberKeyOfItem(item.id);
    onmenu({
      x: e.clientX,
      y: e.clientY,
      items: [
        { icon: "pencil", label: t("scenarios.recipe.edit"), onSelect: () => onedititem(item) },
        ...(item.kind === "recipe" && item.origin === "own"
          ? [{ icon: "listCheck" as const, label: item.meta ? t("scenarios.header.edit") : t("scenarios.header.add"), onSelect: () => oneditheaderitem(item) }]
          : []),
        { kind: "submenu", key: "move", icon: "folder", label: t("scenarios.moveTo"), items: moveToItems(memberKey) },
        ...(item.origin === "source"
          ? [{ icon: "copy" as const, label: t("scenarios.recipe.copy"), onSelect: () => oncopyitem(item) }]
          : [{ kind: "separator" as const }, { icon: "trash" as const, danger: true, label: t("scenarios.recipe.delete"), onSelect: () => ondeleteitem(item) }]),
      ],
    });
  }

  function openProjectMenu(e: MouseEvent, row: Extract<LibRow, { kind: "project" }>) {
    e.preventDefault();
    e.stopPropagation();
    onmenu({
      x: e.clientX,
      y: e.clientY,
      items: [
        { icon: "arrowRight", label: t("scenarios.project.open"), onSelect: () => onopenproject(row.entry) },
        { icon: "pin", label: row.entry.source ? t("scenarios.project.pin") : t("scenarios.project.unpin"), onSelect: () => onpinproject(row.entry) },
        { kind: "submenu", key: "move", icon: "folder", label: t("scenarios.moveTo"), items: moveToItems(memberKeyOfProject(row.entry.b)) },
      ],
    });
  }

  function openPlaybookMenu(e: MouseEvent, row: Extract<LibRow, { kind: "playbook" }>) {
    e.preventDefault();
    e.stopPropagation();
    const entry = rows.find((r): r is Extract<LibRow, { kind: "project" }> => r.kind === "project" && r.key === row.parent)?.entry;
    if (!entry) return;
    onmenu({
      x: e.clientX,
      y: e.clientY,
      items: [{ icon: "play", label: t("scenarios.playbook.runThis", { file: row.file }), onSelect: () => onrunplaybookfile(entry.b, row.file) }],
    });
  }

  function openEmptyMenu(e: MouseEvent) {
    e.preventDefault();
    e.stopPropagation();
    onmenu({
      x: e.clientX,
      y: e.clientY,
      items: [
        { icon: "folderPlus", label: t("scenarios.folder.new"), onSelect: () => onnewfolder(null) },
        ...(sources.length
          ? [
              {
                kind: "submenu" as const,
                key: "stop-reading",
                icon: "folderOff" as const,
                label: t("scenarios.sources.stopReading"),
                items: sources.map((dir) => ({ icon: "close" as const, label: folderNameOf(dir), hint: dir, onSelect: () => onRemoveSource(dir) })),
              },
            ]
          : []),
      ],
    });
  }

  // ── Dragging things into folders ───────────────────────────────────────────
  type DragItem = { kind: "item" | "project" | "folder"; id: string; b?: ProjectBookmark };
  let dragCandidate: DragItem | null = null;
  let dragKind = $state<DragItem["kind"] | null>(null);
  let dragId = $state<string | null>(null);
  let dragB = $state<ProjectBookmark | null>(null);
  let dropTarget = $state<string | null>(null);
  let dragLabel = $state("");
  let startX = 0;
  let startY = 0;
  let dragX = $state(0);
  let dragY = $state(0);
  let stopEscape: (() => void) | null = null;

  const canDrop = (target: string | null): boolean => dropAllowed(folders, target, dragKind, dragId);

  function endDrag() {
    dragCandidate = null;
    dragKind = null;
    dragId = null;
    dragB = null;
    dropTarget = null;
    ghost = null;
    stopEscape?.();
    stopEscape = null;
  }

  function startDrag(event: PointerEvent, item: DragItem, label: string) {
    // A press on an action inside the row (a project's chevron) moves nothing;
    // the row itself — a button for a file, a div for a folder and a project —
    // is what drags.
    const pressed = (event.target as HTMLElement).closest("button");
    if (pressed && pressed !== event.currentTarget) return;
    dragCandidate = item;
    dragLabel = label;
    startX = event.clientX;
    startY = event.clientY;
    // A press-drag moves the row; it never selects the rows' text.
    holdSelection();
  }

  function listPointerMove(event: PointerEvent) {
    if (dragCandidate === null || !listEl) return;
    if (dragId === null) {
      if (!passedThreshold(startX, startY, event.clientX, event.clientY, 5)) return;
      dragKind = dragCandidate.kind;
      dragId = dragCandidate.id;
      dragB = dragCandidate.b ?? null;
      stopEscape?.();
      // The key goes no further than this drag: it cancels it and nothing else.
      stopEscape = cancelOnEscape(
        () => dragId !== null,
        () => endDrag(),
      );
      try {
        listEl.setPointerCapture(event.pointerId);
      } catch (e) {
        // A scripted event carries a pointer the browser does not know as
        // active; the drag goes on without the capture.
        swallowed("scenarios", "the drag's pointer was not captured", e);
      }
    }
    dragX = event.clientX;
    dragY = event.clientY;
    ghost = { label: dragLabel, icon: dragKind === "folder" ? "folder" : dragKind === "project" ? "package" : "script", x: dragX, y: dragY };
    dropTarget = dropTargetAt(event.clientX, event.clientY);
  }

  function listPointerUp(event: PointerEvent) {
    const kind = dragKind;
    const id = dragId;
    const b = dragB;
    const target = dropTarget;
    if (id !== null) {
      try {
        listEl?.releasePointerCapture(event.pointerId);
      } catch (e) {
        /* already released */
        swallowed("scenarios", "the pointer was not released", e);
      }
      if (canDrop(target)) {
        const to = target === "" ? null : target;
        if (kind === "folder") onmovefolder(id, to);
        else if (b) onmove([memberKeyOfProject(b)], to);
        else if (kind === "item") onmove([memberKeyOfItem(id)], to);
      }
    }
    endDrag();
  }
</script>

{#snippet guides(depth: number)}
  {#each Array.from({ length: depth }) as _, i (i)}
    <span class="pointer-events-none absolute bottom-0 top-0 border-l border-muted/30" style="left: {i + 0.5}rem"></span>
  {/each}
{/snippet}

<div
  bind:this={listEl}
  data-drop=""
  role="tree"
  tabindex="0"
  onkeydown={onKeydown}
  oncontextmenu={openEmptyMenu}
  onpointermove={listPointerMove}
  onpointerup={listPointerUp}
  onpointercancel={listPointerUp}
  class="min-h-0 flex-1 overflow-y-auto {dragId ? 'cursor-grabbing' : ''} focus:outline-none"
  data-testid="scenarios-list"
>
  {#if rows.length === 0}
    {#if query.trim()}
      <div class="px-3 py-4 text-center text-sm text-muted">{t("common.nothingFound")}</div>
    {:else}
      <p class="px-2.5 py-1 text-meta text-muted" data-testid="scenarios-empty">{t("scenarios.empty")}</p>
    {/if}
  {/if}
  {#each rows as r, i (r.kind + ":" + r.key)}
    {@const selected = pickedRow(r)}
    {@const atCursor = cursor === i}
    {#if r.kind === "folder"}
      {@const open = !collapsed.has(r.key)}
      <!-- svelte-ignore a11y_click_events_have_key_events -->
      <div
        data-drop={r.key}
        data-rowkey={r.key}
        role="treeitem"
        aria-expanded={open}
        aria-selected={false}
        tabindex="-1"
        style="padding-left: {r.depth + 0.625}rem"
        class="relative flex h-6 w-full cursor-pointer items-center gap-1.5 pr-2 text-xs hover:bg-edge/40 {atCursor ? 'bg-accent/10' : ''} {dropTarget === r.key && canDrop(r.key)
          ? 'ring-1 ring-inset ring-accent'
          : ''} {dragKind === 'folder' && dragId === r.key ? 'opacity-50' : ''}"
        data-testid="folder-row"
        onpointerdown={(e) => startDrag(e, { kind: "folder", id: r.key }, r.name)}
        oncontextmenu={(e) => openFolderMenu(e, r)}
        onclick={() => {
          ontoggle(r.key);
          listEl?.focus();
        }}
      >
        {#if r.depth}{@render guides(r.depth)}{/if}
        <span class="flex h-4 w-4 shrink-0 items-center justify-center text-muted">
          <Icon name={open ? "chevronDown" : "chevronRight"} size={14} />
        </span>
        <Icon name="folder" size={13} class="text-muted" />
        <span class="min-w-0 flex-1 truncate text-text">{r.name}</span>
        <span class="shrink-0 text-caption tabular-nums text-muted">{r.count}</span>
      </div>
    {:else if r.kind === "project"}
      {@const ansible = r.entry.b.kind === "ansible"}
      {@const open = !collapsed.has(r.key)}
      <!-- svelte-ignore a11y_click_events_have_key_events -->
      <div
        data-rowkey={r.key}
        role="treeitem"
        aria-expanded={ansible ? open : undefined}
        aria-selected={selected}
        tabindex="-1"
        style="padding-left: {r.depth + 0.625}rem"
        class="group relative flex h-6 w-full cursor-pointer items-center gap-1.5 pr-2 text-xs hover:bg-edge/40 {selected ? 'bg-accent/10' : atCursor ? 'bg-edge/60' : ''} {dragKind === 'project' && dragId === r.key ? 'opacity-50' : ''}"
        use:tooltip={`${serverName(r.entry.b.serverId)}:${r.entry.b.root}`}
        data-testid="project-row"
        onpointerdown={(e) => startDrag(e, { kind: "project", id: r.key, b: r.entry.b }, r.name)}
        oncontextmenu={(e) => openProjectMenu(e, r)}
        onclick={() => {
          onpick({ kind: "project", key: r.key });
          listEl?.focus();
        }}
        ondblclick={() => onopenproject(r.entry)}
      >
        {#if r.depth}{@render guides(r.depth)}{/if}
        {#if ansible}
          <button
            type="button"
            class="flex h-4 w-4 shrink-0 items-center justify-center rounded text-muted hover:text-text"
            aria-label={t("tree.toggleFolder")}
            use:tooltip={open ? t("tree.collapse") : t("tree.expand")}
            onclick={(e) => {
              e.stopPropagation();
              ontoggle(r.key);
            }}
          >
            <Icon name={open ? "chevronDown" : "chevronRight"} size={14} />
          </button>
        {:else}
          <span class="h-4 w-4 shrink-0"></span>
        {/if}
        <Icon name="package" size={13} class={ansible ? "text-warn" : "text-accent"} />
        <span class="min-w-0 flex-1 truncate text-text">{r.name}</span>
        {#if internal(r.entry.b.root)}<span class="shrink-0 rounded bg-edge px-1 text-caption text-muted">{t("scenarios.project.internal")}</span>{/if}
        <span class="shrink-0 rounded px-1.5 text-caption {ansible ? 'bg-warn/15 text-warn' : 'bg-accent/15 text-accent'}">{ansible ? "Ansible" : "Terraform"}</span>
      </div>
    {:else if r.kind === "playbook"}
      {#if r.file}
        <button
          type="button"
          data-rowkey={r.key}
          role="treeitem"
          aria-selected={selected}
          tabindex="-1"
          style="padding-left: {r.depth + 1.625}rem"
          class="group relative flex h-6 w-full items-center gap-1.5 pr-2 text-left text-xs hover:bg-edge/40 {selected ? 'bg-accent/10' : atCursor ? 'bg-edge/60' : ''}"
          data-testid="project-playbook-row"
          onclick={() => {
            onpick({ kind: "playbook", parent: r.parent, file: r.file });
            listEl?.focus();
          }}
          oncontextmenu={(e) => openPlaybookMenu(e, r)}
        >
          {@render guides(r.depth)}
          <Icon name="gearPlay" size={12} class="text-warn" />
          <span class="min-w-0 flex-1 truncate font-mono text-text">{r.file}</span>
          <span class="invisible shrink-0 rounded p-0.5 text-muted group-hover:visible hover:text-accent" aria-hidden="true" use:tooltip={t("scenarios.playbook.runThis", { file: r.file })}><Icon name="play" size={10} /></span>
        </button>
      {:else}
        <div data-rowkey={r.key} role="treeitem" aria-selected={false} tabindex="-1" style="padding-left: {r.depth + 1.625}rem" class="relative flex h-6 w-full items-center gap-1.5 pr-2 text-xs" data-testid="project-unreachable">
          {@render guides(r.depth)}
          <span class="min-w-0 flex-1 truncate text-meta text-muted">{t("scenarios.unreachable")}</span>
        </div>
      {/if}
    {:else}
      {@const name = itemName(r.item)}
      <button
        type="button"
        data-rowkey={r.key}
        role="treeitem"
        aria-selected={selected}
        tabindex="-1"
        style="padding-left: {r.depth + 0.625}rem"
        class="relative flex h-6 w-full items-center gap-1.5 pr-2 text-left text-xs hover:bg-edge/40 {selected ? 'bg-accent/10' : atCursor ? 'bg-edge/60' : ''} {dragKind === 'item' && dragId === r.key ? 'opacity-50' : ''}"
        use:tooltip={r.item.id}
        data-testid={r.item.kind === "playbook" ? "playbook-row" : "recipe-row"}
        onpointerdown={(e) => startDrag(e, { kind: "item", id: r.key }, name)}
        oncontextmenu={(e) => openItemMenu(e, r)}
        onclick={() => {
          onpick({ kind: "item", id: r.key });
          listEl?.focus();
        }}
      >
        {#if r.depth}{@render guides(r.depth)}{/if}
        <span class="h-4 w-4 shrink-0"></span>
        {#if r.item.kind === "playbook"}
          <Icon name="gearPlay" size={13} class="text-warn" />
        {:else}
          <Icon name="script" size={13} class={r.item.meta ? "text-accent" : "text-warn"} />
        {/if}
        <span class="min-w-0 flex-1 truncate text-text {name === r.item.file ? 'font-mono' : ''}">{name}</span>
        {#if r.item.kind === "recipe" && !r.item.meta}
          <span class="shrink-0 text-caption text-warn" use:tooltip={r.item.error ?? ""}>{t("scenarios.recipe.noHeaderShort")}</span>
        {:else if r.item.kind === "playbook" && !r.item.book}
          <span class="shrink-0 text-caption text-warn" use:tooltip={r.item.error ?? ""}>{t("scenarios.playbook.unreadableShort")}</span>
        {:else if name !== r.item.file}
          <span class="max-w-[45%] shrink-0 truncate font-mono text-caption text-muted">{r.item.file}</span>
        {/if}
      </button>
    {/if}
  {/each}
</div>

