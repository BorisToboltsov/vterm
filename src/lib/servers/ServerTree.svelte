<script lang="ts">
  // The "Servers" tool panel: searchable, foldered tree of saved servers with
  // pointer-based drag-and-drop (servers into folders; folders into folders).
  // Content-only — the dock it sits in (Dock.svelte) owns the tab, the width and
  // the collapse, so the tree works the same in any dock. Owns its own
  // search/folder-collapse/drag UI state and emits intents via callbacks; all
  // data mutation (persisting moves, opening modals) happens in the parent.
  import { swallowed } from "../api/diag";
  import type { ServerProfile } from "../types";
  import { tooltip } from "../actions/tooltip";
  import {
    buildTreeRows,
    dropAllowed as treeDropAllowed,
    groupOf,
    nameOf,
    rowBadges,
    serversInSubtree,
    type TreeRow,
  } from "./tree";
  import { dropTargetAt, holdSelection, passedThreshold } from "../actions/drag";
  import { nextCursor } from "../files/filekeys";
  import { serverDots } from "../stores/tabs.svelte";
  import Icon from "../ui/Icon.svelte";
  import FilterField from "../ui/FilterField.svelte";
  import { resolveServerIcon, resolveServerColorClass } from "./servericons";
  import { fade } from "svelte/transition";
  import { motion } from "../ui/motion";
  import EmptyState from "../ui/EmptyState.svelte";
  import ContextMenu from "../ui/ContextMenu.svelte";
  import type { MenuItem, OpenMenu } from "../ui/ctxmenu";
  import { writeClipboard } from "../app/clipboard";
  import { t } from "../i18n";
  import type { TabLogin } from "../types";
  import { choiceUser, defaultLoginId, defaultUser, serverLogins } from "./logins";

  let {
    servers,
    folders,
    selectedId,
    selectedFolder,
    connections,
    onSelect,
    onSelectFolder,
    onConnect,
    onConnectAs,
    onAddServer,
    onEditServer,
    onDuplicateServer,
    onDeleteServer,
    onNewFolder,
    onRenameFolder,
    onDeleteFolder,
    onMoveServer,
    onMoveFolder,
    quick = undefined,
  }: {
    servers: ServerProfile[];
    folders: string[];
    selectedId: string | null;
    /** Highlighted folder path; a new server created while set lands in it. */
    selectedFolder: string | null;
    /** serverId → statuses of its open SSH tabs, for the connection dots. */
    connections: Record<string, string[]>;
    onSelect: (id: string) => void;
    onSelectFolder: (path: string) => void;
    onConnect: () => void;
    /** Connect with a login of the server (ADR 0074), or `"pick"` — ask which. */
    onConnectAs?: (server: ServerProfile, login: TabLogin | "pick") => void;
    onAddServer: () => void;
    onEditServer: (server: ServerProfile) => void;
    onDuplicateServer: (server: ServerProfile) => void;
    onDeleteServer: (server: ServerProfile) => void;
    onNewFolder: (parent: string) => void;
    onRenameFolder: (path: string) => void;
    onDeleteFolder: (path: string) => void;
    onMoveServer: (id: string, group: string | null) => void;
    onMoveFolder: (path: string, parent: string | null) => void;
    /** "Quick scenarios" of a row (ADR 0093): the recipes set up for it, opened
     * with the row's servers — never run — and the way to set them up. The data
     * and the dialog are the page's. */
    quick?: {
      recipesOf: (key: string) => string[];
      nameOf: (recipeId: string) => string | null;
      onpick: (recipeId: string, serverIds: string[]) => void;
      onsetup: (key: string, serverIds: string[]) => void;
    };
  } = $props();

  let serverSearch = $state("");

  // Collapsed folder paths, persisted between runs.
  const COLLAPSE_KEY = "vterm.collapsedFolders";
  let collapsedFolders = $state<string[]>(
    (() => {
      try {
        return JSON.parse(localStorage.getItem(COLLAPSE_KEY) ?? "[]");
      } catch {
        return [];
      }
    })(),
  );
  $effect(() => {
    try {
      localStorage.setItem(COLLAPSE_KEY, JSON.stringify(collapsedFolders));
    } catch (e) {
      /* non-fatal */
      swallowed("servers", "the folded folders were not kept", e, "warn");
    }
  });

  const treeRows = $derived<TreeRow[]>(
    buildTreeRows({ servers, folders, search: serverSearch, collapsed: collapsedFolders }),
  );

  function toggleFolder(path: string) {
    collapsedFolders = collapsedFolders.includes(path)
      ? collapsedFolders.filter((p) => p !== path)
      : [...collapsedFolders, path];
  }

  // ── Right-click menus ───────────────────────────────────────────────────────
  // Surface the same actions the hover buttons expose. Right-clicking a row
  // selects it first, so keyboard focus follows the menu target.
  let ctxMenu = $state<OpenMenu | null>(null);

  let searchField: FilterField | undefined;
  function searchItems(): MenuItem[] {
    return [{ kind: "submenu", key: "server-search", icon: "search", label: t("list.filters"), items: [
      { icon: "search", label: t("list.find"), onSelect: () => searchField?.focus() },
      { icon: "close", label: t("list.clear"), disabled: !serverSearch, onSelect: () => (serverSearch = "") },
    ] }];
  }
  /** «Quick scenarios»: the row's recipes by name, and the way to set them up (ADR 0093). */
  function quickItems(key: string, serverIds: string[]): MenuItem[] {
    if (!quick) return [];
    const names = quick
      .recipesOf(key)
      .map((id) => ({ id, name: quick.nameOf(id) }))
      .filter((x): x is { id: string; name: string } => x.name !== null);
    return [
      ...names.map((x) => ({ icon: "script" as const, label: x.name, onSelect: () => quick!.onpick(x.id, serverIds) })),
      ...(names.length ? [{ kind: "separator" as const }] : []),
      { icon: "settings" as const, label: t("scenarios.quick.setup"), onSelect: () => quick!.onsetup(key, serverIds) },
    ];
  }

  function openEmptyMenu(e: MouseEvent) {
    e.preventDefault();
    e.stopPropagation();
    ctxMenu = { x: e.clientX, y: e.clientY, items: [
      { icon: "server", label: t("tree.addServer"), onSelect: () => { onSelectFolder(""); onAddServer(); } },
      { icon: "folderPlus", label: t("tree.newFolder"), onSelect: () => onNewFolder("") },
      ...searchItems(),
    ] };
  }

  function openServerMenu(e: MouseEvent, server: ServerProfile) {
    e.preventDefault();
    e.stopPropagation();
    onSelect(server.id);
    ctxMenu = {
      x: e.clientX,
      y: e.clientY,
      items: [
        {
          icon: "plug",
          label: t("common.connect"),
          // Whom a plain connect logs in as (ADR 0074).
          hint: choiceUser(server, undefined) ?? undefined,
          onSelect: () => {
            onSelect(server.id);
            onConnect();
          },
        },
        {
          kind: "submenu",
          key: "connect-as",
          icon: "users",
          label: t("logins.connectAs"),
          items: [
            ...serverLogins(server)
              .filter((l) => l.id !== defaultLoginId(server))
              .map((l) => ({
                label: l.username,
                hint: l.authMethod === "key" ? t("logins.byKey") : t("logins.byPassword"),
                onSelect: () => {
                  onSelect(server.id);
                  onConnectAs?.(server, { id: l.id });
                },
              })),
            {
              label: t("logins.otherMenu"),
              onSelect: () => {
                onSelect(server.id);
                onConnectAs?.(server, "pick");
              },
            },
          ],
        },
        { icon: "pencil", label: t("tree.editServer"), onSelect: () => onEditServer(server) },
        { icon: "copy", label: t("tree.duplicateServer"), onSelect: () => onDuplicateServer(server) },
        { kind: "separator" },
        {
          icon: "copy",
          label: t("ctx.copyHost"),
          onSelect: () => void writeClipboard(`${defaultUser(server)}@${server.host}`),
        },
        {
          icon: "copy",
          label: t("ctx.copyName"),
          onSelect: () => void writeClipboard(server.alias),
        },
        { kind: "separator" },
        {
          icon: "trash",
          danger: true,
          label: t("tree.deleteServer"),
          onSelect: () => onDeleteServer(server),
        },
        ...(quick
          ? [{ kind: "separator" as const }, { kind: "submenu" as const, key: "quick", icon: "play" as const, label: t("scenarios.quick.title"), items: quickItems(`server:${server.id}`, [server.id]) }]
          : []),
        { kind: "separator" },
        ...searchItems(),
      ],
    };
  }

  function openFolderMenu(e: MouseEvent, path: string) {
    e.preventDefault();
    e.stopPropagation();
    onSelectFolder(path);
    ctxMenu = {
      x: e.clientX,
      y: e.clientY,
      items: [
        { icon: "folderPlus", label: t("tree.newSubfolder"), onSelect: () => onNewFolder(path) },
        {
          icon: "server",
          label: t("ctx.addServerHere"),
          onSelect: () => {
            onSelectFolder(path);
            onAddServer();
          },
        },
        { icon: "pencil", label: t("tree.renameFolder"), onSelect: () => onRenameFolder(path) },
        { kind: "separator" },
        {
          icon: "trash",
          danger: true,
          label: t("tree.deleteFolder"),
          onSelect: () => onDeleteFolder(path),
        },
        ...(quick
          ? [{ kind: "separator" as const }, { kind: "submenu" as const, key: "quick", icon: "play" as const, label: t("scenarios.quick.title"), items: quickItems(`folder:${path}`, serversInSubtree(servers, path).map((s) => s.id)) }]
          : []),
        { kind: "separator" },
        ...searchItems(),
      ],
    };
  }

  // ── Keyboard navigation (roving frame-cursor at the tree level) ────────────
  // The cursor is simply the currently-selected row: `↑`/`↓` move the single
  // selection through the flat row list (server → `onSelect`, folder →
  // `onSelectFolder`), drawing an accent frame around it. `Enter` connects a
  // server or toggles a folder's collapse (по аналогии с SFTP-панелью); `Delete`
  // removes the server/folder (with the parent's confirmation). No Space-select
  // and no other combos — mirrors the request. Keydown is handled once on the
  // focusable list container; rows carry roving `tabindex="-1"`.
  const cursorIndex = $derived(
    treeRows.findIndex((r) =>
      r.kind === "server" ? r.server.id === selectedId : r.path === selectedFolder,
    ),
  );

  function selectRow(row: TreeRow) {
    if (row.kind === "folder") onSelectFolder(row.path);
    else onSelect(row.server.id);
  }

  function scrollRowIntoView(i: number) {
    const els = listEl?.querySelectorAll<HTMLElement>(
      '[data-testid="folder-row"],[data-testid="server-row"]',
    );
    els?.[i]?.scrollIntoView({ block: "nearest" });
  }

  function onTreeKeydown(event: KeyboardEvent) {
    const rows = treeRows;
    if (rows.length === 0) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      const next = nextCursor(event.key, cursorIndex, rows.length, 1);
      if (next === null) return;
      event.preventDefault();
      selectRow(rows[next]);
      scrollRowIntoView(next);
      return;
    }
    const row = rows[cursorIndex];
    if (!row) return;
    if (event.key === "Enter") {
      event.preventDefault();
      if (row.kind === "folder") toggleFolder(row.path);
      else {
        onSelect(row.server.id);
        // ⌥↵ asks which login (ADR 0074).
        if (event.altKey && onConnectAs) onConnectAs(row.server, "pick");
        else onConnect();
      }
    } else if (event.key === "Delete" || event.key === "Backspace") {
      event.preventDefault();
      if (row.kind === "folder") onDeleteFolder(row.path);
      else onDeleteServer(row.server);
    }
  }

  // ── Drag servers and folders into folders (pointer-based) ──────────────────
  type DragItem = { kind: "server" | "folder"; id: string };
  let listEl = $state<HTMLDivElement>();
  let dragCandidate: DragItem | null = null;
  let dragKind = $state<"server" | "folder" | null>(null);
  let dragId = $state<string | null>(null);
  let dropTarget = $state<string | null>(null);
  let startX = 0;
  let startY = 0;
  let dragX = $state(0);
  let dragY = $state(0);

  const draggingServer = $derived(
    dragKind === "server" && dragId
      ? (servers.find((s) => s.id === dragId) ?? null)
      : null,
  );
  const draggingFolder = $derived(dragKind === "folder" ? dragId : null);
  const dropAllowed = (target: string | null) => treeDropAllowed(target, dragKind, dragId);

  function startDrag(event: PointerEvent, item: DragItem) {
    if ((event.target as HTMLElement).closest("button")) return;
    dragCandidate = item;
    startX = event.clientX;
    startY = event.clientY;
    // A press-drag moves the row; it never selects the rows' text.
    holdSelection();
  }
  const serverPointerDown = (e: PointerEvent, id: string) =>
    startDrag(e, { kind: "server", id });
  const folderPointerDown = (e: PointerEvent, path: string) =>
    startDrag(e, { kind: "folder", id: path });

  function listPointerMove(event: PointerEvent) {
    if (dragCandidate === null || !listEl) return;
    if (dragId === null) {
      if (!passedThreshold(startX, startY, event.clientX, event.clientY, 5)) return;
      dragKind = dragCandidate.kind;
      dragId = dragCandidate.id;
      listEl.setPointerCapture(event.pointerId);
    }
    dragX = event.clientX;
    dragY = event.clientY;
    dropTarget = dropTargetAt(event.clientX, event.clientY);
  }

  function listPointerUp(event: PointerEvent) {
    const kind = dragKind;
    const id = dragId;
    const target = dropTarget;
    if (id !== null) {
      try {
        listEl?.releasePointerCapture(event.pointerId);
      } catch (e) {
        /* already released */
        swallowed("servers", "the pointer was not released", e);
      }
      if (kind === "server" && target !== null) {
        const server = servers.find((s) => s.id === id);
        if (server && groupOf(server) !== target) onMoveServer(id, target || null);
      } else if (kind === "folder" && dropAllowed(target)) {
        onMoveFolder(id, target || null);
      }
    }
    dragCandidate = null;
    dragKind = null;
    dragId = null;
    dropTarget = null;
  }
</script>

<div class="flex h-full min-h-0 flex-col" data-testid="server-tree">
  <div class="flex items-center gap-1 p-2">
    <FilterField
      bind:this={searchField}
      bind:value={serverSearch}
      placeholder={t("tree.searchPlaceholder")}
      shown={serverSearch.trim() ? treeRows.length : null}
      total={serverSearch.trim() ? servers.length : null}
      class="flex-1"
      testid="server-search"
    />
    <button
      class="flex shrink-0 items-center rounded p-1.5 text-muted hover:bg-edge hover:text-text"
      use:tooltip={t("tree.newFolder")}
      aria-label={t("tree.newFolder")}
      onclick={() => onNewFolder("")}
    >
      <Icon name="folderPlus" size={14} />
    </button>
    <button
      data-testid="add-server"
      class="flex shrink-0 items-center rounded p-1.5 text-muted hover:bg-edge hover:text-text"
      use:tooltip={t("tree.addServer")}
      aria-label={t("tree.addServer")}
      onclick={onAddServer}
    >
      <Icon name="filePlus" size={14} />
    </button>
  </div>
  <div
    bind:this={listEl}
    data-drop=""
    role="tree"
    oncontextmenu={openEmptyMenu}
    tabindex="0"
    onkeydown={onTreeKeydown}
    onpointermove={listPointerMove}
    onpointerup={listPointerUp}
    onpointercancel={listPointerUp}
    class="min-h-0 flex-1 overflow-y-auto {dragId ? 'cursor-grabbing' : ''}"
  >
    <!-- Vertical guides marking each nesting level. -->
    {#snippet guides(depth: number)}
      {#each Array.from({ length: depth }) as _, i (i)}
        <span
          class="pointer-events-none absolute bottom-0 top-0 border-l border-muted/30"
          style="left: {i + 0.5}rem"
        ></span>
      {/each}
    {/snippet}
    {#each treeRows as row (row.kind === "folder" ? "f:" + row.path : "s:" + row.server.id)}
      {#if row.kind === "folder"}
        <!-- svelte-ignore a11y_click_events_have_key_events -->
        <!-- Keyboard is handled at the focusable list container (roving focus). -->
        <div
          data-drop={row.path}
          data-testid="folder-row"
          data-folder-path={row.path}
          role="treeitem"
          aria-selected={selectedFolder === row.path}
          tabindex="-1"
          style="padding-left: {row.depth}rem"
          onpointerdown={(e) => folderPointerDown(e, row.path)}
          oncontextmenu={(e) => openFolderMenu(e, row.path)}
          onclick={() => {
            onSelectFolder(row.path);
            listEl?.focus();
          }}
          class="group @container relative flex cursor-grab items-center gap-1 border-l-2 py-1 pr-2 text-sm transition duration-150 {selectedFolder ===
          row.path
            ? 'border-accent outline outline-1 -outline-offset-1 outline-accent/70'
            : 'border-transparent'} {dropTarget === row.path && dropAllowed(row.path)
            ? 'bg-accent/20 ring-1 ring-inset ring-accent'
            : selectedFolder === row.path
              ? 'bg-edge'
              : 'hover:bg-edge'} {dragKind === 'folder' && dragId === row.path
            ? 'opacity-50'
            : ''}"
        >
          {@render guides(row.depth)}
          <button
            class="flex h-4 w-4 shrink-0 items-center justify-center rounded text-muted hover:text-text"
            use:tooltip={collapsedFolders.includes(row.path) ? t("tree.expand") : t("tree.collapse")}
            aria-label={t("tree.toggleFolder")}
            onclick={(e) => {
              e.stopPropagation();
              toggleFolder(row.path);
            }}
          >
            <Icon name={collapsedFolders.includes(row.path) ? "chevronRight" : "chevronDown"} size={14} />
          </button>
          <Icon name="folder" size={15} class="text-muted" />
          <span class="truncate font-medium">{row.name}</span>
          <span class="shrink-0 text-caption text-muted">{row.count}</span>
          <!-- Same switch as a server row: narrow — one «⋯» opening the
               right-click menu, wide — the three icons. The breakpoint is the
               server's 12rem plus the difference of right paddings (pr-7 vs
               pr-2), so a folder and a server at one depth switch at one dock
               width. -->
          <div
            class="invisible ml-auto flex shrink-0 items-center group-hover:visible @min-[13.25rem]:hidden"
            data-testid="folder-actions-compact"
          >
            <button
              class="rounded p-0.5 text-muted hover:text-accent"
              use:tooltip={t("tree.folderActions")}
              aria-label={t("tree.folderActions")}
              onclick={(e) => {
                e.stopPropagation();
                openFolderMenu(e, row.path);
              }}
            >
              <Icon name="dots" size={16} strokeWidth={3} />
            </button>
          </div>
          <div
            class="invisible ml-auto hidden shrink-0 items-center gap-1 group-hover:visible @min-[13.25rem]:flex"
            data-testid="folder-actions-full"
          >
            <button
              class="rounded p-0.5 text-muted hover:text-accent"
              use:tooltip={t("tree.renameFolder")}
              aria-label={t("tree.renameFolder")}
              onclick={(e) => {
                e.stopPropagation();
                onRenameFolder(row.path);
              }}
            >
              <Icon name="pencil" size={13} />
            </button>
            <button
              class="rounded p-0.5 text-muted hover:text-accent"
              use:tooltip={t("tree.newSubfolder")}
              aria-label={t("tree.newSubfolder")}
              onclick={(e) => {
                e.stopPropagation();
                onNewFolder(row.path);
              }}
            >
              <Icon name="plus" size={13} />
            </button>
            <button
              class="rounded p-0.5 text-muted hover:text-danger"
              use:tooltip={t("tree.deleteFolder")}
              aria-label={t("tree.deleteFolder")}
              onclick={(e) => {
                e.stopPropagation();
                onDeleteFolder(row.path);
              }}
            >
              <Icon name="trash" size={13} />
            </button>
          </div>
        </div>
      {:else}
        {@const dots = serverDots(connections[row.server.id] ?? [])}
        {@const badges = rowBadges(row.server)}
        <!-- svelte-ignore a11y_click_events_have_key_events -->
        <!-- Keyboard is handled at the focusable list container (roving focus). -->
        <div
          data-testid="server-row"
          data-server-alias={row.server.alias}
          role="button"
          tabindex="-1"
          style="padding-left: {row.depth}rem"
          class="group @container relative flex w-full cursor-pointer items-start gap-1 border-l-2 py-2 pr-7 text-left text-sm transition duration-150 hover:bg-edge {selectedId ===
          row.server.id
            ? 'border-accent bg-edge outline outline-1 -outline-offset-1 outline-accent/70'
            : 'border-transparent'} {dragKind === 'server' && dragId === row.server.id
            ? 'opacity-50'
            : ''}"
          onpointerdown={(e) => serverPointerDown(e, row.server.id)}
          oncontextmenu={(e) => openServerMenu(e, row.server)}
          onclick={() => {
            onSelect(row.server.id);
            listEl?.focus();
          }}
          ondblclick={(e) => (e.altKey && onConnectAs ? onConnectAs(row.server, "pick") : onConnect())}
        >
          {@render guides(row.depth)}
          <!-- Empty toggle column so servers align with folder icons. -->
          <span class="h-4 w-4 shrink-0"></span>
          <div class="min-w-0 flex-1">
            <!-- Alias + connection dots on one line, hugging the text (not the
                 right edge) so the hover action buttons never overlap them. One
                 dot per open SSH tab, overlapping, coloured by status with a thin
                 tonal ring; a connecting tab's dot gently pulses. -->
            <!-- On a wide row the alias line also reserves room for the three
                 hover actions (pr-10 on top of the row's pr-7), so they never
                 land on the name; a narrow row shows one «⋯» that fits pr-7. -->
            <div class="flex min-w-0 items-center gap-1.5 @min-[12rem]:pr-10">
              <Icon
                name={resolveServerIcon(row.server.icon)}
                size={15}
                class="shrink-0 {resolveServerColorClass(row.server.iconColor)}"
              />
              <span class="min-w-0 truncate font-medium">{row.server.alias}</span>
              {#if dots.dots.length > 0}
                <div
                  data-testid="conn-dots"
                  class="flex shrink-0 items-center"
                  use:tooltip={t("tree.activeConnections", {
                    count: (connections[row.server.id] ?? []).length,
                  })}
                >
                  <div class="flex items-center -space-x-[3px]">
                    {#each dots.dots as dot, i (i)}
                      <span
                        class="h-2.5 w-2.5 rounded-full {dot.cls}"
                        class:pulse-dot={dot.pulse}
                      ></span>
                    {/each}
                  </div>
                  {#if dots.extra > 0}
                    <span class="pl-1.5 text-caption font-medium text-muted">+{dots.extra}</span>
                  {/if}
                </div>
              {/if}
            </div>
            <div class="text-xs text-muted">
              {defaultUser(row.server)}@{row.server.host}:{row.server.port}
            </div>
            {#if badges.prod || badges.tags.length > 0}
              <div class="mt-1 flex flex-wrap gap-1">
                {#if badges.prod}
                  <span
                    class="rounded bg-bad/15 px-1.5 py-0.5 text-caption text-bad"
                    data-testid="server-prod-badge">prod</span
                  >
                {/if}
                {#each badges.tags as tag (tag)}
                  <span class="rounded bg-edge px-1.5 py-0.5 text-caption text-muted">{tag}</span>
                {/each}
              </div>
            {/if}
          </div>
          <!-- Narrow row (sidebar squeezed): one overflow button opening the
               same menu as right-click, so the actions never cover the alias. -->
          <div
            class="invisible absolute right-1.5 top-1.5 flex items-center group-hover:visible @min-[12rem]:hidden"
            data-testid="server-actions-compact"
          >
            <button
              class="rounded p-0.5 text-muted hover:text-accent"
              use:tooltip={t("tree.serverActions")}
              aria-label={t("tree.serverActions")}
              onclick={(e) => {
                e.stopPropagation();
                openServerMenu(e, row.server);
              }}
            >
              <!-- Heavier and larger than the other row actions: at 1.8 the three
                   dots were barely visible specks. -->
              <Icon name="dots" size={16} strokeWidth={3} />
            </button>
          </div>
          <div
            class="invisible absolute right-1.5 top-1.5 hidden items-center gap-1 group-hover:visible @min-[12rem]:flex"
            data-testid="server-actions-full"
          >
            <button
              class="rounded p-0.5 text-muted hover:text-accent"
              use:tooltip={t("tree.editServer")}
              aria-label={t("tree.editServer")}
              onclick={(e) => {
                e.stopPropagation();
                onEditServer(row.server);
              }}
            >
              <Icon name="pencil" size={13} />
            </button>
            <button
              class="rounded p-0.5 text-muted hover:text-accent"
              use:tooltip={t("tree.duplicateServer")}
              aria-label={t("tree.duplicateServer")}
              onclick={(e) => {
                e.stopPropagation();
                onDuplicateServer(row.server);
              }}
            >
              <Icon name="copy" size={13} />
            </button>
            <button
              class="rounded p-0.5 text-muted hover:text-danger"
              use:tooltip={t("tree.deleteServer")}
              aria-label={t("tree.deleteServer")}
              onclick={(e) => {
                e.stopPropagation();
                onDeleteServer(row.server);
              }}
            >
              <Icon name="trash" size={13} />
            </button>
          </div>
        </div>
      {/if}
    {:else}
      {#if servers.length === 0}
        <EmptyState
          icon="server"
          title={t("tree.emptyTitle")}
          hint={t("tree.emptyHint")}
        >
          <button
            data-testid="empty-add-server"
            class="rounded bg-edge px-3 py-1 text-sm font-medium hover:bg-accent hover:text-panel-alt"
            onclick={onAddServer}
          >
            {t("tree.addServer")}
          </button>
        </EmptyState>
      {:else}
        <div class="px-3 py-4 text-center text-sm text-muted">{t("common.nothingFound")}</div>
      {/if}
    {/each}
  </div>
</div>

<ContextMenu menu={ctxMenu} onclose={() => (ctxMenu = null)} />

<!-- Drag ghosts (pointer-events-none so elementFromPoint still sees the target). -->
{#if draggingServer}
  <div
    in:fade={motion()}
    class="pointer-events-none fixed z-50 w-56 rounded border border-accent bg-panel-alt px-3 py-2 text-sm opacity-90 shadow-lg"
    style="left: {dragX + 12}px; top: {dragY + 8}px"
  >
    <div class="font-medium">{draggingServer.alias}</div>
    <div class="truncate text-xs text-muted">
      {defaultUser(draggingServer)}@{draggingServer.host}:{draggingServer.port}
    </div>
  </div>
{/if}
{#if draggingFolder}
  <div
    in:fade={motion()}
    class="pointer-events-none fixed z-50 flex items-center gap-2 rounded border border-accent bg-panel-alt px-3 py-1.5 text-sm opacity-90 shadow-lg"
    style="left: {dragX + 12}px; top: {dragY + 8}px"
  >
    <Icon name="folder" size={15} />
    <span class="font-medium">{nameOf(draggingFolder)}</span>
  </div>
{/if}

<style>
  /* A connecting tab's dot gently breathes. Cheap transform/opacity only; the
     global reduced-motion guard (app.css) collapses it to no motion. */
  .pulse-dot {
    animation: conn-breathe 1.8s ease-in-out infinite;
  }
  @keyframes conn-breathe {
    0%,
    100% {
      transform: scale(1);
      opacity: 1;
    }
    50% {
      transform: scale(0.75);
      opacity: 0.55;
    }
  }
</style>
