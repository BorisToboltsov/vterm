<script lang="ts">
  import { nullWrittenByCall, writtenByCall } from "#lib/api/call.ts";
  import { diag, swallow, swallowed } from "#lib/api/diag.ts";
  import { onMount, untrack, tick } from "svelte";
  import { tooltip } from "#lib/actions/tooltip.ts";
  import { fade } from "svelte/transition";
  import { motion } from "#lib/ui/motion.ts";
  import { listen, type UnlistenFn } from "@tauri-apps/api/event";
  import {
    connectPlan,
    deleteServer,
    deleteFolderWithServers,
    forgetLoginSecret,
    addServerLogin,
    listFolders,
    listServers,
    moveFolder,
    setServerGroup,
    setServerNotes,
    localCwd,
    takePendingOpens,
    pickOpenFile,
    readShellHistory,
    writeToTerminal,
    serverToolsStatus,
    takeStoreWarnings,
    OPEN_FILE_EVENT,
    disconnect,
    listenHere,
    transferList,
    TARGETS_EVENT,
    closeWindow,
    reportWindowSummary,
    otherWindowsSummary,
    broadcastSettings,
    announceServersDeleted,
    CATALOG_EVENT,
    DRAG_EVENT,
    HANDOFF_EVENT,
    SERVERS_DELETED_EVENT,
    SETTINGS_EVENT,
    WINDOW_CLOSE_EVENT,
    WINDOWS_EVENT,
    type ServersDeleted,
    type SettingsBroadcast,
  } from "#lib/api/index.ts";
  import {
    isMainWindow,
    windowLabel,
  } from "#lib/windows/appwindow.ts";
  import {
    WINDOW_ROWS,
    ghostPlace,
    paneDetachOffered,
    paneMoveOffered,
    type TermSnapshot,
  } from "#lib/windows/tabhandoff.ts";
  import { waitView } from "#lib/tabs/tabrestore.ts";
  import { forgetSavedTabs, provideShellCwd } from "#lib/stores/tabrestore.svelte.ts";
  import { forgetMetrics, readMetrics } from "#lib/stores/metricsfeed.svelte.ts";
  import type { SectionId } from "#lib/monitoring/monproblems.ts";
  import { createRestoreFlow } from "#lib/page/restoreflow.svelte.ts";
  import type { ServerProfile, TabLogin } from "#lib/types.ts";
  import { storeWarningMessage } from "#lib/servers/storewarn.ts";
  import { sessionBarParts, sessionToolsInline, showSessionBar } from "#lib/terminal/sessionbar.ts";
  import ViewModeToggle from "#lib/ui/ViewModeToggle.svelte";
  import { moveConfirmKeys, nameOf, serversInSubtree, type MoveRequest } from "#lib/servers/tree.ts";
  import {
    dockDisplay,
    isPanelHidden,
    displayedDocks,
    layout,
    movePanel,
    resetPanelLayout,
    revealPanel,
    setDockCollapsed,
    setPanelHidden,
    toggleDock,
  } from "#lib/stores/layout.svelte.ts";
  import { dockOf, isPanelShown, PANEL_IDS, type PanelId } from "#lib/layout/docklayout.ts";
  import { glide } from "#lib/actions/drag.ts";
  import { moveLabel, moveTargets, panelLabel } from "#lib/layout/dockui.ts";
  import {
    activateTab,
    clearAdopt,
    closeTab as closeTabStore,
    tabsForServer,
    dotClass,
    findTab,
    focusPane,
    isLive,
    isMonitorable,
    joinPanes,
    monitoredSessionId,
    moveTabTo,
    newTabAction,
    nextTabIndex,
    openTab as openTabStore,
    connectTabWith,
    openLocalTab,
    reconnectTab as reconnectTabStore,
    setSplitRatio,
    setTabStatus,
    splitTabOff,
    tabsState,
    tilePanes,
    untilePanes,
    type NewTabAction,
    type Tab,
  } from "#lib/stores/tabs.svelte.ts";
  import {
    canSplit,
    findPane,
    gridFit,
    layoutRects,
    neighbourPane,
    orderedTabs,
    paneOf,
    panes,
    previewIncoming,
    previewTabs,
    shownTabs,
    type Edge,
    type Pane,
  } from "#lib/layout/splitlayout.ts";
  import {
    onScreenSessions,
    pendingAuthSession,
    confinedGhost,
    rectStyle,
    stripStyle,
  } from "#lib/layout/centerview.ts";
  import {
    beginPaneDrag,
    beginTabDrag,
    consumeTabDragClick,
    tabDrag,
  } from "#lib/stores/tabdrag.svelte.ts";
  import {
    INCOMING_TAB,
    applyDragMessage,
    incoming,
    incomingAsTab,
    parseDragMessage,
  } from "#lib/stores/tabincoming.svelte.ts";
  import SplitDivider from "#lib/layout/SplitDivider.svelte";
  import { handleClipboardShortcut } from "#lib/actions/clipboardKeys.ts";
  import TerminalView from "#lib/terminal/Terminal.svelte";
  import ConnectingOverlay from "#lib/connect/ConnectingOverlay.svelte";
  import type { ConnPhase } from "#lib/connect/connphase.ts";
  import { sshErrorView } from "#lib/connect/ssherror.ts";
  import { showNoSignal } from "#lib/connect/connlost.ts";
  import Dock from "#lib/layout/Dock.svelte";
  import DockPanel from "#lib/layout/DockPanel.svelte";
  import DockDragGhost from "#lib/layout/DockDragGhost.svelte";
  import EditorTab from "#lib/editor/EditorTab.svelte";
  import PipelinesTab from "#lib/pipeline/PipelinesTab.svelte";
  import ScenariosPanel from "#lib/scenarios/ScenariosPanel.svelte";
  import QuickRecipesDialog from "#lib/scenarios/QuickRecipesDialog.svelte";
  import type { LibraryRecipe } from "#lib/scenarios/recipelib.ts";
  import { libraryCommands } from "#lib/scenarios/palette.ts";
  import ProjectView from "#lib/scenarios/ProjectView.svelte";
  import DbPanel from "#lib/db/DbPanel.svelte";
  import DbConsole from "#lib/db/DbConsole.svelte";
  import DbActivityView from "#lib/db/DbActivityView.svelte";
  import DbTableView from "#lib/db/DbTableView.svelte";
  import DbKeyView from "#lib/db/DbKeyView.svelte";
  import DbRedisOverview from "#lib/db/DbRedisOverview.svelte";
  import type { TableRef } from "#lib/db/dbtable.ts";
  import { consoleArgv, profileFromContainer, profileTitle, type ContainerSeen } from "#lib/db/dbprofile.ts";
  import { dbViewIcon } from "#lib/db/dbviews.ts";
  import { parsePorts } from "#lib/docker/dockernet.ts";
  import { askNewDb, attachDb, catalogOf, connectDb, dbDoc, dbRunning, dbWork, dbWorking, dropDb, forgetDb, loadLocalDbs, profilesOf, readTable, showTableTab } from "#lib/stores/db.svelte.ts";
  import type { DbProfile } from "#lib/types.ts";
  import NewProjectDialog from "#lib/scenarios/NewProjectDialog.svelte";
  import { folderName, isPinned as isProjectPinned, togglePin, type ProjectBookmark } from "#lib/scenarios/bookmarks.ts";
  import type { ProjectKind } from "#lib/scenarios/project.ts";
  import { forgetScenarios, library, requestRecipePick, saveRecipe, tickSchedules } from "#lib/stores/scenarios.svelte.ts";
  import { asRecipe, freeFileName, recipeFileName } from "#lib/scenarios/recipe.ts";
  import DiffModal from "#lib/editor/DiffModal.svelte";
  import ToolInstallDialog from "#lib/editor/ToolInstallDialog.svelte";
  import SudoPrompt from "#lib/sudo/SudoPrompt.svelte";
  import type { ToolStatus } from "#lib/editor/servertools.ts";
  import { editorLangOrPlain } from "#lib/editor/editorlang.ts";
  import {
    getWorkspace,
    workspacesState,
    addScratchEditor,
    addProjectView,
    addDbView,
    renameDbKeyDoc,
    setConsoleText,
    type ProjectAsk,
    setEditorSaveIssue,
    carryEditor,
    type EditorDoc,
    isDirty,
    removeWorkspace,
    hasUnsaved,
    focusSessionZone,
    joinSessionZones,
    moveSessionViewNext,
    setSessionZoneRatio,
    showSessionView,
    splitSessionView,
  } from "#lib/stores/workspaces.svelte.ts";
  import { TERMINAL_VIEW, focusedFile, terminalFocused, terminalShown } from "#lib/layout/sessionviews.ts";
  import { beginViewDrag, consumeViewDragClick, viewDrag } from "#lib/stores/viewdrag.svelte.ts";
  import { removeChat, getChat, askAbout, type AskRequest } from "#lib/stores/aichat.svelte.ts";
  import { forgetCi } from "#lib/stores/ci.svelte.ts";
  import { dockCwd, removeDockState, setDockCwd } from "#lib/stores/dockstate.svelte.ts";
  import { baseName, parentOf, pathHints } from "#lib/files/fspath.ts";
  import { isAbsolutePath } from "#lib/tabs/tabrestore.ts";
  import { fileLinksAllowed } from "#lib/terminal/termfiles.ts";
  import { followUpdates, gitCwd, pollsLocalCwd } from "#lib/pathsync/followcwd.ts";
  import { aiReady } from "#lib/ai/ai.ts";
  import AiQuickAsk from "#lib/ai/AiQuickAsk.svelte";
  import SettingsPanel from "#lib/settings/SettingsPanel.svelte";
  import UtilitiesPanel from "#lib/utilities/UtilitiesPanel.svelte";
  import ServerFormModal from "#lib/servers/ServerFormModal.svelte";
  import NotesModal from "#lib/servers/NotesModal.svelte";
  import { hasNotes, notesTarget } from "#lib/servers/notes.ts";
  import FolderModals from "#lib/servers/FolderModals.svelte";
  import SecretPrompt from "#lib/connect/SecretPrompt.svelte";
  import LoginPicker, { type LoginAsk } from "#lib/servers/LoginPicker.svelte";
  import {
    asksLogin,
    choiceUser,
    defaultChoice,
    defaultLoginId,
    serverLogins,
    tabLoginName,
    tabUser,
    withoutSavedPassword,
  } from "#lib/servers/logins.ts";
  import AuthPromptDialog from "#lib/connect/AuthPromptDialog.svelte";
  import { authPrompts, clearAuthPrompt, setAuthPrompt } from "#lib/stores/authprompt.svelte.ts";
  import HelpPanel from "#lib/app/HelpPanel.svelte";
  import ThemeOverlay from "#lib/appearance/ThemeOverlay.svelte";
  import IdleOverlay from "#lib/screensaver/IdleOverlay.svelte";
  import WorkspaceFooter from "#lib/layout/WorkspaceFooter.svelte";
  import MonitoringOverlay from "#lib/monitoring/MonitoringOverlay.svelte";
  import TopBar from "#lib/topbar/TopBar.svelte";
  import {
    allTopbarIds,
    canUnpin,
    commandAction,
    isPinnableCommand,
    type SessionAction,
  } from "#lib/topbar/topbaractions.ts";
  import type { SessionActionState } from "#lib/utilities/sessionactions.ts";
  import { actionLabel } from "#lib/topbar/topbarui.ts";
  import {
    isPinned,
    pinAction,
    refreshCommands,
    resetTopbar,
    togglePinCommand,
    unpinAction,
  } from "#lib/stores/topbarpins.svelte.ts";
  import TitleBar from "#lib/windows/TitleBar.svelte";
  import { hostEnv } from "#lib/stores/hostenv.svelte.ts";
  import ServerTree from "#lib/servers/ServerTree.svelte";
  import Modal from "#lib/ui/Modal.svelte";
  import ConfirmDialog from "#lib/ui/ConfirmDialog.svelte";
  import UnsavedCloseDialog from "#lib/editor/UnsavedCloseDialog.svelte";
  import { activeTabStrip } from "#lib/tabs/tabstrip.ts";
  import { installUpdate, updateWindowReady, updateStartup } from "#lib/api/updater.ts";
  import { updateError } from "#lib/app/updates.ts";
  import QuitDialog from "#lib/windows/QuitDialog.svelte";
  import { mergeQuitRows, quitRows, type QuitRow } from "#lib/windows/quitsummary.ts";
  import ContextMenu from "#lib/ui/ContextMenu.svelte";
  import type { MenuAction, MenuItem, OpenMenu } from "#lib/ui/ctxmenu.ts";
  import PathSyncDialog from "#lib/pathsync/PathSyncDialog.svelte";
  import { createPathSyncFlow } from "#lib/page/pathsyncflow.svelte.ts";
  import { createReconnectFlow } from "#lib/page/reconnectflow.svelte.ts";
  import { cdCommand, type CdShell } from "#lib/pathsync/cdterminal.ts";
  import { renderArgv, renderSessionCommand } from "#lib/terminal/termcmd.ts";
  import { commandLine, type ProjectCommand } from "#lib/files/projectactions.ts";
  import { forgetLsp } from "#lib/stores/lsp.svelte.ts";
  import { attachIcon, attachRows, attachTitle, type AttachTarget } from "#lib/tabs/tabattach.ts";
  import { submitLine } from "#lib/terminal/terminput.ts";
  import {
    isNewTabChord,
    isAskChord,
    isPaletteChord,
    isSplitDownChord,
    isSplitRightChord,
    paneStepChord,
    uiScaleChord,
  } from "#lib/app/appshortcuts.ts";
  import { createUiScaleFlow } from "#lib/page/uiscaleflow.svelte.ts";
  import Icon from "#lib/ui/Icon.svelte";
  import Toast from "#lib/ui/Toast.svelte";
  import EmptyState from "#lib/ui/EmptyState.svelte";
  import CommandPalette from "#lib/app/CommandPalette.svelte";
  import RecordingsPanel from "#lib/recording/RecordingsPanel.svelte";
  import { createRecordingFlow, recordingTitle } from "#lib/page/recordingflow.svelte.ts";
  import { createCopyFlow } from "#lib/page/copyflow.svelte.ts";
  import type { CommandItem } from "#lib/app/command.ts";
  import { notifyError, notifySuccess, notifyInfo } from "#lib/stores/toasts.svelte.ts";
  import { configureJournal, openJournal, startJournal } from "#lib/stores/journal.svelte.ts";
  import { startDiag } from "#lib/stores/diag.svelte.ts";
  import { JOURNAL_ICON } from "#lib/notifications/journal.ts";
  import {
    applyJob,
    applyProgress,
    dropTransfersOf,
    removeTransfer,
    transfersState,
  } from "#lib/stores/transfers.svelte.ts";
  import { jobNotice, jobVisibleInWindow } from "#lib/files/transfer.ts";
  import {
    fileSelectionOf,
    setFileSelection,
  } from "#lib/stores/filecopy.svelte.ts";
  import { fileDrag } from "#lib/stores/filedrag.svelte.ts";
  import { parseFileDragMessage } from "#lib/files/filedrop.ts";
  import { getCurrentWebview } from "@tauri-apps/api/webview";
  import FileDragGhost from "#lib/files/FileDragGhost.svelte";
  import {
    foreignTargets,
    targetsFrom,
  } from "#lib/files/copyto.ts";
  import CopyToDialog from "#lib/files/CopyToDialog.svelte";
  import ReplaceDialog from "#lib/files/ReplaceDialog.svelte";
  import LinkOpenDialog from "#lib/terminal/LinkOpenDialog.svelte";
  import LinkHint from "#lib/terminal/LinkHint.svelte";
  import FileLinkDialog from "#lib/terminal/FileLinkDialog.svelte";
  import { createFileLinkFlow } from "#lib/page/filelinkflow.svelte.ts";
  import { createEditorFlow } from "#lib/page/editorflow.svelte.ts";
  import { createFileDragFlow } from "#lib/page/filedragflow.svelte.ts";
  import { createWindowFlow } from "#lib/page/windowflow.svelte.ts";
  import { applySyncProgress } from "#lib/stores/syncrun.svelte.ts";
  import { applyScanProgress, isBusy, peekSyncJob, removeSyncJob, runHeard } from "#lib/stores/syncjob.svelte.ts";
  import {
    recordingState,
    recordingPaused,
    isRecording,
    clearRecording,
  } from "#lib/stores/recordings.svelte.ts";
  import type { SftpProgress, SyncRunView, TransferJob } from "#lib/api/index.ts";
  import { SYNC_RUN_EVENT } from "#lib/api/index.ts";
  import { activeChromePanel, applyImportedSettings, settings, uiPx, watchMotion } from "#lib/settings/settings.svelte.ts";
  import { t } from "#lib/i18n/index.ts";
  import {
    setMenuLanguage,
    armCloseGuard,
    quitApp,
    readRecording,
  } from "#lib/api/index.ts";
  import { extractTranscript } from "#lib/recording/recording.ts";
  import { DEFAULT_TAIL_LINES, type RawContext } from "#lib/ai/aicontext.ts";
  import type { PromptVars } from "#lib/ai/aicore.ts";
  import { isProdServer } from "#lib/ai/aiexec.ts";
  import type { ProbeSession } from "#lib/utilities/probe.ts";
  import RecordingSaveDialog from "#lib/recording/RecordingSaveDialog.svelte";
  import { dockConnection, localizedStatus } from "#lib/stores/tabs.svelte.ts";
  import type { HostServer, HostTab } from "#lib/netcheck/netroute.ts";
  import BroadcastBar from "#lib/terminal/BroadcastBar.svelte";
  import BroadcastRoster from "#lib/terminal/BroadcastRoster.svelte";
  import GroupPasteDialog from "#lib/terminal/GroupPasteDialog.svelte";
  import type { Screen } from "#lib/terminal/groupkeys.ts";
  import { createBroadcastFlow } from "#lib/page/broadcastflow.svelte.ts";
  import { createGroupUploadFlow } from "#lib/page/groupuploadflow.svelte.ts";
  import { createGroupEditFlow } from "#lib/page/groupeditflow.svelte.ts";
  import GroupEditDialog from "#lib/editor/GroupEditDialog.svelte";
  import GroupUploadDialog from "#lib/files/GroupUploadDialog.svelte";
  import type { SftpGroup } from "#lib/files/groupupload.ts";
  import {
    broadcastState,
    isBroadcastMember,
    toggleBroadcastMember,
    setBroadcastMembers,
    clearBroadcastMembers,
    removeBroadcastMember,
  } from "#lib/stores/broadcast.svelte.ts";
  import {
    eligibleMembers,
    groupHasProd,
    gridColumns,
    gridPage,
    type GridPage,
    prodMembers,
  } from "#lib/terminal/broadcast.ts";

  let servers = $state<ServerProfile[]>([]);
  let selectedId = $state<string | null>(null);
  // Highlighted folder in the left tree. When set, "Add server" pre-fills this
  // folder as the new server's group. Mutually exclusive with a selected server.
  let selectedFolder = $state<string | null>(null);
  // Add/edit server form (owns its own field state); opened via its exported methods.
  let serverForm: ServerFormModal | undefined = $state();
  // Folder create/rename/delete modals (own their own state); opened via exports.
  let folderModals: FolderModals | undefined = $state();
  let showSettings = $state(false);
  // Deep-link target section when opening settings (null = default group).
  let settingsSection = $state<string | null>(null);
  /** Open the settings panel, optionally focused on a section's group. */
  function openSettings(section: string | null = null) {
    settingsSection = section;
    showSettings = true;
  }
  // Utilities panel (Phase 33) — tool overlay above the working screen.
  let showUtilities = $state(false);
  let utilitiesInitial = $state<string | null>(null);
  /** Open the Utilities panel, optionally focused on a specific tool. */
  function openUtilities(utility: string | null = null) {
    utilitiesInitial = utility;
    showUtilities = true;
  }
  let showHelp = $state(false);
  // Quit confirmation (window close / ⌘Q / File → Exit, via `menu://quit`). In a
  // window a tab was moved out to (ADR 0017) the same dialog asks about closing
  // that window, via `window://close`.
  let showQuit = $state(false);
  let quitForUpdate = $state(false);
  let updateVersion = $state("");
  let updateFreeze = $state(false);
  const dirtyEditors = () => Object.values(workspacesState.map).reduce((n, ws) => n + ws.editors.filter((ed) => isDirty(ed) || (ed.db && dbWork(ed.id) !== null)).length, 0);
  async function askToUpdate(version: string) {
    updateVersion = version;
    quitForUpdate = true;
    otherWindowRows = await otherWindowsSummary().catch(() => []);
    showQuit = true;
  }
  async function confirmUpdate() {
    showQuit = false;
    try { await installUpdate(updateVersion); }
    catch (e) { notifyError(t(updateError(e)), { source: "update" }); }
    finally { quitForUpdate = false; }
  }
  // What the other windows would lose — asked for when the main window's dialog
  // opens, so that quitting lists the whole app.
  let otherWindowRows = $state<unknown>([]);
  /** What closing this window would cut off right now — read when the dialog opens. */
  function quitRowsNow() {
    return quitRows({
      tabs: tabsState.list,
      transfers: Object.values(transfersState.map),
      syncBusy: tabsState.list.filter((tab) => isBusy(peekSyncJob(tab.sessionId))).length,
      recordings: Object.values(recordingState).filter(Boolean).length,
      dirtyEditors: dirtyEditors(),
    });
  }
  let helpTab = $state<"help" | "about" | "manual" | "changelog" | "updates">("help");
  // Custom window chrome replaces the OS title bar + menu on Windows/Linux; macOS
  // keeps its native decorations, so the TitleBar is never mounted there. Empty
  // `os` (pre-resolve) also renders nothing, so macOS never flashes a custom bar.
  const showWindowChrome = $derived(hostEnv.os !== "" && hostEnv.os !== "macos");
  let showPalette = $state(false);
  let showMonitoring = $state(false);
  // The section the monitoring page opens on — the status bar names one (v1.34).
  let monitoringSection = $state<SectionId>("overview");
  let showRecordings = $state(false);
  // The server whose notes window is open (snapshot at open time), or null.
  let notesServer = $state<ServerProfile | null>(null);

  // Last-known terminal dimensions per session (for the recording header).
  const termDims = $state<Record<string, { cols: number; rows: number }>>({});
  // Live terminal components per session, for reading the current prompt at REC
  // start and for collecting AI context (selection / buffer) on demand.
  const termRefs: Record<
    string,
    {
      currentPromptLine?: () => string;
      selectionText?: () => string;
      bufferText?: (maxLines?: number) => string;
      find?: () => void;
      requestAiCompletion?: () => void;
      focus?: () => void;
      pasteText?: (text: string, singleLineOnly?: boolean) => void;
      pasteInto?: (text: string) => void;
      typedCommands?: () => string[];
      setViewMode?: (structured: boolean) => void;
      clear?: () => void;
      snapshot?: (sent: number) => Promise<TermSnapshot | null>;
      keepsake?: () => Promise<TermSnapshot | null>;
    }
  > = {};
  // Raw (false) ↔ structured table (true) per session, reported by the terminal —
  // drives the session bar's switch. Cleared in closeTabFully.
  const termStructured = $state<Record<string, boolean>>({});
  // Whether the terminal has a selection — enables the session bar's "Ask AI".
  // Cleared in closeTabFully.
  const termSelection = $state<Record<string, number>>({}); // selected lines, 0 = none
  /** How often to ask the OS for a local shell's cwd while following (Phase 39.3).
   *  One second is well under human reaction time for a `cd`, and the underlying
   *  read is a single cheap syscall on Linux/macOS. */
  const LOCAL_CWD_POLL_MS = 1000;
  /** How long a command typed into a freshly connected shell waits, so the login
   *  prompt is up first (a pending command, the path-sync snippet on connect). */
  const LOGIN_PROMPT_DELAY_MS = 500;

  // Current SSH connection phase per session, driving the connecting overlay.
  const connPhase = $state<Record<string, ConnPhase>>({});
  // Latest terminal cwd (OSC 7) per session. Whether the dock follows it is the
  // path-sync flow's, per tab too (page/pathsyncflow).
  const terminalCwd = $state<Record<string, string>>({});
  // Command (argv) to type into a freshly-opened terminal tab once it connects
  // (Docker/k8s "open shell": `docker exec -it …` on a sibling tab of the same
  // host). Kept as argv and rendered on flush, for the shell the tab really runs.
  const pendingCommand: Record<string, string[]> = {};
  // ── Idle screensaver (Phase 0.28) ──
  // Bumped on any terminal output so the screensaver never covers a printing
  // terminal ("no output" rule). `idleWasConnected` tracks which sessions actually
  // reached Connected, so an unexpected drop (tab survives) shows NO SIGNAL —
  // never a manual close (tab is gone) or a failed connect. See connlost.ts.
  let idleOutputTick = $state(0);
  const idleWasConnected = new Set<string>();
  let noSignalSession = $state<string | null>(null);
  // The central terminal-panes area — the screensaver covers only this, not the
  // sidebar / tab bar / right dock / status bar. Null when no tabs; the overlay
  // then falls back to `mainArea` (the central column) for the ambient card, so
  // it still never spills onto the sidebar / status bar.
  let terminalArea = $state<HTMLElement>();
  // The central column (`<main>`), used as the screensaver's fallback target when
  // no tab is open (so the ambient card stays within the central area).
  let mainArea = $state<HTMLElement>();
  // Height of the terminal tab bar. The left dock's tab strip stands right next to
  // it and takes the same height, so their bottom borders form one line — the bar
  // is taller once a tab (with its close button) is in it.
  let tabBarHeight = $state(0);
  // What the single strip measures. Kept apart from `tabBarHeight` so that the
  // height survives the strip going away: split, the panes' own strips take it.
  let flatBarHeight = $state(0);
  $effect(() => {
    if (flatBarHeight > 0) tabBarHeight = flatBarHeight;
  });
  // Which `cd` dialect each local tab's shell speaks, reported by Terminal at spawn
  // (Phase 39.4). Keyed per session because a tab keeps the shell it opened with
  // even if the preference changes afterwards.
  const localShellKind = $state<Record<string, CdShell>>({});

  // Password / passphrase prompt (owns its own state); opened via its export.
  let secretPrompt: SecretPrompt | undefined = $state();

  // Folders
  let folders = $state<string[]>([]);

  // The terminal tab being dragged (stores/tabdrag.svelte.ts) — for its floating label.
  const draggingTab = $derived(findTab(tabDrag.tab));

  const selected = $derived(servers.find((s) => s.id === selectedId) ?? null);
  // Drop a stale folder highlight after the folder is renamed/deleted.
  $effect(() => {
    if (selectedFolder !== null && !folders.includes(selectedFolder)) selectedFolder = null;
  });
  // The tab in focus: the one shown by the focused pane (v1.2). Everything that
  // follows a single session — docks, status bar, top bar, assistant — reads this.
  const activeTab = $derived(findTab(tabsState.activeId));

  // ── The centre: panes side by side (v1.2) ──────────────────────────────────
  // The tree of panes lives in the tabs store; here it becomes rectangles. The
  // terminals stay in ONE flat keyed list (`tabsState.list`) and are positioned
  // by the rectangle of the pane that holds them, so moving a tab to another pane
  // never remounts its `Terminal` (which would disconnect the session).
  const center = $derived(tabsState.center);
  const paneList = $derived(panes(center));
  const isSplit = $derived(paneList.length > 1);
  /** The tab each pane shows — the terminals on screen outside broadcast mode. */
  const shownIds = $derived(new Set(shownTabs(center)));
  const tabPane = $derived.by(() => {
    const map: Record<string, string> = {};
    for (const pane of paneList) for (const id of pane.tabs) map[id] = pane.id;
    return map;
  });
  const tabById = $derived(new Map(tabsState.list.map((tab) => [tab.sessionId, tab])));
  // A tab held over this window from another one (ADR 0018), as a strip draws
  // it: a place kept for it among this window's tabs. It is in no list of tabs —
  // only in what `tabsOf` hands a strip that previews it.
  const incomingTab = $derived(incomingAsTab());
  const tabsOf = (ids: readonly string[]): Tab[] =>
    ids.flatMap((id) => (id === INCOMING_TAB ? (incomingTab ?? []) : (tabById.get(id) ?? [])));
  // Every session in strip order, pane by pane — "tab order" for whatever lists
  // sessions in a row (the broadcast grid).
  const orderedTabList = $derived(tabsOf(orderedTabs(center)));

  // serverId → statuses of its open SSH tabs, for the connection dots in the tree.
  const serverConnections = $derived.by(() => {
    const map: Record<string, string[]> = {};
    for (const tab of tabsState.list) {
      if (tab.kind !== "ssh") continue;
      (map[tab.serverId] ??= []).push(tab.status);
    }
    return map;
  });
  // Servers whose session is open now — the Scenarios panel says which of the
  // servers picked for a recipe will be connected for the run (ADR 0071).
  const connectedServers = $derived(
    new Set(tabsState.list.filter((x) => x.kind === "ssh" && dockConnection(x.status) === "connected").map((x) => x.serverId)),
  );
  const dockConn = $derived(activeTab ? dockConnection(activeTab.status) : "offline");
  // The session the docks' session panels work on — the tab in focus. Null with
  // no tab open: the docks then offer only the server tree.
  const dockSessionId = $derived(activeTab ? activeTab.sessionId : null);
  // A container tab has no place of its own: the Databases panel, which shows
  // the place of the tab it stands on, is not offered for it (ADR 0097).
  const dockUnavailable = $derived(activeTab?.attach ? (["db"] as const) : []);
  // The Databases panel can be worked with: a tab in focus that is not a
  // container, and the panel not hidden in settings. The same flag gates both
  // ⌘K commands and the Docker panel's "Add database".
  const dbShown = $derived(!!activeTab && !activeTab.attach && !isPanelHidden("db"));
  const displayedLayout = $derived(displayedDocks());
  const panelShown = (panel: PanelId): boolean =>
    isPanelShown(displayedLayout, panel, dockSessionId !== null, settings.hiddenPanels);
  /** Palette toggle: bring a panel on screen, or collapse the dock showing it. */
  function togglePanel(panel: PanelId) {
    if (panelShown(panel)) setDockCollapsed(dockOf(layout.docks, panel), true);
    else revealPanel(panel);
  }
  // Top-bar breadcrumb of the active connection. Alias comes from the tab (SSH
  // alias or "Local shell"); the `user@host:port` line needs the SSH profile.
  const activeServer = $derived(
    activeTab?.kind === "ssh" ? (servers.find((s) => s.id === activeTab.serverId) ?? null) : null,
  );
  // Active-tab context for the Utilities network tools (Phase 34): SSH tabs run
  // the probe on the server, local tabs on this computer (ADR 0014) or typed
  // into the tab's terminal — in the dialect of the shell it spawned.
  const utilSession = $derived.by<ProbeSession | null>(() => {
    const tab = activeTab;
    if (!tab || (tab.kind !== "ssh" && tab.kind !== "local")) return null;
    const srv = tab.kind === "ssh" ? servers.find((s) => s.id === tab.serverId) : null;
    return {
      id: tab.sessionId,
      kind: tab.kind,
      live: isLive(tab.status),
      host: tab.kind === "ssh" ? (srv?.host ?? tab.alias) : "local",
      isProd: tab.kind === "ssh" ? isProdServer(srv) : false,
      shell: tab.kind === "local" ? (localShellKind[tab.sessionId] ?? "posix") : "posix",
    };
  });
  // The access check picks its servers from the catalog and the open tabs
  // (v1.21, netroute.ts): where a rule's source lives, and whether a session to
  // it is open.
  const netServers = $derived<HostServer[]>(
    servers.map((s) => ({ id: s.id, alias: s.alias, host: s.host, isProd: isProdServer(s) })),
  );
  const netTabs = $derived<HostTab[]>(
    tabsState.list.map((tab) => ({
      sessionId: tab.sessionId,
      kind: tab.kind,
      serverId: tab.serverId,
      live: isLive(tab.status),
      connecting: !tab.waiting && dockConnection(tab.status) === "connecting",
    })),
  );

  // ── Scenarios (ADR 0071) ────────────────────────────────────────────────────
  /** How long a run waits for a server's session to connect. */
  const SESSION_WAIT_MS = 60_000;

  /**
   * The session a recipe runs on: the server's open one, or a tab opened the
   * usual way (its password asked, its host key checked) — the focus stays
   * where it was. A tab that does not connect in time is the run's failure on
   * that server, said in the run.
   */
  async function sessionForServer(serverId: string): Promise<string> {
    const server = servers.find((s) => s.id === serverId);
    if (!server) throw new Error(t("scenarios.ensure.gone"));
    const of = (st: "connected" | "connecting") =>
      tabsState.list.find((x) => x.kind === "ssh" && !x.attach && x.serverId === serverId && dockConnection(x.status) === st);
    const open = of("connected");
    if (open) return open.sessionId;
    let sid = of("connecting")?.sessionId ?? null;
    if (!sid) {
      const before = tabsState.activeId;
      sid = await new Promise<string | null>((resolve) => {
        const timer = setTimeout(() => resolve(null), SESSION_WAIT_MS);
        // A run opens its session with the default login: nobody is there to be asked.
        void connectServer(
          server,
          (id) => {
            clearTimeout(timer);
            resolve(id);
          },
          defaultChoice(server),
        );
      });
      if (!sid) throw new Error(t("scenarios.ensure.timeout", { secs: SESSION_WAIT_MS / 1000 }));
      if (before && findTab(before)) activateTab(before);
    }
    return waitConnected(sid);
  }

  /**
   * A server's session that is already open — the same search as
   * `sessionForServer`, but nothing is opened: a project's playbooks are read
   * only through a session that is there (ADR 0091). No session — null.
   */
  function openSessionOf(serverId: string): string | null {
    return (
      tabsState.list.find((x) => x.kind === "ssh" && !x.attach && x.serverId === serverId && dockConnection(x.status) === "connected")?.sessionId ?? null
    );
  }

  // ── Quick scenarios (ADR 0093) ──────────────────────────────────────────────
  // What a row of the server tree offers in its menu: the recipes set up for
  // it. Choosing one opens the Scenarios panel with the recipe and the row's
  // servers — nothing runs. The dialog that sets the row's list is this page's.

  /** The row whose quick scenarios are being set up. */
  let quickSetup = $state<{ key: string; serverIds: string[] } | null>(null);
  /** The recipes of the library the dialog offers, by name. */
  const libRecipes = $derived(library().own.concat(library().sources).filter((r): r is LibraryRecipe => r.kind === "recipe" && r.meta !== null));
  const quickOfRow = (key: string) => settings.quickRecipes[key] ?? [];
  const quickNameOf = (recipeId: string): string | null => libRecipes.find((r) => r.id === recipeId)?.meta?.name ?? null;
  const quickRowName = (key: string): string => {
    if (key.startsWith("server:")) {
      const id = key.slice(7);
      return servers.find((x) => x.id === id)?.alias ?? id;
    }
    return key.startsWith("folder:") ? nameOf(key.slice(7)) : key;
  };

  /**
   * The schedules' tick (ADR 0094): one timer a minute, the main window alone — a missed minute
   * is not caught up. The tick reads untracked: it writes what it reads (the minutes already
   * fired, the schedules), and tracked it restarted this effect until Svelte gave up.
   */
  $effect(() => {
    if (!isMainWindow) return;
    void library();
    void servers;
    const tick = () => untrack(() => void tickSchedules(new Date(), servers, sessionForServer));
    tick();
    const timer = setInterval(tick, 60_000);
    return () => clearInterval(timer);
  });

  /**
   * A playbook of a project of the Scenarios list (ADR 0091): the project's
   * place connected, its view with this playbook's run dialog open — the run
   * goes the project's way, typed and watched by `ProjectView`.
   */
  async function runProjectPlaybook(b: ProjectBookmark, file: string) {
    const sid = await readyTabForPlace(b.serverId);
    const tab = sid ? findTab(sid) : null;
    if (!sid || !tab) return;
    const zone = panes(getWorkspace(sid).layout).find((z) => z.tabs.includes(TERMINAL_VIEW));
    const beside = !!zone && canSplitZone(sid, zone.id, "right");
    addProjectView(sid, tab.kind === "local" ? "local" : "sftp", "ansible", b.root, file, { action: "run", playbook: file }, beside, true);
  }

  /**
   * A tab's session once it is connected — an SSH login or a local shell
   * registered: a project's overview reads through it at once. Not in time, or
   * gone — said.
   */
  async function waitConnected(sid: string): Promise<string> {
    const deadline = Date.now() + SESSION_WAIT_MS;
    while (Date.now() < deadline) {
      const tab = findTab(sid);
      if (!tab) throw new Error(t("scenarios.ensure.notConnected"));
      const st = dockConnection(tab.status);
      if (st === "connected") return sid;
      if (st === "offline" && !tab.waiting) throw new Error(t("scenarios.ensure.notConnected"));
      await new Promise((r) => setTimeout(r, 400));
    }
    throw new Error(t("scenarios.ensure.timeout", { secs: SESSION_WAIT_MS / 1000 }));
  }

  /** A tab for a place: the server's (connected first) or a local one; opened when there is none. */
  async function tabForPlace(serverId: string | null): Promise<string | null> {
    if (serverId === null) {
      const local = tabsState.list.find((x) => x.kind === "local" && !x.attach);
      if (local) {
        activateTab(local.sessionId);
        return local.sessionId;
      }
      return openLocalTab();
    }
    const known = tabsState.list.find((x) => x.kind === "ssh" && !x.attach && x.serverId === serverId);
    if (known) {
      activateTab(known.sessionId);
      return known.sessionId;
    }
    const server = servers.find((s) => s.id === serverId);
    if (!server) return null;
    return new Promise((resolve) => void connectServer(server, (id) => resolve(id), defaultChoice(server)));
  }

  /** Show a project's overview in a tab: its file panel in the folder, the overview beside the terminal. */
  function openProjectIn(sid: string, kind: ProjectKind, root: string, ask?: ProjectAsk) {
    const tab = findTab(sid);
    if (!tab) return;
    setDockCwd(sid, root);
    // Beside the terminal where its zone holds two: a run is typed there and watched here.
    const zone = panes(getWorkspace(sid).layout).find((z) => z.tabs.includes(TERMINAL_VIEW));
    const beside = !!zone && canSplitZone(sid, zone.id, "right");
    addProjectView(sid, tab.kind === "local" ? "local" : "sftp", kind, root, folderName(root), ask, beside);
  }

  /**
   * A database's console (with `sql` to start with) or its activity (ADR 0080):
   * a document of the panel's own tab (ADR 0097), beside its terminal,
   * connecting on its own.
   */
  async function openDb(sessionId: string, db: DbProfile, view: "console" | "activity", sql = "") {
    const tab = findTab(sessionId);
    if (!tab) return;
    const place = tab.kind === "ssh" ? tab.serverId : null;
    const title = profileTitle(db);
    const id = addDbView(sessionId, tab.kind === "local" ? "local" : "sftp", { place, dbId: db.id, kind: db.kind, view }, view === "console" ? title : `${title} · ${t(db.kind === "redis" ? "db.panel.overview" : "db.panel.activity")}`, sql);
    attachDb(id, { sessionId, place, dbId: db.id, kind: db.kind, view });
    await connectDb(id);
  }

  /**
   * A table of a database as a document of the panel's own tab (ADR 0081,
   * 0097), on a view; a table already open is shown — with the filter, when a
   * key was followed.
   */
  async function openDbTable(sessionId: string, db: DbProfile, ref: TableRef, tab: "data" | "structure", where = "") {
    const t0 = findTab(sessionId);
    if (!t0) return;
    const place = t0.kind === "ssh" ? t0.serverId : null;
    const id = addDbView(sessionId, t0.kind === "local" ? "local" : "sftp", { place, dbId: db.id, kind: db.kind, view: "table", table: ref }, `${ref.name} · ${profileTitle(db)}`);
    if (dbDoc(id)) {
      if (tab !== "data") showTableTab(id, tab);
      else if (where) void readTable(id, { where, orderBy: "" });
      return;
    }
    const tableKind = catalogOf(place, db.id)?.catalog?.tables.find((x) => x.schema === ref.schema && x.name === ref.name)?.kind ?? "table";
    attachDb(id, { sessionId, place, dbId: db.id, kind: db.kind, view: "table", table: { ref, tableKind, tab, where } });
    if (tab === "structure") showTableTab(id, "structure");
    await connectDb(id);
  }

  /**
   * A Redis key as a document of the panel's own tab (ADR 0099), read on the
   * tab's browse connection; a key already open is shown, not opened twice.
   */
  async function openDbKey(sessionId: string, db: DbProfile, key: string, logical: number) {
    const tab = findTab(sessionId);
    if (!tab) return;
    const place = tab.kind === "ssh" ? tab.serverId : null;
    const id = addDbView(sessionId, tab.kind === "local" ? "local" : "sftp", { place, dbId: db.id, kind: db.kind, view: "key", key: { db: logical, name: key } }, `${key} · ${profileTitle(db)}`);
    if (dbDoc(id)) return;
    attachDb(id, { sessionId, place, dbId: db.id, kind: db.kind, view: "key", key: { name: key, db: logical } });
    await connectDb(id);
  }

  /**
   * A statement into a database's console (ADR 0081): the console of the tab
   * already open gets it at its end; else one opens with it. It is not run:
   * ⌘/Ctrl+Enter runs it.
   */
  async function dbSqlToConsole(sessionId: string, db: DbProfile, sql: string) {
    const tab = findTab(sessionId);
    if (!tab) return;
    const place = tab.kind === "ssh" ? tab.serverId : null;
    const known = getWorkspace(sessionId).editors.find((e) => e.db?.view === "console" && e.db.dbId === db.id && e.db.place === place);
    if (!known) return openDb(sessionId, db, "console", sql);
    const text = known.content.trimEnd();
    setConsoleText(sessionId, known.id, text ? `${text}\n\n${sql}` : sql);
    showSessionView(sessionId, known.id);
  }

  /** The user's own client for a database, typed into the tab's terminal. */
  async function dbClientInTerminal(sessionId: string, db: DbProfile) {
    const tab = findTab(sessionId);
    if (!tab) return;
    if (!terminalShown(getWorkspace(sessionId).layout)) showSessionView(sessionId, TERMINAL_VIEW);
    typeInTerminal(sessionId, consoleArgv(db));
  }

  /** A tab for a place, once it is connected; null — none, or it did not connect (said). */
  async function readyTabForPlace(serverId: string | null): Promise<string | null> {
    const sid = await tabForPlace(serverId);
    if (!sid) return null;
    try {
      return await waitConnected(sid);
    } catch (e) {
      notifyError(String(e instanceof Error ? e.message : e), { source: "scenarios", sessionId: sid });
      return null;
    }
  }

  /** A project of the Scenarios panel: its place's tab, connected, then the overview. */
  async function openBookmark(b: ProjectBookmark) {
    const sid = await readyTabForPlace(b.serverId);
    if (sid) openProjectIn(sid, b.kind, b.root);
  }

  /**
   * A playbook of the library (ADR 0072) where it runs: the tab of this computer
   * or of the server, connected, and the playbook's view beside its terminal
   * with the run dialog open. On a server the playbook is carried into the
   * run's folder; here it runs in its own folder.
   */
  async function openLibraryPlaybook(path: string, node: string | null, action: "check" | "run") {
    const sid = await readyTabForPlace(node);
    const tab = sid ? findTab(sid) : null;
    if (!sid || !tab) return;
    const zone = panes(getWorkspace(sid).layout).find((z) => z.tabs.includes(TERMINAL_VIEW));
    const beside = !!zone && canSplitZone(sid, zone.id, "right");
    const file = baseName(path);
    addProjectView(sid, tab.kind === "local" ? "local" : "sftp", "ansible", path, file, { action, playbook: file }, beside, true);
  }

  /** A recipe file of this computer in the editor of a local tab. */
  async function editRecipe(path: string) {
    const sid = await tabForPlace(null);
    if (sid) void editors.openLocal(sid, path);
  }

  /**
   * A script the assistant made (from a recording, 17.6) into the recipe
   * library: a header added when it has none, saved under a free name in «Mine».
   */
  async function scriptToLibrary(name: string, text: string) {
    const stem = name.replace(/\.sh$/, "");
    const file = freeFileName(recipeFileName(stem), library().own.map((r) => r.file));
    try {
      await saveRecipe(file, asRecipe(text, stem, t("scenarios.new.description")));
      notifySuccess(t("scenarios.editor.savedToLibrary", { file }), { source: "scenarios" });
    } catch (e) {
      notifyError(t("scenarios.recipe.copyFailed", { error: String(e) }), { source: "scenarios" });
    }
  }

  /** A failed recipe run or playbook task to the assistant, about its session. */
  function askAiAboutScenario(sid: string, context: string) {
    askAbout(sid, { source: "scenario", context });
    revealPanel("ai");
  }

  /** "New Ansible project" (ADR 0071, 0095): in the library's folder, or the one the file panel of the tab in focus shows. */
  let newProject = $state<{ sid: string; local: boolean; parent: string; where: string } | null>(null);
  function askNewProject() {
    const tab = activeTab;
    const parent = tab ? (dockCwd(tab.sessionId) ?? terminalCwd[tab.sessionId] ?? null) : null;
    if (tab && parent && (tab.kind === "ssh" || tab.kind === "local")) {
      const srv = tab.kind === "ssh" ? servers.find((s) => s.id === tab.serverId) : null;
      newProject = {
        sid: tab.sessionId,
        local: tab.kind === "local",
        parent,
        where: `${srv?.alias ?? t("scenarios.project.thisComputer")}:${parent}`,
      };
    } else {
      // No tab to make it in: the library takes it (ADR 0095).
      newProject = { sid: "", local: true, parent: "", where: "" };
    }
  }

  /** "Connect" in the access check: the server's tab, opened the usual way. */
  function connectServerById(serverId: string) {
    const server = servers.find((s) => s.id === serverId);
    if (server) void connectServer(server);
  }

  // Notes belong to the active SSH tab's server when one is focused; on a local
  // tab (or with no tab) they fall back to the tree-selected server.
  const notesServerTarget = $derived(notesTarget(activeServer, selected));

  // ── Broadcast: synchronous multi-server input (Phase 22) ───────────────────
  // Broadcast mode is bound to the active tab: we're "in broadcast" whenever the
  // active tab belongs to the group, so switching tabs enters/leaves the mode.
  const bcOn = $derived(
    !!tabsState.activeId && isBroadcastMember(tabsState.activeId),
  );
  // Measured width of the centre area (its panes are laid out in it).
  let bcAreaWidth = $state(0);
  // Open tabs in the group, in tab order (may include connecting/errored ones).
  const bcMemberTabs = $derived(
    orderedTabList.filter((tab) => isBroadcastMember(tab.sessionId)),
  );
  // Live members that would actually receive a sent command.
  const bcTargets = $derived(eligibleMembers(broadcastState.members, orderedTabList));
  const bcHasProd = $derived(groupHasProd(bcTargets, tabsState.list, servers));
  // Every open SSH tab whose server is production — its tab gets a red top strip
  // + `prod` chip and its terminal a red frame (grid tiles: a red border), so
  // "am I typing into prod" is answered wherever the eye is.
  const prodTabIds = $derived(
    new Set(prodMembers(tabsState.list.map((tab) => tab.sessionId), tabsState.list, servers)),
  );
  // Roster rows: the full group, the member in focus marked `active`. It is
  // shown while some member is not on screen — those receive what is sent too.
  const bcRosterRows = $derived(
    bcMemberTabs.map((tab) => {
      const srv = servers.find((s) => s.id === tab.serverId);
      return {
        sessionId: tab.sessionId,
        alias: tabTitle(tab),
        host: tabAddress(tab),
        status: localizedStatus(tab.status),
        dot: dotClass(tab.status),
        isProd: !!srv && isProdServer(srv),
        active: tab.sessionId === tabsState.activeId,
      };
    }),
  );

  // Height of the centre area (its width is `bcAreaWidth`, measured for the grid too).
  let areaHeight = $state(0);
  const areaBounds = $derived({ width: bcAreaWidth, height: areaHeight });
  const placement = $derived(layoutRects(center.root, areaBounds));
  // Each pane carries its own tab strip only while there is more than one pane.
  // Unsplit there is a single strip above the area, exactly as before splits
  // existed.
  const paneStrips = $derived(isSplit);
  const stripInset = $derived(paneStrips ? tabBarHeight : 0);
  // Every visible pane keeps its shown tab inside the horizontally scrollable
  // part of the strip. Programmatic activation (palette, restore, split focus)
  // has no focused DOM node for the browser to reveal by itself.
  $effect(() => {
    const visible = paneList.map((pane) => pane.active).filter((id): id is string => !!id);
    queueMicrotask(() => {
      const nodes = [...document.querySelectorAll<HTMLElement>("[data-tab]")];
      for (const id of visible) {
        nodes.find((node) => node.dataset.tab === id)?.scrollIntoView?.({
          block: "nearest",
          inline: "nearest",
        });
      }
    });
  });
  // The sessions whose terminals are on screen: the tab each pane shows, when
  // that connection shows its terminal (one showing only a file has no terminal
  // on screen — v1.11). A recording runs only while its terminal is on screen,
  // and a server's login question waits until it is.
  const onScreenIds = $derived(
    new Set(onScreenSessions([...shownIds], (id) => terminalShown(getWorkspace(id).layout))),
  );
  // Members of the synchronous-input group that no pane shows: they get what
  // is sent all the same, so the roster names them (v1.9).
  const bcOffScreen = $derived(bcMemberTabs.filter((tab) => !onScreenIds.has(tab.sessionId)));
  // The sessions the panes show: their dock panels stay mounted.
  const dockSessions = $derived([...shownIds]);
  // Whose panel the docks show — said only while there are panes to tell apart.
  const dockCaption = $derived(paneStrips && activeTab ? tabTitle(activeTab) : null);
  const authSession = $derived(
    pendingAuthSession([...onScreenIds], tabsState.activeId, (id) => !!authPrompts[id]),
  );

  /** Give a pane the focus and put the keyboard in the terminal it shows. */
  /** Height of the strip of views a zone of a connection carries, px. */
  const VIEW_STRIP = $derived(uiPx(28));

  // ── A connection's own zones (v1.11, ADR 0024) ────────────────────────────
  // A connection's area — its pane, less the pane's strip — is divided between
  // its terminal and the files open through it (`sessionviews.ts`, the layout is
  // the workspace store's). The same tree and the same rectangles as the
  // centre's panes, one level down.
  /** The room a connection has for its zones, px. */
  const sessionBounds = (sessionId: string): { width: number; height: number } => {
    const rect = placement.panes[tabPane[sessionId]];
    return { width: rect?.w ?? 0, height: Math.max(0, (rect?.h ?? 0) - stripInset) };
  };
  /** Whether a zone of a connection has room to be split at `edge`. */
  const canSplitZone = (sessionId: string, zone: string, edge: Edge): boolean =>
    canSplit(
      layoutRects(getWorkspace(sessionId).layout.root, sessionBounds(sessionId)).panes[zone],
      edge,
    );

  /** Show a view of a connection; the terminal also takes the keyboard. */
  function showView(sessionId: string, view: string) {
    showSessionView(sessionId, view);
    if (view === TERMINAL_VIEW) termRefs[sessionId]?.focus?.();
  }

  // ── View drag: reorder, move to another zone, split (stores/viewdrag.svelte.ts) ──
  function viewPointerDown(event: PointerEvent, sessionId: string, view: string) {
    if ((event.target as HTMLElement).closest("[data-close]")) return;
    beginViewDrag(event, sessionId, view);
  }

  /** A click on a view shows it — unless the click is the end of a drag. */
  function viewClick(sessionId: string, view: string) {
    if (!consumeViewDragClick()) showView(sessionId, view);
  }

  function focusPaneAndTerminal(pane: Pane) {
    focusPane(pane.id);
    if (pane.active) termRefs[pane.active]?.focus?.();
  }

  /** Whether the focused pane can be split at `edge`: it holds a tab and has the room. */
  const canSplitFocused = (edge: Edge): boolean =>
    activeTab !== null && canSplit(placement.panes[center.focus], edge);

  /**
   * A new terminal in a new pane at `edge` of the focused one: the tab ⌘T would
   * open, split off the moment it exists — so there is never an empty pane on
   * screen, and a cancelled password prompt changes nothing.
   */
  function splitWithNewTerminal(edge: Edge) {
    if (!canSplitFocused(edge)) {
      if (activeTab) notifyInfo(t("split.noRoom"), { source: "terminal" });
      return;
    }
    const anchor = center.focus;
    openNewTab(newTabAction(activeTab), (sid) => splitTabOff(sid, anchor, edge));
  }

  // ── A grid of panes with one command (v1.9, ADR 0022) ──────────────────────
  // The synchronous-input group has no view of its own: its members stand in the
  // panes of the centre. "Show them all" is the layout's command — each asked-for
  // tab gets a pane, as many as keep the pane minimum; the rest stay tabs of the
  // first pane and are said so.

  // When not every member fits, the grid is turned page by page (v1.35) — what
  // scrolling it would be: the panes keep their minimum, the members take turns.
  let bcGrid = $state<(GridPage & { total: number }) | null>(null);
  $effect(() => {
    if (!tabsState.tiled) bcGrid = null;
  });

  /** Lay the sessions `ids` out as a grid of panes (two or more of them), its `page` when not all fit. */
  function tileSessions(ids: string[], page = 0) {
    if (ids.length < 2) return;
    const fit = gridFit(areaBounds, gridColumns(areaBounds.width || 1200, ids.length));
    // Not all fit: a page of them — on the first, the session in focus is not the one left out.
    const grid = gridPage(ids, fit.panes, page, tabsState.activeId);
    const shown = grid.shown;
    if (grid.pages > 1 && bcGrid === null) {
      notifyInfo(t("split.gridPartial", { shown: fit.panes, total: ids.length }), { source: "terminal" });
    }
    bcGrid = grid.pages > 1 ? { ...grid, total: ids.length } : null;
    // In tab order, whoever was picked.
    tilePanes(ids.filter((id) => shown.includes(id)), fit.cols);
  }

  // The grid comes by itself (v1.35): when the group first holds two members or
  // more. Left by the user, it does not come back until the group forms again;
  // laid out by itself, it goes when the group falls under two.
  let bcCount = 0;
  let bcAutoGrid = false;
  $effect(() => {
    const n = bcMemberTabs.length;
    untrack(() => {
      if (n >= 2 && bcCount < 2 && !tabsState.tiled) {
        tileSessions(bcMemberTabs.map((tab) => tab.sessionId));
        bcAutoGrid = tabsState.tiled;
      } else if (n < 2 && bcCount >= 2 && bcAutoGrid && tabsState.tiled) {
        untilePanes();
      }
      if (n < 2) bcAutoGrid = false;
      bcCount = n;
    });
  });

  /** Where a tab is connected, as the roster and the grid say it: `user@host:port`. */
  function tabAddress(tab: Tab | undefined): string {
    const srv = tab ? servers.find((s) => s.id === tab.serverId) : undefined;
    return srv && tab ? `${tabLoginName(srv, tab.login)}@${srv.host}:${srv.port}` : t("tab.localShell");
  }

  /** Add/remove the active tab to/from the group (entering/leaving broadcast). */
  function toggleActiveBroadcast() {
    const id = tabsState.activeId;
    if (id) toggleBroadcastMember(id);
    void recFlow.syncBatchRecording();
  }

  /** Add every live SSH/local session to the group (keeps existing members). */
  function addAllConnected() {
    setBroadcastMembers([
      ...broadcastState.members,
      ...tabsState.list
        .filter((tab) => (tab.kind === "ssh" || tab.kind === "local") && isLive(tab.status))
        .map((tab) => tab.sessionId),
    ]);
    void recFlow.syncBatchRecording();
  }

  // ── Recording (the flow lives in page/recordingflow.svelte.ts) ─────────────
  const recFlow = createRecordingFlow({
    servers: () => servers,
    findTab,
    activeTab: () => activeTab,
    broadcasting: () => bcOn,
    members: () => broadcastState.members,
    orderedTabs: () => orderedTabList,
    onScreen: () => onScreenIds,
    termSize: (id) => termDims[id],
    promptLine: (id) => termRefs[id]?.currentPromptLine?.() ?? "",
  });

  // The screen each terminal last reported (a full-screen program or the shell):
  // keys mode of synchronous input passes keys only where it matches (ADR 0064).
  const termScreen = $state<Record<string, Screen>>({});
  let broadcastBar = $state<ReturnType<typeof BroadcastBar>>();

  // Synchronous input — the line, its history, keys mode, paste into all (page/broadcastflow).
  const bcFlow = createBroadcastFlow({
    targets: () => eligibleMembers(broadcastState.members, orderedTabList),
    prodOf: (ids) => prodMembers(ids, tabsState.list, servers),
    label: (id) => labelsOf([id])[0],
    screenOf: (id) => termScreen[id] ?? null,
    term: (id) => termRefs[id],
    readHistory: (id) => readShellHistory(id),
    ensureGroupRecording: () => recFlow.ensureGroupRecording(),
    activity: (id) => recFlow.activity(id),
    focusTerminal: () => {
      const id = tabsState.activeId;
      if (id) termRefs[id]?.focus?.();
    },
  });
  // Who the keys of the terminal in focus reach right now — the line says so in keys mode.
  const bcKeys = $derived(
    bcOn && bcFlow.mode === "keys" ? bcFlow.keysStatus(tabsState.activeId) : { to: [], skipped: [], held: [] },
  );
  // The group emptied: its mode and its open questions go with it.
  $effect(() => {
    if (broadcastState.members.length === 0) untrack(() => bcFlow.reset());
  });
  const topTitle = $derived(activeTab?.alias ?? t("status.notConnected"));
  const topSubtitle = $derived(
    activeServer ? `${tabLoginName(activeServer, activeTab?.login)}@${activeServer.host}:${activeServer.port}` : "",
  );
  // Monitoring (status bar + overlay) works on SSH *and* local tabs (Phase 38): a
  // live local PTY reports metrics natively via sysinfo. Gates the monitoring
  // button, the status bar and the idle card (`monitoredSessionId`).
  const monitorConnected = $derived(isMonitorable(activeTab));
  /** Open the detailed monitoring overlay (needs a connected SSH or local session). */
  function openMonitoring(section: SectionId = "overview") {
    if (monitorConnected) {
      monitoringSection = section;
      showMonitoring = true;
    } else {
      notifyError(t("page.monitoringNeedsSession"), { source: "monitoring" });
    }
  }

  // The session actions of the top bar (v1.16): what decides whether each can
  // run now, and the one way to run it — read by the bar and by the Utilities
  // window, where a button taken off the bar is still found.
  const sessionActions = $derived<SessionActionState>({
    connected: monitorConnected,
    canRecord: bcOn ? bcTargets.length > 0 : !!(activeTab && isLive(activeTab.status)),
    recording: bcOn ? !!recFlow.batch : !!(activeTab && isRecording(activeTab.sessionId)),
    canBroadcast: !!tabsState.activeId,
    broadcastActive: bcOn,
    notesFor: notesServerTarget?.alias ?? null,
  });
  // A record, not a chain of `if`s: an action added to the bar without a way to
  // run it does not compile.
  const SESSION_RUN: Record<SessionAction, () => void> = {
    monitoring: () => openMonitoring(),
    record: () => void recFlow.toggle(bcTargets.length),
    recordings: () => (showRecordings = true),
    broadcast: () => toggleActiveBroadcast(),
    notes: () => (notesServer = notesServerTarget),
  };
  const runSessionAction = (id: SessionAction): void => SESSION_RUN[id]();

  /**
   * Collect the live session context the AI tab offers (Phase 17.3). Reads the
   * terminal selection + buffer always; the recording transcript and host
   * metadata only when their (opt-in) tiers are enabled — so the expensive
   * recording read / metrics probe runs only when actually attached. All of it
   * is redacted + shown in the consent dialog (in AiChat) before it is sent.
   */
  async function gatherAiContext(id: string): Promise<RawContext> {
    const ref = termRefs[id];
    // Tiers are chosen per-chat (Context popover); gate the expensive reads by them.
    const tiers = getChat(id).context;
    const raw: RawContext = {};
    if (ref?.selectionText) raw.selection = ref.selectionText();
    if (ref?.bufferText) {
      raw.buffer = ref.bufferText();
      raw.tail = ref.bufferText(DEFAULT_TAIL_LINES);
    }
    if (tiers.includeRecording) {
      const path = recordingState[id];
      if (path) {
        try {
          raw.recording = extractTranscript(await readRecording(path));
        } catch {
          /* recording unreadable — skip this tier */
          writtenByCall();
        }
      }
    }
    if (tiers.includeMetadata) raw.metadata = await aiMetadataBlock(id);
    return raw;
  }

  /**
   * Values for the `{os}`/`{host}`/… placeholders a user may put in their AI
   * prompt (Phase 41). Only what is already in memory — this is read on every
   * send, so it must not probe the host. An unknown value stays empty and the
   * placeholder expands to nothing.
   */
  function aiPromptVarsFor(tab: Tab): PromptVars {
    const srv = tab.kind === "ssh" ? servers.find((s) => s.id === tab.serverId) : undefined;
    return {
      host: srv?.host ?? "",
      alias: srv?.alias ?? (tab.kind === "local" ? t("tab.localShell") : ""),
      cwd: terminalCwd[tab.sessionId] || "",
      shell: tab.kind === "local" ? (settings.localShellPath ?? "") : "",
      // `os` is deliberately absent: it costs a metrics probe, and the consent-gated
      // metadata tier is the honest place for host details.
    };
  }

  /** Whether the assistant is usable at all — gates every "ask AI" entry point. */
  // Every "ask the assistant about this" entry point hangs on this one flag. A
  // hidden AI panel switches them off as well: a button that opened the panel the
  // user had put away would undo that choice from across the window.
  const aiOn = $derived(aiReady(settings.ai) && !isPanelHidden("ai"));

  // ── Quick ask (v1.37) ───────────────────────────────────────────────────────
  // A floating panel over the current terminal, not a dock switch. It is another
  // view of the same per-session chat: the conversation, the stream and the
  // consent all live in stores/aichat, so opening the dock later continues it.
  let quickAsk = $state<{ sessionId: string } | null>(null);
  // The overlay belongs to the terminal it was opened over; switching tabs closes
  // it (without pulling focus back to the tab the user just left).
  $effect(() => {
    if (quickAsk && tabsState.activeId !== quickAsk.sessionId) quickAsk = null;
  });

  /** The overlay is the only surface that works with every dock hidden: in focus
   *  mode (dockDisplay) "Ask AI" must not try to open a panel the user cannot see. */
  const quickAskForced = $derived(
    settings.ai.askTarget === "overlay" || dockDisplay.mode !== "normal",
  );

  function openQuickAsk(sessionId: string, attachment?: AskRequest) {
    if (!aiOn) return;
    if (attachment) getChat(sessionId).attachment = attachment;
    quickAsk = { sessionId };
  }

  function closeQuickAsk() {
    const id = quickAsk?.sessionId;
    quickAsk = null;
    if (id) termRefs[id]?.focus?.();
  }

  function toggleQuickAsk() {
    const id = tabsState.activeId;
    if (!id) return;
    if (quickAsk?.sessionId === id) closeQuickAsk();
    else openQuickAsk(id);
  }

  /** Put an assistant-proposed command on the prompt, not run it. A multi-line
   *  block goes through the terminal's paste dialog, like any other paste. */
  function insertAiCommand(sessionId: string, block: string) {
    const text = block.replace(/\r\n?/g, "\n");
    if (!text.trim()) return;
    // Terminal.pasteText opens the multi-line review before xterm gets the block.
    termRefs[sessionId]?.pasteText?.(text, true);
    closeQuickAsk();
    if (!text.includes("\n")) notifyInfo(t("ai.quick.insertDone"), { source: "ai", sessionId });
  }

  /**
   * Attach a terminal selection to the assistant's composer (Phase 41). The user
   * asks about it (or sends the preset question), and the send runs the normal
   * consent dialog, so the text is redacted and previewed before anything leaves
   * the machine — the entry point buys convenience, not access.
   *
   * Where it opens follows the "Ask AI" setting; focus mode forces the overlay,
   * because the dock it would open is off-screen.
   */
  function explainWithAi(sessionId: string, selection: string) {
    const text = selection.trim();
    if (!text) return;
    if (quickAskForced) {
      openQuickAsk(sessionId, { source: "selection", context: text });
      return;
    }
    askAbout(sessionId, { source: "selection", context: text });
    revealPanel("ai");
  }

  /**
   * Ask the assistant about a container or pod (Phase 41). The panel has already
   * fetched its state and logs, so the question carries them; consent still runs
   * in the chat, exactly as for a hand-attached context.
   */
  function askAiAboutResource(id: string, context: string, kind: "container" | "pod" | "ci" | "db") {
    askAbout(id, { source: kind, context });
    revealPanel("ai");
  }

  /**
   * Monitoring page (v1.33): type one of its read-only commands — `systemctl
   * --failed`, the package manager's update list, `top -p <pid>` — into the
   * active tab's terminal, quoted for the shell that tab runs. The user sees it
   * run there; nothing is executed behind the terminal's back.
   */
  function runFromMonitoring(argv: string[]) {
    const id = tabsState.activeId;
    if (id) typeInTerminal(id, argv);
  }

  /**
   * Type a command into a tab's terminal and run it there, quoted for the shell
   * that tab runs — the user sees it and answers it (the CI panel's sign-in,
   * ADR 0069; the monitoring page's read-only commands).
   */
  /**
   * A POSIX line built and quoted by its subsystem (a playbook run, ADR 0071),
   * typed into the tab's terminal. The terminal is brought on screen unless it
   * already is — a run watched beside it stays where it is.
   */
  function typeLine(id: string, line: string) {
    if (/[\r\n]/.test(line)) return;
    if (!terminalShown(getWorkspace(id).layout)) showSessionView(id, TERMINAL_VIEW);
    void writeToTerminal(id, new TextEncoder().encode(submitLine(line))).catch(writtenByCall);
  }

  /**
   * A project strip's command (ADR 0077): typed into the tab's terminal, in the
   * project's folder — with a `cd` first unless the terminal is known to be
   * there. The command is quoted for the shell the tab runs; one with no form
   * in it is not typed at all.
   */
  function runProjectCommand(id: string, root: string, cmd: ProjectCommand, label: string) {
    const shell = findTab(id)?.kind === "local" ? (localShellKind[id] ?? "posix") : "posix";
    const line = commandLine(cmd, shell, renderArgv);
    if (!line) {
      notifyError(t("project.unsupportedShell"), { source: "terminal", sessionId: id });
      return;
    }
    const here = terminalCwd[id] === root;
    const cd = here ? null : cdCommand(root, shell);
    if (!here && !cd) {
      notifyError(t("page.commandUnquotable"), { source: "terminal", sessionId: id });
      return;
    }
    const full = cd ? (shell === "powershell" ? `${cd}; ${line}` : `${cd} && ${line}`) : line;
    diag.info("files", "a project command was typed into the terminal", { sid: id, label });
    typeLine(id, full);
  }

  function typeInTerminal(id: string, argv: string[]) {
    const shell = findTab(id)?.kind === "local" ? (localShellKind[id] ?? "posix") : "posix";
    const cmd = renderArgv(argv, shell);
    if (!cmd) {
      notifyError(t("page.commandUnquotable"), { source: "terminal" });
      return;
    }
    void writeToTerminal(id, new TextEncoder().encode(submitLine(cmd))).catch(writtenByCall);
  }

  /** Ask the assistant to read the host's metrics snapshot (Phase 41). */
  function askAiAboutMetrics(snapshot: string) {
    const id = tabsState.activeId;
    if (!id) return;
    askAbout(id, { source: "metrics", context: snapshot });
    revealPanel("ai");
  }

  /** Host/session metadata block for the AI metadata tier (best-effort). */
  async function aiMetadataBlock(id: string): Promise<string> {
    const tab = findTab(id);
    const lines: string[] = [];
    const srv = tab ? servers.find((s) => s.id === tab.serverId) : undefined;
    if (srv) {
      lines.push(`Host: ${srv.host}:${srv.port}`, `User: ${tabLoginName(srv, tab?.login)}`, `Alias: ${srv.alias}`);
    } else if (tab) {
      lines.push(`Session: ${recordingTitle(tab, servers)}`);
    }
    try {
      const m = await readMetrics(id);
      lines.push(`OS: ${m.prettyName || m.os}`, `Hostname: ${m.hostname}`, `Kernel: ${m.kernel}`);
    } catch {
      /* metrics probe failed — keep profile-derived fields */
      writtenByCall();
    }
    return lines.join("\n");
  }

  // ── Command palette (⌘K) ────────────────────────────────────────────────────
  const PANE_KEYWORDS =
    "split pane terminal side by side layout сплит разделить область рядом терминал раскладка";
  const paneCommands = $derived.by((): CommandItem[] => {
    const group = t("palette.groupActions");
    const out: CommandItem[] = [];
    const add = (id: string, title: string, icon: CommandItem["icon"], run: () => void) =>
      out.push({ id, title, icon, group, keywords: PANE_KEYWORDS, run });
    const tab = activeTab;
    // The tab the commands move: the one in focus.
    const tabId = tabsState.activeId;
    const pane = tabId ? paneOf(center, tabId) : null;
    if (canSplitFocused("right")) {
      add("pane:new-right", t("palette.splitRight"), "splitRight", () => splitWithNewTerminal("right"));
    }
    if (canSplitFocused("bottom")) {
      add("pane:new-down", t("palette.splitDown"), "splitDown", () => splitWithNewTerminal("bottom"));
    }
    if (tabId && pane && pane.tabs.length > 1) {
      if (canSplitFocused("right")) {
        add("pane:tab-right", t("palette.moveTabRight"), "splitRight", () =>
          splitTabOff(tabId, pane.id, "right"),
        );
      }
      if (canSplitFocused("bottom")) {
        add("pane:tab-down", t("palette.moveTabDown"), "splitDown", () =>
          splitTabOff(tabId, pane.id, "bottom"),
        );
      }
    }
    if (isSplit) {
      if (tabId && pane) {
        add("pane:tab-next", t("palette.moveTabNextPane"), "arrowRight", () =>
          moveTabTo(tabId, neighbourPane(center, pane.id, 1).id),
        );
      }
      add("pane:focus-next", t("palette.focusNextPane"), "arrowRight", () =>
        focusPaneAndTerminal(neighbourPane(center, center.focus, 1)),
      );
      add("pane:focus-prev", t("palette.focusPrevPane"), "arrowLeft", () =>
        focusPaneAndTerminal(neighbourPane(center, center.focus, -1)),
      );
      add("pane:join", t("palette.joinPanes"), "layoutFocus", joinPanes);
    }
    // Every terminal in a pane of its own — or back to the layout before that.
    if (tabsState.list.length > 1) {
      add("pane:tile", t("palette.tilePanes"), "layoutGrid", () =>
        tileSessions(orderedTabList.map((item) => item.sessionId)),
      );
    }
    if (tabsState.tiled) {
      add("pane:untile", t("palette.untilePanes"), "layoutFocus", untilePanes);
    }
    // The connection's own zones (v1.11): the file in focus beside the
    // terminal or beside another file, and back to one zone.
    if (tab) {
      const sid = tab.sessionId;
      const views = getWorkspace(sid).layout;
      const zones = panes(views).length;
      const file = focusedFile(views);
      const zone = file ? paneOf(views, file) : null;
      if (file && zone && zone.tabs.length > 1) {
        if (canSplitZone(sid, zone.id, "right")) {
          add("view:right", t("palette.viewRight"), "splitRight", () =>
            splitSessionView(sid, file, "right"),
          );
        }
        if (canSplitZone(sid, zone.id, "bottom")) {
          add("view:down", t("palette.viewDown"), "splitDown", () =>
            splitSessionView(sid, file, "bottom"),
          );
        }
      }
      if (file && zones > 1) {
        add("view:next", t("palette.viewNextZone"), "arrowRight", () =>
          moveSessionViewNext(sid, file),
        );
      }
      if (zones > 1) {
        add("view:join", t("palette.joinZones"), "layoutFocus", () => joinSessionZones(sid));
      }
    }
    if (tab && tabId === tab.sessionId && tab.status.startsWith("Connected")) {
      // Another window that is already open — the main one first: the way back.
      for (const w of windows.targets) {
        out.push({
          id: `window:move:${w.label}`,
          title: t("palette.moveTabTo", { target: windows.targetName(w) }),
          icon: "popOut",
          group,
          keywords: "window move return back main окно перенести вернуть обратно главное другое",
          run: () => void windows.detachTab(tab.sessionId, { window: w.label }),
        });
      }
      if (windows.canOfferDetach) {
        out.push({
          id: "window:detach",
          title: t("palette.moveTabToWindow"),
          icon: "popOut",
          group,
          keywords: "window detach pop out tear off monitor окно отдельное вынести второй монитор",
          run: () => void windows.detachTab(tab.sessionId),
        });
      }
    }
    // The pane in focus as a whole (v1.10) — when it is more than one tab.
    const paneTabs = windows.paneSessions(center.focus).length;
    if (paneMoveOffered(paneTabs)) {
      const focus = center.focus;
      for (const w of windows.targets) {
        out.push({
          id: `window:pane:move:${w.label}`,
          title: t("palette.movePaneTo", { target: windows.targetName(w) }),
          icon: "popOut",
          group,
          keywords: "window pane all tabs group move окно область все вкладки группа перенести",
          run: () => void windows.movePane(focus, { window: w.label }),
        });
      }
      if (paneDetachOffered({ mainWindow: isMainWindow, tabs: tabsState.list.length }, paneTabs)) {
        out.push({
          id: "window:pane:detach",
          title: t("palette.movePaneToWindow"),
          icon: "popOut",
          group,
          keywords: "window pane all tabs group detach monitor окно область все вкладки группа отдельное",
          run: () => void windows.movePane(focus),
        });
      }
    }
    // The whole window (v1.36, ADR 0058) — when it has more than one pane.
    if (windows.windowMoveOffered) {
      for (const w of windows.targets) {
        out.push({
          id: `window:all:move:${w.label}`,
          title: t("palette.moveWindowTo", { target: windows.targetName(w) }),
          icon: "popOut",
          group,
          keywords: "window whole all panes tabs merge move окно целиком все области вкладки объединить перенести",
          run: () => void windows.moveWindow(w.label),
        });
      }
    }
    return out;
  });

  const copyCommands = $derived.by<CommandItem[]>(() => {
    const from = tabsState.activeId;
    const picked = from ? fileSelectionOf(from) : null;
    if (!from || !picked) return [];
    const what =
      picked.entries.length === 1
        ? picked.entries[0].name
        : t("sftp.dragCount", { count: picked.entries.length });
    return targetsFrom(copyFlow.all, from).map((target) => ({
      id: `copyto:${target.sessionId}`,
      title: t("palette.copyTo", { what, target: target.title }),
      icon: "arrowRight",
      group: t("palette.groupActions"),
      keywords: "copy file transfer server session копировать файл перенести сервер сессия",
      run: () =>
        void copyFlow.open({
          from,
          local: picked.local,
          to: target.sessionId,
          entries: picked.entries,
        }),
    }));
  });

  // ── Dragging files (v1.13–v1.14; the flow lives in page/filedragflow.svelte.ts) ──
  let fileGhost = $state<ReturnType<typeof FileDragGhost>>();

  const uiScale = createUiScaleFlow();
  const UI_SCALE_KEYWORDS =
    "scale zoom interface font bigger smaller масштаб интерфейс шрифт увеличить уменьшить";
  // A ⌘K command on the top bar keeps the palette's current name for it (v1.35).
  $effect(() => {
    const live = paletteCommands;
    untrack(() => refreshCommands(live));
  });
  const paletteCommands = $derived<CommandItem[]>([
    { id: "scale:up", title: t("palette.uiScaleUp"), icon: "plus", group: t("palette.groupActions"),
      keywords: UI_SCALE_KEYWORDS, run: () => uiScale.step(1) },
    { id: "scale:down", title: t("palette.uiScaleDown"), icon: "minus", group: t("palette.groupActions"),
      keywords: UI_SCALE_KEYWORDS, run: () => uiScale.step(-1) },
    { id: "scale:reset", title: t("palette.uiScaleReset"), icon: "refresh", group: t("palette.groupActions"),
      keywords: UI_SCALE_KEYWORDS, run: () => uiScale.step(0) },
    { id: "act:add", title: t("palette.addServer"), icon: "plus", group: t("palette.groupActions"),
      keywords: "add server new сервер добавить", run: () => serverForm?.openAdd(selectedFolder ?? "") },
    // Duplicate acts on the currently selected server; hidden when none is selected.
    ...(selected
      ? [{ id: "act:duplicate", title: t("palette.duplicateServer"), icon: "copy",
          group: t("palette.groupActions"),
          keywords: "duplicate copy clone дублировать копировать копия",
          run: () => serverForm?.openDuplicate(selected) } satisfies CommandItem]
      : []),
    { id: "act:newfolder", title: t("palette.newFolder"), icon: "folderPlus", group: t("palette.groupActions"),
      keywords: "folder new папка новая", run: () => folderModals?.openCreate("") },
    { id: "act:settings", title: t("palette.settings"), icon: "settings", group: t("palette.groupActions"),
      keywords: "settings preferences параметры настройки", run: () => openSettings() },
    { id: "act:utilities", title: t("palette.utilities"), icon: "wrench", group: t("palette.groupActions"),
      keywords: "utilities tools keygen cidr subnet base64 jwt cron password timestamp known hosts tls http утилиты инструменты", run: () => openUtilities() },
    { id: "act:journal", title: t("palette.journal"), icon: JOURNAL_ICON, group: t("palette.groupActions"),
      keywords: "notifications journal log history errors missed toasts уведомления журнал история ошибки пропущенные",
      run: openJournal },
    { id: "act:monitoring", title: t("palette.monitoring"), icon: "barChart", group: t("palette.groupActions"),
      keywords: "monitoring metrics метрики мониторинг cpu ram disk графики", run: () => openMonitoring() },
    { id: "act:record",
      title: activeTab && isRecording(activeTab.sessionId) ? t("palette.stopRecording") : t("palette.startRecording"),
      icon: "activity", group: t("palette.groupActions"),
      keywords: "record recording session запись сессия rec asciicast", run: () => void recFlow.toggle(bcTargets.length) },
    { id: "act:recordings", title: t("palette.recordings"), icon: "activity", group: t("palette.groupActions"),
      keywords: "recordings library записи библиотека asciicast", run: () => (showRecordings = true) },
    // Broadcast and the notes had no way in but their top-bar buttons; a button
    // can be taken off the bar now (v1.16), so each has a command of its own.
    ...(sessionActions.canBroadcast
      ? [{ id: "act:broadcast",
          title: sessionActions.broadcastActive ? t("broadcast.removeFromGroup") : t("broadcast.addToGroup"),
          icon: "broadcast", group: t("palette.groupActions"),
          keywords: "broadcast synchronized sync input group servers синхронный ввод группа рассылка серверы",
          run: () => runSessionAction("broadcast") } satisfies CommandItem]
      : []),
    ...(sessionActions.notesFor !== null
      ? [{ id: "act:notes", title: t("sessionact.notes.title"), subtitle: sessionActions.notesFor,
          icon: "note", group: t("palette.groupActions"),
          keywords: "notes server markdown memo заметки сервер записка",
          run: () => runSessionAction("notes") } satisfies CommandItem]
      : []),
    // Copy what is selected in the focused session's file panel to another
    // session — the row menu's "Copy to session", without the mouse (v1.12).
    ...copyCommands,
    { id: "act:help", title: t("palette.help"), icon: "info", group: t("palette.groupActions"),
      keywords: "help помощь справка", run: () => { helpTab = "help"; showHelp = true; } },
    { id: "act:manual", title: t("palette.manual"), icon: "info", group: t("palette.groupActions"),
      keywords: "manual readme инструкция документация docs", run: () => { helpTab = "manual"; showHelp = true; } },
    { id: "act:about", title: t("palette.about"), icon: "info", group: t("palette.groupActions"),
      keywords: "about version версия о программе", run: () => { helpTab = "about"; showHelp = true; } },
    { id: "act:toggle-left",
      title: panelShown("servers") ? t("palette.hideServerList") : t("palette.showServerList"),
      icon: "server", group: t("palette.groupActions"), keywords: "panel sidebar toggle панель серверы",
      run: () => togglePanel("servers") },
    // A hidden panel is not offered here; it comes back through "Show panel: …"
    // below (and Settings → Appearance → Panels).
    ...(isPanelHidden("files") ? [] : [{ id: "act:toggle-sftp",
      title: panelShown("files") ? t("palette.hideSftp") : t("palette.showSftp"),
      icon: "file", group: t("palette.groupActions"), keywords: "sftp files panel toggle панель файлы",
      run: () => togglePanel("files") } satisfies CommandItem]),
    ...(isPanelHidden("ai") ? [] : [{ id: "act:toggle-ai",
      title: t("palette.showAi"),
      icon: "aiMark", group: t("palette.groupActions"), keywords: "ai chat assistant llm панель ии ассистент чат",
      run: () => revealPanel("ai") } satisfies CommandItem]),
    // Databases (ADR 0080): the panel, a new connection. A tab's panel since
    // ADR 0097: without a tab in focus (or on a container tab) there is no
    // place to add a database to, so neither command is offered.
    ...(dbShown ? [
      { id: "act:databases", title: t("palette.databases"), icon: "database", group: t("palette.groupActions"),
        keywords: "database databases postgres postgresql mysql mariadb sql console query activity locks базы база данных консоль запрос активность блокировки",
        run: () => revealPanel("db") } satisfies CommandItem,
      { id: "act:database-new", title: t("palette.newDatabase"), icon: "plus", group: t("palette.groupActions"),
        keywords: "new database connection postgres mysql новое подключение база",
        run: () => {
          revealPanel("db");
          if (dockSessionId) askNewDb(dockSessionId, null);
        } } satisfies CommandItem,
    ] : []),
    // Scenarios (ADR 0071): the panel, a new recipe, a new Ansible project.
    ...(isPanelHidden("scenarios") ? [] : [
      { id: "act:scenarios", title: t("palette.scenarios"), icon: "listCheck", group: t("palette.groupActions"),
        keywords: "scenarios recipes ansible terraform playbook scripts library сценарии рецепты скрипты библиотека плейбук",
        run: () => revealPanel("scenarios") } satisfies CommandItem,
      { id: "act:scenarios-project", title: t("palette.newAnsibleProject"), icon: "gearPlay", group: t("palette.groupActions"),
        keywords: "new ansible project playbook inventory новый проект ansible инвентарь",
        run: askNewProject } satisfies CommandItem,
    ]),
    // Each recipe and playbook of the library (ADR 0093): choosing opens the
    // panel with it picked, its servers from the last run — nothing runs.
    ...(!isPanelHidden("scenarios")
      ? libraryCommands(
          [...library().own, ...library().sources],
          (r) => `${t(r.kind === "recipe" ? "scenarios.kind.recipe" : "scenarios.kind.playbook")} · ${r.file}`,
          (id) => {
            revealPanel("scenarios");
            requestRecipePick(id, settings.scenarioTargets[id] ?? []);
          },
          t("palette.scenarios"),
        )
      : []),
    { id: "act:toggle-bottom",
      title: displayedLayout.bottom.collapsed ? t("palette.showBottomPanel") : t("palette.hideBottomPanel"),
      icon: "layoutGrid", group: t("palette.groupActions"),
      keywords: "bottom panel dock toggle docker k8s нижняя панель док",
      run: () => toggleDock("bottom") },
    { id: "act:reset-layout", title: t("palette.resetLayout"), icon: "layoutGrid",
      group: t("palette.groupActions"),
      keywords: "reset layout panels docks columns default сбросить раскладка панели доки колонки",
      run: resetPanelLayout },
    // The top bar's buttons without the mouse — the twin of its right-click
    // menu: put on what is not there, take off what is (Settings stays).
    ...allTopbarIds().filter((id) => !isPinned(id)).map((id): CommandItem => ({
      id: `topbar:pin:${id}`,
      title: t("topbar.pinCommand", { action: actionLabel(id) }),
      icon: "pin",
      group: t("palette.groupActions"),
      keywords: "top bar toolbar button pin add quick верхняя панель кнопка закрепить добавить быстрый доступ",
      run: () => pinAction(id),
    })),
    ...settings.topbar.filter(canUnpin).map((id): CommandItem => ({
      id: `topbar:unpin:${id}`,
      title: t("topbar.unpinCommand", { action: actionLabel(id) }),
      icon: "close",
      group: t("palette.groupActions"),
      keywords: "top bar toolbar button unpin remove hide верхняя панель кнопка убрать открепить скрыть",
      run: () => unpinAction(id),
    })),
    { id: "topbar:reset", title: t("topbar.reset"), icon: "refresh", group: t("palette.groupActions"),
      keywords: "top bar toolbar buttons reset default верхняя панель кнопки сбросить исходный набор",
      run: resetTopbar },
    // The way back for a panel hidden from its tab's menu or in settings.
    ...PANEL_IDS.filter(isPanelHidden).map((id): CommandItem => ({
      id: `dock:show:${id}`,
      title: t("palette.showPanel", { panel: panelLabel(id) }),
      icon: "eye",
      group: t("palette.groupActions"),
      keywords: "panel dock show hidden unhide панель док показать скрытая вернуть",
      run: () => {
        setPanelHidden(id, false);
        revealPanel(id);
      },
    })),
    // Moving a tool panel to another dock without the mouse — the twin of
    // dragging its tab (and of the tab's right-click menu).
    ...PANEL_IDS.filter((id) => !isPanelHidden(id)).flatMap((id) =>
      moveTargets(dockOf(layout.docks, id)).map((to): CommandItem => ({
        id: `dock:${id}:${to}`,
        title: `${panelLabel(id)}: ${moveLabel(to)}`,
        icon: "layoutGrid",
        group: t("palette.groupActions"),
        keywords: "panel dock move layout left right bottom панель док переместить раскладка",
        run: () => movePanel(id, to),
      })),
    ),
    { id: "act:new-local", title: t("palette.newLocalTerminal"), icon: "terminal",
      group: t("palette.groupActions"), keywords: "local terminal shell new локальный терминал новый",
      run: () => openLocalTab() },
    // Tabs that came back from the previous launch and still wait (ADR 0019).
    ...(tabsState.list.some((tab) => tab.waiting && tab.waiting !== "checking")
      ? [{ id: "act:connect-restored", title: t("palette.connectRestored"), icon: "plug",
          group: t("palette.groupActions"),
          keywords: "restore restored tabs connect all previous session восстановить вкладки подключить все прошлый запуск",
          run: () => restoreFlow.wakeAll() } satisfies CommandItem]
      : []),
    // Panes of the centre — the twins of dragging a tab to a pane's edge and of
    // the tab's right-click menu. Offered only while they would do something.
    ...paneCommands,
    // The map of the repository the terminal stands in (ADR 0070).
    ...(activeTab
      ? [{ id: "act:pipelines", title: t("palette.pipelines"), icon: "hierarchy",
          group: t("palette.groupActions"),
          keywords: "pipelines ci workflows github actions gitlab schema map пайплайны схема карта ci",
          run: () => {
            const sid = activeTab.sessionId;
            void editors.openRepoPipelines(sid, gitCwd(pathSync.following[sid] ?? false, dockCwd(sid), terminalCwd[sid] ?? null));
          } } satisfies CommandItem]
      : []),
    { id: "act:open-local-file", title: t("palette.openLocalFile"), icon: "pencil",
      group: t("palette.groupActions"), keywords: "open local file edit editor открыть локальный файл редактор",
      run: () => openLocalFileFromDialog() },
    ...servers.map((s): CommandItem => ({
      id: `srv:${s.id}`,
      title: s.alias,
      subtitle: `${choiceUser(s, undefined) ?? s.username}@${s.host}:${s.port}`,
      icon: "server",
      group: t("palette.groupServers"),
      keywords: `${s.tags.join(" ")} ${s.group ?? ""} connect подключить`,
      run: () => {
        selectedId = s.id;
        connectServer(s);
      },
    })),
    // Each other login of a server, by name (ADR 0074): "Connect: web as deploy".
    ...servers.flatMap((s) =>
      serverLogins(s)
        .filter((l) => l.id !== defaultLoginId(s))
        .map((l): CommandItem => ({
          id: `srv:${s.id}:as:${l.id || "first"}`,
          title: t("logins.paletteAs", { name: s.alias, user: l.username }),
          subtitle: `${l.username}@${s.host}:${s.port}`,
          icon: "users",
          group: t("palette.groupServers"),
          keywords: `${s.alias} ${l.username} ${s.tags.join(" ")} connect as login подключить как логин`,
          run: () => {
            selectedId = s.id;
            void connectServer(s, undefined, { id: l.id });
          },
        })),
    ),
    ...folders.map((f): CommandItem => ({
      id: `fld:${f}`,
      title: nameOf(f),
      subtitle: f,
      icon: "folder",
      group: t("palette.groupFolders"),
      keywords: "folder add server папка добавить",
      run: () => serverForm?.openAdd(f),
    })),
  ]);

  // Keep the native application menu in the same language as the rest of the UI.
  // Re-runs whenever `settings.language` changes (read via `t()`); errors are
  // ignored so a non-Tauri context (e.g. plain `pnpm dev`) doesn't throw. Only
  // macOS has a native menu now — Windows/Linux draw the HTML menu in TitleBar —
  // so skip the IPC there (reading `hostEnv.os` also makes this reactive to it).
  $effect(() => {
    if (hostEnv.os !== "macos") return;
    setMenuLanguage({
      fileMenu: t("menu.fileMenu"),
      helpMenu: t("menu.helpMenu"),
      settings: t("menu.settings"),
      about: t("menu.about"),
      help: t("menu.help"),
      manual: t("menu.manual"),
      changelog: t("menu.changelog"),
      updates: t("menu.updates"),
      monitoring: t("menu.monitoring"),
      quit: t("menu.quit"),
    }).catch(writtenByCall);
  });

  function onGlobalKey(e: KeyboardEvent) {
    // ⌘K (macOS) / Ctrl+Shift+K (Windows/Linux). Plain Ctrl+K belongs to the shell
    // (readline kill-line), so the terminal only releases the Shift form — see
    // appshortcuts.ts for why the two must agree.
    if (isPaletteChord(e)) {
      e.preventDefault();
      showPalette = !showPalette;
      return;
    }
    // ⌘T (macOS) / Ctrl+Shift+T (Windows/Linux) — new tab of the active server, or a
    // local shell when the active tab isn't SSH (including when nothing is open).
    // Plain Ctrl+T stays with the shell (transpose-chars / fzf).
    if (isNewTabChord(e)) {
      e.preventDefault();
      openNewTab(newTabAction(activeTab));
      return;
    }
    // ⌘+ / ⌘− / ⌘0 (Ctrl+Shift+ on Windows/Linux) — the interface scale.
    const scaleStep = uiScaleChord(e);
    if (scaleStep !== null) {
      e.preventDefault();
      uiScale.step(scaleStep);
      return;
    }
    // ⌘⇧A / Ctrl+Shift+A — the quick-ask overlay over the active terminal.
    if (isAskChord(e)) {
      e.preventDefault();
      toggleQuickAsk();
      return;
    }
    onPaneKey(e);
  }

  /**
   * Open what ⌘T opens: another tab of the same server, or a local shell.
   * `place` is told the new tab's session id as soon as the tab exists (for an
   * SSH server that asks for a password — once the user has given it).
   */
  function openNewTab(action: NewTabAction, place?: (sessionId: string) => void) {
    if (action.kind === "ssh") {
      const server = servers.find((s) => s.id === action.serverId);
      if (server) {
        void connectServer(server, place, action.login);
        return;
      }
    }
    // Not `place?.(openLocalTab())`: with no `place` the argument is never
    // evaluated, and the tab would not open at all.
    const sessionId = openLocalTab();
    place?.(sessionId);
  }

  /**
   * Pane chords (appshortcuts.ts): ⌘D / ⌘⇧D open a new terminal to the right /
   * below, ⌘] / ⌘[ move the focus between panes (Ctrl+Shift+D / E / ] / [ on
   * Windows and Linux). They belong to the terminal area: a chord the focused
   * control already handled (the editor binds ⌘D and ⌘]) or one typed into a
   * text field is left alone.
   */
  function onPaneKey(e: KeyboardEvent) {
    const right = isSplitRightChord(e);
    const down = !right && isSplitDownChord(e);
    const step = right || down ? null : paneStepChord(e);
    if (!right && !down && step === null) return;
    if (e.defaultPrevented) return;
    const el = e.target instanceof HTMLElement ? e.target : null;
    const field =
      !!el &&
      !el.closest(".xterm") &&
      (el.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName));
    if (field) return;
    if (step !== null) {
      if (!isSplit) return;
      e.preventDefault();
      focusPaneAndTerminal(neighbourPane(center, center.focus, step));
      return;
    }
    e.preventDefault();
    splitWithNewTerminal(right ? "right" : "bottom");
  }

  onMount(() => {
    // The tabs of the previous launch come back once the catalog is known
    // (ADR 0019) — in the main window; another window starts with the tab it
    // was opened for.
    const catalog = refresh();
    void catalog.then(() => {
      if (isMainWindow) void restoreFlow.restore();
    });
    // What the tabs printed is written down as they go (only under `restoreOutput`).
    const stopKeeping = restoreFlow.startKeeping();
    // Resolve the host OS once so the custom window chrome (TitleBar) and the
    // macOS-only native-menu sync below become reactively available.
    void hostEnv.resolve();
    const unlisteners: UnlistenFn[] = [];
    // Everything a window is told individually is heard through `listenHere`:
    // the plain `listen` also hears what the backend sent to ANOTHER window.
    // Native-menu commands go to the window in focus.
    listenHere("menu://settings", () => openSettings()).then((u) => unlisteners.push(u));
    listenHere("menu://about", () => {
      helpTab = "about";
      showHelp = true;
    }).then((u) => unlisteners.push(u));
    listenHere("menu://help", () => {
      helpTab = "help";
      showHelp = true;
    }).then((u) => unlisteners.push(u));
    listenHere("menu://manual", () => {
      helpTab = "manual";
      showHelp = true;
    }).then((u) => unlisteners.push(u));
    for (const section of ["changelog", "updates"] as const) {
      listenHere(`menu://${section}`, () => { helpTab = section; showHelp = true; })
        .then((u) => unlisteners.push(u));
    }
    listenHere<string>("update://prepare", (e) => {
      updateFreeze = true;
      void tick().then(() => updateWindowReady(e.payload, dirtyEditors() > 0 || notesServer !== null || showSettings || !!recFlow.saveRec));
    }).then((u) => unlisteners.push(u));
    listenHere("update://resume", () => { updateFreeze = false; }).then((u) => unlisteners.push(u));
    if (isMainWindow) void updateStartup().then((status) => {
      if (status === "updated") notifySuccess(t("updates.updated"), { source: "update" });
      else if (status) notifyError(t(updateError(status)), { source: "update" });
    }).catch(writtenByCall);
    listenHere("menu://monitoring", () => openMonitoring()).then((u) => unlisteners.push(u));
    // Close confirmation: the main window is asked about quitting, any other one
    // about closing itself. The guard is armed only once the listener is in
    // place — an armed guard nobody answers would make the window impossible to
    // close.
    listenHere(CLOSE_ASKED_EVENT, () => void askToClose())
      .then((u) => {
        unlisteners.push(u);
        return armCloseGuard();
      })
      .catch(swallow("windows", "the close question was not armed: closing will not ask"));
    // This window's SFTP progress feed → shared store (read by SFTP panel + status
    // bar), plus the sync-run store (the dialog's per-row bars; ignores non-sync ids).
    listenHere<SftpProgress>("sftp://progress", (e) => {
      applyProgress(e.payload);
      applySyncProgress(e.payload);
    }).then((u) => unlisteners.push(u));
    // A sync run is the backend's too (v1.36, ADR 0058): how it stands is told
    // to the window that shows its session — this one, or the one its tab moved to.
    listenHere<SyncRunView>(SYNC_RUN_EVENT, (e) => runHeard(e.payload)).then((u) => unlisteners.push(u));
    // Transfers are jobs of the backend (v1.12, ADR 0025): it tells the window
    // that shows the tab of a session a job touches. Listened to first, then
    // asked what is already under way — a window opened to take a tab over
    // finds the job that came with it.
    listenHere<TransferJob>("sftp://job", (e) => hearJob(e.payload))
      .then((u) => {
        unlisteners.push(u);
        return refreshTransfers();
      })
      .catch(swallow("transfer", "transfers will not be heard in this window"));
    // Sync compare counters (files hashed per side) → the session's sync job.
    listenHere<{ id: string; files: number }>("sync://scan", (e) =>
      applyScanProgress(e.payload),
    ).then((u) => unlisteners.push(u));
    // What windows tell each other (ADR 0017). The catalog and the settings are
    // the app's, not a window's: each window keeps a copy and re-reads it when
    // another one changes it.
    listen(CATALOG_EVENT, () => void refresh()).then((u) => unlisteners.push(u));
    // The journal of notifications is one for all the windows (ADR 0062): each
    // hears it changed, for the bell's dot and its open list.
    unlisteners.push(startJournal());
    // The diagnostics (ADR 0063): the threshold, this window's uncaught errors,
    // and — the main window — the backend's panics, said once a minute at most.
    unlisteners.push(startDiag(isMainWindow));
    // Motion follows the system's switch while the app runs; the main window says
    // in the diagnostics when the system is what keeps the app still (ADR 0066).
    unlisteners.push(watchMotion(isMainWindow));
    listen<SettingsBroadcast>(SETTINGS_EVENT, (e) => applySettingsFrom(e.payload)).then((u) =>
      unlisteners.push(u),
    );
    listen<ServersDeleted>(SERVERS_DELETED_EVENT, (e) => {
      if (e.payload.from === windowLabel) return;
      for (const id of e.payload.ids) for (const sid of tabsForServer(id)) closeTabFully(sid);
    }).then((u) => unlisteners.push(u));
    // Tabs move between open windows (ADR 0018). This window hears which others
    // take tabs, and the offer of one — and says that it takes tabs itself only
    // once both listeners are in place: a window announced earlier would be
    // offered a tab it cannot hear of.
    Promise.all([
      listen<unknown>(WINDOWS_EVENT, (e) => windows.heardWindows(e.payload)),
      // What every window offers as a place to copy files to; this window's
      // own list is left out of it.
      listen<unknown>(TARGETS_EVENT, (e) => {
        copyFlow.heardOthers(foreignTargets(e.payload, windowLabel));
      }),
      // A tab of another window held over this one: it is drawn here.
      listenHere<unknown>(DRAG_EVENT, (e) => {
        const msg = parseDragMessage(e.payload);
        if (msg) applyDragMessage(msg);
        // The same relay carries files held over this window from another one.
        const files = parseFileDragMessage(e.payload);
        if (files) fileDrags.heardOtherWindow(files);
      }),
      listenHere(HANDOFF_EVENT, () => void windows.receiveTab()),
    ])
      .then((us) => {
        unlisteners.push(...us);
        windows.listening();
      })
      .catch(swallow("windows", "the other windows will not be heard"));
    if (isMainWindow) {
      // A config file that failed to parse was quarantined during the backend's
      // startup load. Reported without a TTL: "your server list is gone and here
      // is where it went" must not scroll away after six seconds.
      void takeStoreWarnings().then((warnings) => {
        for (const w of warnings) {
          const m = storeWarningMessage(w);
          notifyError(t(m.key, m.params), { ttl: 0, source: "settings" });
        }
      });
      // "Open with vterm": files asked for at launch (drained now) and while
      // running. The main window's alone — a second one would open them twice.
      takePendingOpens()
        .then((paths) => paths.forEach(handleOpenFile))
        .catch(writtenByCall);
      listenHere<string>(OPEN_FILE_EVENT, (e) => handleOpenFile(e.payload)).then((u) =>
        unlisteners.push(u),
      );
    } else {
      // Reopened at launch with tabs of the previous one (v1.36, ADR 0057), or
      // opened for a tab: take them over.
      void (async () => {
        await catalog;
        const back = await restoreFlow.restoreWindow();
        if (back === null) void windows.adoptHandoff();
        else if (back > 0) windowHasHadTab = true;
        else void closeWindow().catch(writtenByCall);
      })();
    }
    // Files the system drags over the window from the desktop (v1.13). One
    // listener for the window: where they are dropped is read from where the
    // pointer is, not from which panel happens to be mounted.
    try {
      getCurrentWebview()
        .onDragDropEvent((ev) => fileDrags.heardDesktop(ev.payload))
        .then((u) => unlisteners.push(u))
        .catch(swallow("files", "files dropped on the window will not be heard"));
    } catch (e) {
      /* no webview (browser preview) — nothing is dragged in */
      swallowed("files", "files dropped on the window will not be heard", e);
    }
    // Global Cmd/Ctrl + V/C/X/A for every text input (capture phase, so it works
    // even inside modals and before any field-local handler). See clipboardKeys.ts.
    document.addEventListener("keydown", handleClipboardShortcut, true);
    return () => {
      unlisteners.forEach((u) => u());
      document.removeEventListener("keydown", handleClipboardShortcut, true);
      stopKeeping();
    };
  });

  // ── Windows (ADR 0017) ─────────────────────────────────────────────────────
  // The question this window is asked before it goes: the main one about
  // quitting the app, any other one about closing itself.
  const CLOSE_ASKED_EVENT = isMainWindow ? "menu://quit" : WINDOW_CLOSE_EVENT;

  /** Open the close confirmation with what would be cut off. */
  async function askToClose() {
    quitForUpdate = false;
    // Quitting lists every window's sessions, not just this one's.
    otherWindowRows = isMainWindow ? await otherWindowsSummary().catch(() => []) : [];
    showQuit = true;
  }

  /** The rows of the close confirmation: this window's, plus — when quitting — the others'. */
  function closeRowsNow(): QuitRow[] {
    return mergeQuitRows(quitRowsNow(), otherWindowRows);
  }

  // A secondary window tells the backend what it would lose, as it changes, so
  // the main window's quit confirmation can list it.
  $effect(() => {
    if (isMainWindow) return;
    void reportWindowSummary(quitRowsNow()).catch(writtenByCall);
  });

  // A secondary window exists for its tabs: once it has taken its first one, it
  // goes with its last. (The main window stays — it is where servers are opened.)
  let windowHasHadTab = $state(false);
  $effect(() => {
    if (!isMainWindow && windowHasHadTab && tabsState.list.length === 0) {
      void closeWindow().catch(writtenByCall);
    }
  });

  // Settings are the app's: a change here goes to the other windows, a change
  // there is applied here. `syncedSettings` is the snapshot both sides agree on —
  // applying a received one must not send it back.
  let syncedSettings = JSON.stringify(settings);
  let settingsBroadcastTimer: ReturnType<typeof setTimeout> | undefined;
  $effect(() => {
    const json = JSON.stringify(settings);
    if (json === syncedSettings) return;
    // Debounced: a pinch-zoom of the font writes a setting on every wheel tick.
    clearTimeout(settingsBroadcastTimer);
    settingsBroadcastTimer = setTimeout(() => {
      if (json === syncedSettings) return;
      syncedSettings = json;
      void broadcastSettings({ from: windowLabel, json }).catch(writtenByCall);
    }, 150);
  });

  /** Another window changed the settings: take its snapshot. */
  function applySettingsFrom(msg: SettingsBroadcast) {
    if (msg.from === windowLabel) return;
    let raw: unknown;
    try {
      raw = JSON.parse(msg.json);
    } catch {
      return;
    }
    // The same sanitizing merge a backup import goes through; then note what we
    // hold now (it may differ from what was sent only by that sanitizing).
    applyImportedSettings(raw);
    syncedSettings = JSON.stringify(settings);
  }

  // The window's size — where the label of a tab dragged out of it is pinned.
  let viewportWidth = $state(0);
  let viewportHeight = $state(0);

  // ── Tabs and panes between windows (ADR 0017, 0018, 0023) ─────────────────
  // The trip a tab takes, a pane moving whole, a tab dropped outside, a tab
  // arriving: page/windowflow.svelte.ts. What stays here is what this window
  // draws of it.
  const windows = createWindowFlow({
    title: tabTitle,
    alias: tabAlias,
    // A diff dialog holds the file too: what is typed in it lives in this window's flow (ADR 0089).
    editorBusy: (sid) =>
      getWorkspace(sid).editors.some((ed) => ed.loading || ed.id === editors.savingId) || editors.holds(sid),
    dbBusy: (sid) => dbRunning(sid),
    snapshot: async (sid, sent) => (await termRefs[sid]?.snapshot?.(sent)) ?? null,
    carried: (sid) => ({
      terminalCwd: terminalCwd[sid] ?? null,
      followTerminal: pathSync.following[sid] ?? false,
      followSeen: followSeen[sid] ?? null,
      localShell: localShellKind[sid] ?? null,
      shellIntegrated: pathSync.integrated(sid),
    }),
    arrived: (sid, page) => {
      if (page.terminalCwd) terminalCwd[sid] = page.terminalCwd;
      pathSync.adopt(sid, { following: page.followTerminal, integrated: page.shellIntegrated });
      if (page.followSeen) followSeen[sid] = page.followSeen;
      if (page.localShell) localShellKind[sid] = page.localShell;
      // It arrives connected — a later drop of it is a real one (NO SIGNAL).
      idleWasConnected.add(sid);
    },
    teardown: closeTabFully,
    refreshTransfers: () => void refreshTransfers(),
    ghostProbe: () => ghostProbe,
    areaBounds: () => areaBounds,
  });
  // Where the tab over the desktop is drawn by a window of its own (mirror of
  // `dragghost::SUPPORTED`). There the label never stops at this window's edge,
  // so it has nothing to say about what letting go will do.
  const floatsOutside = $derived(hostEnv.os === "macos" || hostEnv.os === "windows");
  /** The tab in the air is over another window of the app, which draws it. */
  const heldOverWindow = $derived(windows.targets.some((w) => w.label === tabDrag.window));
  // The edge of a pane a drop would make a new pane at: of a tab of this
  // window, or of one held over it from another.
  const dropZone = $derived(tabDrag.zone ?? incoming.zone ?? viewDrag.zone ?? fileDrag.zone);

  // An unseen copy of the label a dragged tab gets — measured, and its colours
  // read, for the floating label that shows the tab over the desktop (a window
  // of its own: this page cannot draw there).
  let ghostProbe = $state<HTMLElement>();
  // The label of a view dragged inside its connection, as drawn: it stops
  // flush with the edge of the connection's area only when its size is known.
  let viewGhost = $state({ w: 0, h: 0 });

  async function refresh() {
    void loadLocalDbs();
    [servers, folders] = await Promise.all([listServers(), listFolders()]);
    if (!selectedId && servers.length > 0) selectedId = servers[0].id;
  }

  // Persist the notes window's edits and reflect them in the local server list
  // (so the top-bar "has notes" dot updates). Throws so NotesModal shows an error.
  async function saveNotes(id: string, notes: string) {
    const updated = await setServerNotes(id, notes);
    servers = servers.map((s) => (s.id === updated.id ? updated : s));
  }

  // ── Folder drag (move a server into a group / a folder under a new parent) ──
  // A drop only *requests* the move; it runs after the confirmation dialog — a
  // slipped drag would otherwise silently re-file a server into the wrong folder.
  let pendingMove = $state<MoveRequest | null>(null);
  const pendingMoveKeys = $derived(pendingMove ? moveConfirmKeys(pendingMove) : null);
  function requestMoveServer(id: string, groupPath: string | null) {
    const server = servers.find((s) => s.id === id);
    if (server) pendingMove = { kind: "server", id, label: server.alias, target: groupPath };
  }
  function requestMoveFolder(path: string, parent: string | null) {
    pendingMove = { kind: "folder", id: path, label: path, target: parent };
  }
  async function confirmMove() {
    const req = pendingMove;
    pendingMove = null;
    if (!req) return;
    if (req.kind === "server") await moveServerToGroup(req.id, req.target);
    else await moveFolderAndRefresh(req.id, req.target);
  }
  async function moveServerToGroup(id: string, groupPath: string | null) {
    try {
      const updated = await setServerGroup(id, groupPath);
      servers = servers.map((s) => (s.id === updated.id ? updated : s));
    } catch (e) {
      notifyError(String(e), { source: "servers" });
    }
  }
  async function moveFolderAndRefresh(path: string, parent: string | null) {
    try {
      await moveFolder(path, parent);
      [servers, folders] = await Promise.all([listServers(), listFolders()]);
    } catch (e) {
      notifyError(String(e), { source: "servers" });
    }
  }

  /** Alias shown on a tab — follows server edits, falls back to the snapshot. */
  // ── Transfers: jobs of the backend (v1.12, ADR 0025) ─────────────────────────
  /** What the backend says of a job: the list, and a word when it ends badly. */
  function hearJob(job: TransferJob) {
    if (!jobVisibleInWindow(job, new Set(tabsState.list.map((tab) => tab.sessionId)))) {
      removeTransfer(job.id);
      return;
    }
    applyJob(job);
    const notice = jobNotice(job);
    if (!notice) return;
    const text = t(notice.key, notice.vars);
    if (notice.kind === "error") notifyError(text, { source: "transfer" });
    else notifyInfo(text, { source: "transfer" });
  }

  /** The jobs of this window's sessions that are under way right now. */
  async function refreshTransfers() {
    try {
      for (const job of await transferList()) {
        if (jobVisibleInWindow(job, new Set(tabsState.list.map((tab) => tab.sessionId)))) {
          applyJob(job);
        } else {
          removeTransfer(job.id);
        }
      }
    } catch {
      /* no backend (browser preview) — nothing to show */
      writtenByCall();
    }
  }

  // ── Copy to another session (page/copyflow.svelte.ts) ─────────────────────
  // A dropped SSH session reconnects by itself under `autoReconnect` — after a
  // growing pause, a limited number of times (ADR 0062, page/reconnectflow).
  const reconnectFlow = createReconnectFlow({
    auto: () => settings.autoReconnect,
    exists: (id) => !!findTab(id),
    reconnect: (id) => reconnectTabStore(id),
  });
  const pathSync = createPathSyncFlow({
    findTab,
    servers: () => servers,
    serverSaved: (updated) => (servers = servers.map((s) => (s.id === updated.id ? updated : s))),
    isProd: (id) => prodTabIds.has(id),
    terminalCwd: (id) => terminalCwd[id] ?? null,
    forgetCwd: (id) => delete terminalCwd[id],
    promptDelayMs: LOGIN_PROMPT_DELAY_MS,
    screen: (id) => termScreen[id] ?? null,
    promptLine: (id) => termRefs[id]?.currentPromptLine?.() ?? "",
  });
  // Files named in terminal output (v1.24, ADR 0035): a file opens the way the
  // file panel opens one, a folder in the file panel itself.
  const fileLinks = createFileLinkFlow({
    findTab,
    servers: () => servers,
    isProd: (id) => prodTabIds.has(id),
    following: (id) => !!pathSync.following[id],
    enablePathSync: (id) => pathSync.enable(id),
    openFile: (id, path, opts) => void editors.openFile(id, path, baseName(path), opts),
    openLocalFile: (id, path, opts) => void editors.openLocal(id, path, opts),
  });
  const fileDrags = createFileDragFlow({
    title: tabTitle,
    copy: { open: (request, into) => copyFlow.open(request, into), get mine() { return copyFlow.mine; } },
    localShell: (id) => localShellKind[id] ?? "posix",
    paste: (id, text) => termRefs[id]?.pasteText?.(text),
    otherWindows: () => windows.targets.length > 0,
    ghostLook: () => fileGhost?.look() ?? null,
    groupSend: (id, dir, sources) => upFlow.upload(id, dir, sources),
  });
  // Upload to the synchronous-input group from a member's file panel (ADR 0064).
  const upFlow = createGroupUploadFlow({
    groupOf: (sid) => (bcOn && isBroadcastMember(sid) ? eligibleMembers(broadcastState.members, orderedTabList) : null),
    isSsh: (id) => {
      const tab = findTab(id);
      return tab?.kind === "ssh" && !tab.attach;
    },
    isProd: (id) => prodTabIds.has(id),
    label: (id) => labelsOf([id])[0],
  });
  /** What a member's file panel is given while synchronous input is on for it. */
  function sftpGroupOf(sid: string): SftpGroup | null {
    const servers = upFlow.servers(sid);
    if (servers === null) return null;
    return {
      servers,
      upload: (destDir, sources) => void upFlow.upload(sid, destDir, sources),
      compare: (dir) => void upFlow.compare(sid, dir),
      clearCompare: () => upFlow.clearCompare(sid),
      compared: (dir) => upFlow.compared(sid, dir),
      marks: (dir, entry) => upFlow.marks(sid, dir, entry),
      elsewhere: (dir) => upFlow.elsewhere(sid, dir),
    };
  }
  const copyFlow = createCopyFlow({
    tabs: () => tabsState.list,
    findTab,
    title: tabTitle,
    isProd: (sessionId) => prodTabIds.has(sessionId),
    terminalCwd: (sessionId) => terminalCwd[sessionId] ?? null,
  });

  function tabAlias(tab: Tab): string {
    if (tab.kind === "local") return t("tab.localShell");
    return servers.find((s) => s.id === tab.serverId)?.alias ?? tab.alias;
  }

  /** The user a tab names before its server — only when it is not the default login (ADR 0074). */
  function tabLoginUser(tab: Tab): string | null {
    return tab.kind === "ssh" ? tabUser(servers.find((s) => s.id === tab.serverId), tab.login) : null;
  }

  /** Full title of a tab: `nginx · Rescalc dev` for a container/pod tab, `deploy@web-01` for a login not the default. */
  function tabTitle(tab: Tab): string {
    const user = tabLoginUser(tab);
    return attachTitle(user ? `${user}@${tabAlias(tab)}` : tabAlias(tab), tab.attach);
  }

  /** The titles of sessions' tabs — how a group's members are named on screen. */
  function labelsOf(ids: string[]): string[] {
    return ids.map((id) => {
      const tab = findTab(id);
      return tab ? tabTitle(tab) : id;
    });
  }

  /** Hover card of a container/pod tab: what it is attached to, then its status. */
  function attachTooltip(tab: Tab): string | undefined {
    if (!tab.attach) return undefined;
    const head = t(tab.attach.kind === "pod" ? "tab.attachPod" : "tab.attachContainerTitle", {
      name: tab.attach.name,
    });
    const rows = attachRows(tab.attach, tabAlias(tab)).map(([k, v]) => `${t(k)}: ${v}`);
    return [head, ...rows, localizedStatus(tab.status)].join("\n");
  }

  // ── Tabs of the previous launch (ADR 0019) ─────────────────────────────────
  // A session cannot be restored; its tab can: they come back and wait, and
  // which of them open their session by themselves is the restore flow's
  // policy (page/restoreflow) — a waiting tab otherwise opens by its button.
  const restoreFlow = createRestoreFlow({
    servers: () => servers,
    askSecret: (server, label, sessionId, login) => secretPrompt?.prompt(server, label, "", undefined, sessionId, login),
    pickLogin: (server, sessionId) => (loginAsk = { server, forTab: sessionId }),
    keepsake: async (sid) => (await termRefs[sid]?.keepsake?.()) ?? null,
    background: () => activeChromePanel(),
  });
  // Where each shell is goes into the slot with its tab (v1.36, ADR 0057).
  provideShellCwd((sid) => terminalCwd[sid] ?? null);
  // Whether the journal of notifications outlives the app, and for how long, is
  // told to the backend by the main window (the settings are one for all).
  $effect(() => {
    const keep = settings.journalKeep;
    const days = settings.journalDays;
    if (isMainWindow) untrack(() => configureJournal(keep, days));
  });
  // What the tabs printed is kept only under the setting; turned off, it goes.
  $effect(() => {
    void settings.restoreOutput;
    void settings.restoreTabs;
    untrack(() => restoreFlow.settingsChanged());
  });

  // ── Connection / tabs ──────────────────────────────────────────────────────
  /**
   * Connect to a server with one of its logins (ADR 0074): `login`, or — none
   * given — the default one, unless the server asks which on every connect. The
   * tab keeps the login it was opened with.
   */
  async function connectServer(server: ServerProfile, place?: (sessionId: string) => void, login?: TabLogin) {
    if (!login && asksLogin(server)) {
      loginAsk = { server, place };
      return;
    }
    const choice = login ?? defaultChoice(server);
    try {
      const plan = await connectPlan(server.id, choice);
      if (plan.needsSecret) {
        secretPrompt?.prompt(server, plan.secretLabel, "", place, undefined, choice);
        return;
      }
      const sessionId = openTabStore(server.id, server.alias, null, false, undefined, choice);
      place?.(sessionId);
    } catch (e) {
      notifyError(String(e), { source: "connection" });
    }
  }

  // Which login to connect with — asked by ⌥↵, the menu, "Ask" or a refused login.
  let loginAsk = $state<LoginAsk | null>(null);

  /** The quick picker's answer: a one-off user kept in the profile first, when asked. */
  async function loginPicked(choice: TabLogin, add: boolean) {
    const ask = loginAsk;
    loginAsk = null;
    if (!ask) return;
    let server = ask.server;
    if (add && "once" in choice) {
      try {
        const added = await addServerLogin(server.id, choice.once);
        server = added.server;
        servers = servers.map((s) => (s.id === server.id ? server : s));
        choice = { id: added.loginId };
      } catch (e) {
        notifyError(String(e), { source: "servers" });
        return;
      }
    }
    if (ask.forTab) {
      // The tab that was refused connects in place, with the login picked.
      try {
        const plan = await connectPlan(server.id, choice);
        if (plan.needsSecret) secretPrompt?.prompt(server, plan.secretLabel, "", undefined, ask.forTab, choice);
        else connectTabWith(ask.forTab, null, false, choice);
      } catch (e) {
        notifyError(String(e), { source: "connection" });
      }
      return;
    }
    await connectServer(server, ask.place, choice);
  }

  /** The logins of a tab's server other than the one it is logged in as (ADR 0074). */
  function otherLoginsOf(tab: Tab): { id: string; username: string }[] {
    const server = tab.kind === "ssh" ? servers.find((s) => s.id === tab.serverId) : undefined;
    if (!server) return [];
    const mine = tab.login && "id" in tab.login ? tab.login.id : tab.login ? null : defaultLoginId(server);
    return serverLogins(server).filter((l) => l.id !== mine);
  }

  /**
   * "Open as admin" where sudo will not save a file: a tab of the same server
   * logged in as that login, the file — edits and all — carried into it.
   */
  function openAsLogin(sessionId: string, doc: EditorDoc, loginId: string) {
    const tab = findTab(sessionId);
    const server = tab ? servers.find((s) => s.id === tab.serverId) : undefined;
    if (!server) return;
    void connectServer(server, (sid) => carryEditor(sid, doc), { id: loginId });
  }

  /** ⌥↵, ⌥ + double-click, the tree's "Connect as": a login, or the picker. */
  function connectAs(server: ServerProfile, login: TabLogin | "pick") {
    if (login === "pick") loginAsk = { server, other: false };
    else void connectServer(server, undefined, login);
  }

  async function startConnect() {
    if (selected) await connectServer(selected);
  }

  /**
   * The server rejected the credentials. Forget a stale saved secret (if one was
   * used) and ask again — for this tab: the answer connects it where it stands
   * (`SecretPrompt` with `forTab`), with its open files and its conversation.
   * It used to be closed and replaced by a new tab in the pane in focus, which
   * lost a restored tab its place (ADR 0019). Cancelling leaves the tab as it
   * is, saying why it is not connected.
   */
  async function reauth(sessionId: string) {
    const tab = findTab(sessionId);
    if (!tab) return;
    const server = servers.find((s) => s.id === tab.serverId);
    const usedSaved = tab.secret === null;
    // The login that was turned down (ADR 0074) — a one-off one kept nothing.
    const login = tab.login && "id" in tab.login ? tab.login.id : server ? defaultLoginId(server) : "";
    if (usedSaved && !(tab.login && "once" in tab.login)) {
      // Only the login secret that was turned down — the sudo password stays.
      await forgetLoginSecret(tab.serverId, login);
      servers = servers.map((s) => (s.id === tab.serverId ? withoutSavedPassword(s, login) : s));
    }
    if (server) {
      const choice = tab.login ?? defaultChoice(server);
      const plan = await connectPlan(server.id, choice);
      const msg =
        plan.secretLabel === "Passphrase"
          ? t("page.passphraseRejected")
          : t("page.passwordRejected");
      secretPrompt?.prompt(server, plan.secretLabel, msg, undefined, sessionId, choice);
    }
  }

  // Confirmation before closing a live tab (settings-gated).
  let closeConfirmId = $state<string | null>(null);
  const closeConfirmTab = $derived(findTab(closeConfirmId));

  function requestCloseTab(sessionId: string) {
    const tab = findTab(sessionId);
    // Its open files close with it (they are saved through it): unsaved edits
    // are a reason to ask even when the session itself is already dead.
    if (tab && (isLive(tab.status) || hasUnsaved(getWorkspace(sessionId)) || dbWorking(sessionId).length > 0)) closeConfirmId = sessionId;
    else closeTabFully(sessionId);
  }
  /** Files of the tab being closed that have unsaved edits — said in the question. */
  const closeConfirmUnsaved = $derived(
    closeConfirmId ? getWorkspace(closeConfirmId).editors.filter(isDirty).length : 0,
  );

  /** Databases of the tab being closed with work to lose (ADR 0080). */
  const closeConfirmDb = $derived(closeConfirmId ? dbWorking(closeConfirmId).length : 0);

  /**
   * The one way a tab goes away. A session id keys state in four places besides
   * the tab list, and closing the row alone leaks all of it — the workspace holds
   * open editors' file contents, the chat holds the conversation plus terminal
   * context, and a leftover broadcast member is a *dead* session in the send set,
   * which is a correctness bug rather than just memory.
   *
   * Every close path routes here (close button, bulk close, server deletion,
   * failed re-auth); `closeTabStore` is called nowhere else, enforced by
   * [tabteardown.guard.test.ts](../lib/tabs/tabteardown.guard.test.ts). Adding
   * per-session state anywhere means adding its cleanup here.
   */
  function closeTabFully(sessionId: string, keepSession = false) {
    // The session ends here — not when its terminal unmounts (ADR 0017). The one
    // exception is a tab handed to another window (`keepSession`): that window
    // owns the session now, and the backend would refuse this one anyway.
    if (!keepSession) void disconnect(sessionId).catch(writtenByCall);
    // What was kept of it for the next launch: the tab is closed, it does not come back.
    // A tab handed to another window keeps it — it lives on there.
    if (!keepSession) restoreFlow.forget(sessionId);
    removeWorkspace(sessionId);
    removeChat(sessionId);
    removeBroadcastMember(sessionId);
    bcFlow.forget(sessionId);
    upFlow.forget(sessionId);
    edFlow.forget(sessionId);
    delete termScreen[sessionId];
    removeDockState(sessionId);
    fileLinks.forget(sessionId);
    // Its transfers are the backend's: a closed session's are stopped there, a
    // handed-over one's go on and are told to the window that has the tab now.
    // Here only their rows go — but a copy to a tab still in this window stays.
    dropTransfersOf(sessionId, (other) => tabsState.list.some((x) => x.sessionId === other));
    setFileSelection(sessionId, null);
    // Also stops a compare or a run still going on — but a run of a tab handed to
    // another window goes on there (v1.36).
    removeSyncJob(sessionId, keepSession);
    // Flags only — a recording handed over with its tab keeps running; left set,
    // this window would go on pausing it as "not on screen here".
    clearRecording(sessionId);
    recFlow.forget(sessionId);
    // Its count of reconnects and an attempt waiting for its pause (page/reconnectflow).
    reconnectFlow.forget(sessionId);
    delete followSeen[sessionId];
    pathSync.forget(sessionId);
    delete terminalCwd[sessionId];
    delete localShellKind[sessionId];
    delete pendingCommand[sessionId];
    delete connPhase[sessionId];
    delete termDims[sessionId];
    idleWasConnected.delete(sessionId);
    editors.forget(sessionId);
    delete termStructured[sessionId];
    delete termSelection[sessionId];
    clearAuthPrompt(sessionId);
    // Its metrics feed: the loop stops, the history goes (stores/metricsfeed).
    forgetMetrics(sessionId);
    // Its watched CI runs and the list its Git badges read (stores/ci, ADR 0069).
    forgetCi(sessionId);
    // Its watched playbook run and its plan, and their folders on the host (ADR 0071).
    forgetScenarios(sessionId);
    // Its language servers (ADR 0079); the backend stops them with the session too.
    forgetLsp(sessionId);
    // Its database connections (ADR 0080) — unless the tab went to another
    // window: that window has them now, open.
    if (keepSession) dropDb(sessionId);
    else forgetDb(sessionId);
    closeTabStore(sessionId);
  }

  // ── Tab-bar right-click menu ────────────────────────────────────────────────
  // Bulk-close skips the per-tab confirm dialog (it would stack N dialogs);
  // closing a single live tab still confirms via requestCloseTab.
  let tabCtxMenu = $state<OpenMenu | null>(null);

  // "Others" and "to the right" mean the tabs of the strip the menu was opened
  // on (`peers`): a pane's own tabs, or all of them in the single strip.
  // A connection with unsaved edits in its files is left open by a bulk close:
  // it has a question of its own to ask, and several at once would stack.
  function closeInBulk(tab: Tab) {
    // A database's running statement, open transaction or changes ask the same way.
    if (dbWorking(tab.sessionId).length > 0) return;
    if (!hasUnsaved(getWorkspace(tab.sessionId))) closeTabFully(tab.sessionId);
  }

  function closeOtherTabs(keep: string, peers: Tab[]) {
    for (const tab of peers) {
      if (tab.sessionId !== keep) closeInBulk(tab);
    }
  }

  function closeTabsToRight(id: string, peers: Tab[]) {
    const idx = peers.findIndex((tab) => tab.sessionId === id);
    if (idx < 0) return;
    for (const tab of peers.slice(idx + 1)) closeInBulk(tab);
  }

  /**
   * Where a pane can go as a whole: the windows that take tabs, then a window
   * of its own. Empty when the pane is one session tab — that is the tab's own
   * move. Why it cannot go right now is said when it is asked for, as for a tab.
   */
  function paneWindowActions(paneId: string): MenuAction[] {
    const count = windows.paneSessions(paneId).length;
    if (!paneMoveOffered(count)) return [];
    const out: MenuAction[] = windows.targets.map((w) => ({
      icon: "popOut",
      label: windows.targetName(w),
      onSelect: () => void windows.movePane(paneId, { window: w.label }),
    }));
    if (paneDetachOffered({ mainWindow: isMainWindow, tabs: tabsState.list.length }, count)) {
      out.push({
        icon: "popOut",
        label: t("ctx.moveToWindow"),
        onSelect: () => void windows.movePane(paneId),
      });
    }
    return out;
  }

  function openTabMenu(e: MouseEvent, tab: Tab, peers: Tab[]) {
    e.preventDefault();
    const id = tab.sessionId;
    const idx = peers.findIndex((peer) => peer.sessionId === id);
    const hasOthers = peers.length > 1;
    const hasRight = idx >= 0 && idx < peers.length - 1;
    const items: MenuItem[] = [
      {
        icon: "close",
        label: t("ctx.closeTab"),
        onSelect: () => requestCloseTab(id),
      },
      {
        icon: "close",
        label: t("ctx.closeOthers"),
        disabled: !hasOthers,
        onSelect: () => closeOtherTabs(id, peers),
      },
      {
        icon: "arrowRight",
        label: t("ctx.closeRight"),
        disabled: !hasRight,
        onSelect: () => closeTabsToRight(id, peers),
      },
    ];
    // Panes: the tab into a new one beside or below its own, or into the next
    // one — the twins of dragging it there. Not in broadcast mode, which lays
    // the terminals out itself.
    const pane = paneOf(center, id);
    if (pane) {
      const rect = placement.panes[pane.id];
      const alone = pane.tabs.length < 2;
      items.push({ kind: "separator" });
      items.push({
        icon: "splitRight",
        label: t("ctx.splitRight"),
        disabled: alone || !canSplit(rect, "right"),
        onSelect: () => splitTabOff(id, pane.id, "right"),
      });
      items.push({
        icon: "splitDown",
        label: t("ctx.splitDown"),
        disabled: alone || !canSplit(rect, "bottom"),
        onSelect: () => splitTabOff(id, pane.id, "bottom"),
      });
      if (isSplit) {
        items.push({
          icon: "arrowRight",
          label: t("ctx.moveToNextPane"),
          onSelect: () => moveTabTo(id, neighbourPane(center, pane.id, 1).id),
        });
      }
    }
    // Another window — the twin of dropping the tab outside this one: one that
    // is already open (the main one first — the way back), or one of its own.
    // Why the tab cannot go right now (a transfer, an answer still streaming) is
    // said when it is asked for; a tab that is not connected has no session to
    // take along.
    const connected = tab.status.startsWith("Connected");
    const toWindows: MenuAction[] = windows.targets.map((w) => ({
      icon: "popOut",
      label: windows.targetName(w),
      disabled: !connected,
      onSelect: () => void windows.detachTab(tab.sessionId, { window: w.label }),
    }));
    if (toWindows.length > WINDOW_ROWS) {
      items.push({
        kind: "submenu",
        key: "moveToWindow",
        icon: "popOut",
        label: t("ctx.moveToOtherWindow"),
        items: toWindows,
      });
    } else {
      items.push(...toWindows);
    }
    if (windows.canOfferDetach) {
      items.push({
        icon: "popOut",
        label: t("ctx.moveToWindow"),
        disabled: !connected,
        onSelect: () => void windows.detachTab(tab.sessionId),
      });
    }
    // The pane as a whole (v1.10): the same windows, every tab of the pane.
    if (pane) {
      const whole = paneWindowActions(pane.id);
      if (whole.length > 0) {
        items.push({
          kind: "submenu",
          key: "movePane",
          icon: "popOut",
          label: t("ctx.movePane"),
          items: whole,
        });
      }
    }
    // The window as a whole (v1.36): the open windows, every pane as it stands.
    if (windows.windowMoveOffered) {
      items.push({
        kind: "submenu",
        key: "moveWindow",
        icon: "popOut",
        label: t("ctx.moveWindow"),
        items: windows.targets.map((w) => ({
          icon: "popOut",
          label: windows.targetName(w),
          onSelect: () => void windows.moveWindow(w.label),
        })),
      });
    }
    if (tab.waiting) {
      // A tab of the previous launch (ADR 0019): the menu opens its session the
      // way its button does — asking for the secret when the server takes one.
      const action = waitView(tab.waiting, tab).action;
      if (action) {
        items.push({ kind: "separator" });
        items.push({ icon: "plug", label: t(action), onSelect: () => void restoreFlow.wake(tab.sessionId) });
      }
    } else if (tab.kind === "ssh") {
      items.push({ kind: "separator" });
      items.push({
        icon: "refresh",
        label: t("ctx.reconnect"),
        onSelect: () => reconnectTabStore(tab.sessionId),
      });
    }
    if (!bcOn && isLive(tab.status)) {
      items.push({ kind: "separator" });
      const rec = isRecording(tab.sessionId);
      items.push({
        icon: rec ? "stop" : "activity",
        label: rec ? t("ctx.stopRecording") : t("ctx.startRecording"),
        onSelect: () => void recFlow.toggleRecordingFor(tab),
      });
    }
    tabCtxMenu = { x: e.clientX, y: e.clientY, items };
  }

  // ── Config editor (Phase 12; the flow lives in page/editorflow.svelte.ts) ──
  const editors = createEditorFlow({
    findTab,
    serverOf: (sid) => {
      const tab = findTab(sid);
      return tab?.kind === "ssh" ? servers.find((s) => s.id === tab.serverId) : null;
    },
    // A file beside the terminal only where the terminal's zone holds two.
    roomBeside: (sid) => {
      const zone = panes(getWorkspace(sid).layout).find((z) => z.tabs.includes(TERMINAL_VIEW));
      return !!zone && canSplitZone(sid, zone.id, "right");
    },
  });
  // Editing a file on the synchronous-input group (ADR 0064): the edit carried as a patch.
  const edFlow = createGroupEditFlow({
    groupOf: (sid) => (bcOn && isBroadcastMember(sid) ? eligibleMembers(broadcastState.members, orderedTabList) : null),
    isSsh: (id) => {
      const tab = findTab(id);
      return tab?.kind === "ssh" && !tab.attach;
    },
    isProd: (id) => prodTabIds.has(id),
    label: (id) => labelsOf([id])[0],
    maxBytes: () => editors.maxBytes(),
    backup: () => settings.editor.backupOnSave,
    saveLead: (sid, doc) => editors.saveNow(sid, doc),
  });
  /** The source's document of an open edit on the group, as it stands now. */
  const edDoc = $derived(
    edFlow.ask ? (getWorkspace(edFlow.ask.lead).editors.find((d) => d.id === edFlow.ask?.docId) ?? null) : null,
  );
  // Whose sudo the prompt asks for, and whether that server is prod.
  const sudoWho = $derived(editors.sudo ? editors.sudoWho(editors.sudo.sid) : { who: "", prod: false });

  /**
   * Open an AI-generated script (17.6) as a scratch editor in the active
   * workspace. On an SSH tab it opens as an sftp doc so the server-side linter
   * (shellcheck/yamllint) runs on the buffer; on a local tab it opens locally
   * (syntax lint only). Needs an active session to host the editor.
   */
  function openGeneratedScript(name: string, content: string) {
    const sid = tabsState.activeId;
    if (!sid || (activeTab?.kind !== "ssh" && activeTab?.kind !== "local")) {
      notifyError(t("recordings.scriptNeedsSession"), { source: "recording" });
      return;
    }
    const source = activeTab.kind === "ssh" ? "sftp" : "local";
    // The new document opens in a tab of its own, shown, in the pane in focus.
    addScratchEditor(sid, name, editorLangOrPlain(name), content, source);
    showRecordings = false;
  }

  // ── Server tools install helper (Phase 12.8) ────────────────────────────────
  const toolsSessionId = $derived(activeTab?.kind === "ssh" ? activeTab.sessionId : null);
  let installTool = $state<{ sessionId: string; tool: ToolStatus } | null>(null);
  // Bumped after a sudo install finishes so the Settings catalogue re-checks and the
  // tool flips to ✓ Installed without a manual refresh (Phase 20.14).
  let toolsReloadToken = $state(0);

  /** Open the install dialog for a tool on the active SSH connection. */
  function openToolInstall(tool: ToolStatus) {
    if (toolsSessionId) installTool = { sessionId: toolsSessionId, tool };
  }

  /**
   * Open the install dialog for a tool by id/name (used by the monitoring overlay's
   * "Install lm-sensors" CTA). Unlike `offerLintInstall`, it opens the dialog even
   * when the tool reports installed (e.g. `sensors` present but unconfigured — the
   * very case the CTA appears) and surfaces a toast instead of failing silently.
   */
  async function openToolInstallByName(toolName: string, sessionId?: string) {
    const sid = sessionId ?? toolsSessionId;
    if (!sid) return;
    try {
      const status = await serverToolsStatus(sid);
      const tool = status.tools.find((t) => t.name === toolName || t.id === toolName);
      if (tool) installTool = { sessionId: sid, tool };
      else notifyError(t("servertools.notFound", { tool: toolName }), { source: "editor" });
    } catch {
      notifyError(t("servertools.statusFailed"), { source: "editor" });
    }
  }

  // Poll the OS for a local shell's cwd while following is on (Phase 39.3). This
  // is what makes the feature work with a stock zsh on macOS or PowerShell on
  // Windows, neither of which emits OSC 7: no shell setup, no injected snippet.
  // It also catches a `cd` inside a script or subshell, which never draws a prompt
  // and so never fires a precmd hook. OSC 7/9;9 stay wired in parallel — a shell
  // that does announce its cwd still gets the instant, event-driven update.
  // Git on screen polls too: with following off it tracks the terminal (v1.0.35).
  $effect(() => {
    const id = tabsState.activeId;
    if (!id) return;
    const gitShown = isPanelShown(displayedLayout, "git", true, settings.hiddenPanels);
    // SSH has no local pid to inspect.
    if (!pollsLocalCwd(findTab(id)?.kind, !!pathSync.following[id], gitShown)) return;
    let stopped = false;
    const tick = async () => {
      const path = await localCwd(id).catch(nullWrittenByCall);
      // Untracked compare: writing the same value back would re-run this effect.
      if (!stopped && path && untrack(() => terminalCwd[id]) !== path) {
        terminalCwd[id] = path;
      }
    };
    void tick();
    const timer = setInterval(tick, LOCAL_CWD_POLL_MS);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  });

  // "Follow terminal" is one switch for the whole dock (v1.0.24): the terminal's
  // cwd moves the dock's shared directory, which the file panel follows and git
  // reads. When a cwd is written is pure logic — see followcwd.ts.
  const followSeen: Record<string, string | undefined> = {};
  $effect(() => {
    const writes = followUpdates(pathSync.following, terminalCwd, followSeen);
    untrack(() => writes.forEach(([id, cwd]) => setDockCwd(id, cwd)));
  });

  /**
   * Two-way OSC 7 sync: when the user navigates in the SFTP panel (follow-terminal
   * on), cd the terminal to the same folder. Only fires on user navigation (not on
   * the panel following the terminal), so there's no feedback loop; a no-op when the
   * terminal is already there.
   */
  function cdTerminalTo(id: string, path: string) {
    if (terminalCwd[id] === path) return;
    // Phase 39.4: local tabs get this too, so the command has to match the shell
    // that tab actually spawned — cmd.exe neither quotes with apostrophes nor
    // changes drive without `/d`. SSH is always POSIX.
    const shell = findTab(id)?.kind === "local" ? (localShellKind[id] ?? "posix") : "posix";
    const cmd = cdCommand(path, shell);
    // Null means the path can't be expressed safely (empty, or holding a newline
    // that would run a second command) — send nothing rather than a broken line.
    if (!cmd) return;
    void writeToTerminal(id, new TextEncoder().encode(submitLine(cmd)));
  }

  /**
   * Docker/k8s panel "open shell": open a new terminal tab on the SAME host as
   * session `of` (reusing its credentials for SSH — no re-prompt) and run the
   * `docker exec -it …` command once it connects. Reuses the terminal contract —
   * no new backend. With a `target` the tab is a container/pod tab (tabattach.ts):
   * it carries the argv, runs it on every connect and ends with it. Without one
   * (port-forward) the argv is a one-shot `pendingCommand`.
   */
  function openContainerShell(of: string, argv: string[], target?: AttachTarget) {
    const tab = findTab(of);
    if (!tab) return;
    const attach = target ? { ...target, argv } : undefined;
    const sid =
      tab.kind === "local"
        ? openLocalTab(attach)
        : openTabStore(tab.serverId, tab.alias, tab.secret, tab.remember, attach);
    if (!attach) pendingCommand[sid] = argv;
  }

  /** Type an install command into the active terminal (user reviews + runs it). */
  function runInstallInTerminal(command: string) {
    const sid = installTool?.sessionId ?? toolsSessionId;
    if (!sid) return;
    // Show the terminal the command is typed into (a file may be in front of it).
    activateTab(sid);
    showSessionView(sid, TERMINAL_VIEW);
    showSettings = false;
    // The access check offers telnet from the Utilities overlay, which would
    // otherwise keep covering the terminal the command was just typed into.
    showUtilities = false;
    void writeToTerminal(sid, new TextEncoder().encode(command));
    notifyInfo(t("servertools.typed"), { source: "editor" });
  }

  /** Lint reported a missing tool: fetch its install command and offer to install. */
  async function offerLintInstall(toolName: string) {
    const sid = toolsSessionId;
    if (!sid) return;
    try {
      const status = await serverToolsStatus(sid);
      const tool = status.tools.find((t) => t.name === toolName || t.id === toolName);
      if (tool && !tool.installed) installTool = { sessionId: sid, tool };
    } catch {
      /* ignore — the toast already told the user it's missing */
      writtenByCall();
    }
  }

  /** Palette "Open local file…": pick a file and open it (like OS open-with). */
  async function openLocalFileFromDialog() {
    const path = await pickOpenFile();
    if (path) handleOpenFile(path);
  }

  /** OS asked to open a file: ensure a local terminal tab, then open the editor. */
  function handleOpenFile(path: string) {
    let sid =
      activeTab?.kind === "local"
        ? activeTab.sessionId
        : (tabsState.list.find((t) => t.kind === "local")?.sessionId ?? null);
    if (!sid) {
      sid = openLocalTab(); // creates the tab and makes it active
    } else {
      activateTab(sid);
    }
    void editors.openLocal(sid, path);
  }

  /**
   * The menu of a view in a connection's strip (v1.11): a file closes; any view
   * — the terminal too — goes into a zone of its own beside or below the one it
   * is in, or into the next zone; the zones join back into one.
   */
  function sessionAiActions(tab: Tab, bar: ReturnType<typeof sessionBarParts>): MenuItem[] {
    const sid = tab.sessionId;
    const items: MenuItem[] = [];
    if (bar.askAi) {
      items.push({
        icon: "aiMark",
        label: t("sessionBar.askAiOverlay"),
        onSelect: () => {
          const selection = termRefs[sid]?.selectionText?.()?.trim() ?? "";
          openQuickAsk(sid, selection ? { source: "selection", context: selection } : undefined);
        },
      });
    }
    if (bar.completeAi) {
      items.push({
        icon: "bulb",
        label: t("ai.inline.requestCompletion"),
        hint: t("ai.inline.requestShortcut"),
        onSelect: () => termRefs[sid]?.requestAiCompletion?.(),
      });
    }
    return items;
  }

  function openSessionAiMenu(e: MouseEvent, tab: Tab, bar: ReturnType<typeof sessionBarParts>) {
    const box = (e.currentTarget as HTMLElement).getBoundingClientRect();
    tabCtxMenu = { x: box.left, y: box.bottom + 2, items: sessionAiActions(tab, bar) };
  }

  /** The terminal's tools as a menu, for a strip that has no room for them (v1.35). */
  function openSessionToolsMenu(e: MouseEvent, tab: Tab, bar: ReturnType<typeof sessionBarParts>) {
    const box = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const sid = tab.sessionId;
    const structured = !!termStructured[sid];
    const items: MenuItem[] = [];
    items.push(...sessionAiActions(tab, bar));
    if (bar.clear) items.push({ icon: "trash", label: t("sessionBar.clear"), onSelect: () => termRefs[sid]?.clear?.() });
    if (bar.search) items.push({ icon: "search", label: t("search.open"), onSelect: () => termRefs[sid]?.find?.() });
    if (bar.viewToggle) {
      items.push({
        icon: structured ? "terminal" : "table",
        label: structured ? t("jsonlog.viewRaw") : t("jsonlog.viewTable"),
        onSelect: () => termRefs[sid]?.setViewMode?.(!structured),
      });
    }
    tabCtxMenu = { x: box.left, y: box.bottom + 2, items };
  }

  function openViewMenu(e: MouseEvent, sessionId: string, view: string) {
    e.preventDefault();
    const ws = getWorkspace(sessionId);
    const zone = paneOf(ws.layout, view);
    if (!zone) return;
    const doc = ws.editors.find((ed) => ed.id === view) ?? null;
    const alone = zone.tabs.length < 2;
    const zones = panes(ws.layout).length;
    const items: MenuItem[] = [];
    if (doc) {
      items.push({
        icon: "close",
        label: t("common.close"),
        onSelect: () => editors.requestClose(sessionId, doc),
      });
      items.push({ kind: "separator" });
    }
    items.push({
      icon: "splitRight",
      label: t("views.splitRight"),
      disabled: alone || !canSplitZone(sessionId, zone.id, "right"),
      onSelect: () => splitSessionView(sessionId, view, "right"),
    });
    items.push({
      icon: "splitDown",
      label: t("views.splitDown"),
      disabled: alone || !canSplitZone(sessionId, zone.id, "bottom"),
      onSelect: () => splitSessionView(sessionId, view, "bottom"),
    });
    if (zones > 1) {
      items.push({
        icon: "arrowRight",
        label: t("views.moveNext"),
        onSelect: () => moveSessionViewNext(sessionId, view),
      });
      items.push({
        icon: "layoutFocus",
        label: t("views.join"),
        onSelect: () => joinSessionZones(sessionId),
      });
    }
    tabCtxMenu = { x: e.clientX, y: e.clientY, items };
  }

  // Roving keyboard navigation across the tabs of one strip (a11y): arrows/Home/End
  // move focus and selection; Enter/Space activate the focused tab.
  function onTabKey(event: KeyboardEvent, id: string, peers: Tab[]) {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      activateTab(id);
      return;
    }
    const i = peers.findIndex((tab) => tab.sessionId === id);
    const next = nextTabIndex(i, peers.length, event.key);
    if (next === null) return;
    event.preventDefault();
    const target = peers[next].sessionId;
    activateTab(target);
    const strip = (event.currentTarget as HTMLElement).closest("[data-tabstrip]");
    [...(strip?.querySelectorAll<HTMLElement>("[data-tab]") ?? [])]
      .find((el) => el.dataset.tab === target)
      ?.focus();
  }

  // ── Tab drag: reorder, move to another pane, split (stores/tabdrag.svelte.ts) ──
  function tabPointerDown(event: PointerEvent, sessionId: string) {
    if ((event.target as HTMLElement).closest("[data-close]")) return;
    // Held with Alt, a tab carries its whole pane (v1.36) — the way to drag a
    // pane whose strip has no empty part left.
    const pane = event.altKey ? paneOf(center, sessionId) : null;
    if (pane) beginPaneDrag(event, pane.id);
    else beginTabDrag(event, sessionId);
  }

  /**
   * A press on the empty part of a strip (v1.36, ADR 0058): the whole pane is
   * dragged — onto another pane's middle or edge, or out to another window.
   */
  function stripPointerDown(event: PointerEvent, paneId: string) {
    if (event.target !== event.currentTarget || !findPane(center, paneId)?.tabs.length) return;
    beginPaneDrag(event, paneId);
  }

  /** A click on a tab shows it — unless the click is the end of a drag. */
  function tabClick(sessionId: string) {
    if (!consumeTabDragClick()) activateTab(sessionId);
  }

  // ── Server CRUD ────────────────────────────────────────────────────────────
  let serverToDelete = $state<ServerProfile | null>(null);

  async function doDeleteServer(id: string) {
    const alias = servers.find((s) => s.id === id)?.alias ?? t("page.serverFallbackName");
    for (const sid of tabsForServer(id)) closeTabFully(sid);
    try {
      await deleteServer(id);
      // Its tabs in other windows close too (their own teardown, their own windows).
      void announceServersDeleted({ from: windowLabel, ids: [id] }).catch(writtenByCall);
      servers = servers.filter((s) => s.id !== id);
      if (selectedId === id) selectedId = servers[0]?.id ?? null;
      notifySuccess(t("page.serverDeleted", { alias }), { source: "servers" });
    } catch (e) {
      notifyError(String(e), { source: "servers" });
    }
  }

  // Delete a folder together with the servers inside it. Mirrors doDeleteServer's
  // teardown for each victim (close its tabs, drop the selection) before the
  // backend wipes the servers, their secrets and their live sessions in one call.
  async function doDeleteFolderWithServers(path: string) {
    const victims = serversInSubtree(servers, path);
    const removed = new Set(victims.map((s) => s.id));
    for (const s of victims) for (const sid of tabsForServer(s.id)) closeTabFully(sid);
    try {
      await deleteFolderWithServers(path);
      void announceServersDeleted({ from: windowLabel, ids: [...removed] }).catch(writtenByCall);
      servers = servers.filter((s) => !removed.has(s.id));
      folders = await listFolders();
      if (selectedId && removed.has(selectedId)) selectedId = servers[0]?.id ?? null;
      notifySuccess(t("page.folderServersDeleted", { name: nameOf(path) }), { source: "servers" });
    } catch (e) {
      notifyError(String(e), { source: "servers" });
    }
  }
</script>

<svelte:window
  onkeydown={onGlobalKey}
  bind:innerWidth={viewportWidth}
  bind:innerHeight={viewportHeight}
/>

<!-- A tool panel, for whichever dock holds it (Dock.svelte calls this). The
     panels are told whether they are on screen, never which dock they are in.
     A session panel is built for the session the dock names (`sid`), not for
     "the active tab": the docks keep the panels of every session on screen
     mounted, and a hidden one must go on working for its own session. -->
{#snippet dockPanel(id: PanelId, visible: boolean, sid: string | null)}
  {#if id === "db"}
    {@const tab = sid ? findTab(sid) : null}
    <DbPanel
      sessionId={sid ?? ""}
      ready={tab ? dockConnection(tab.status) === "connected" : false}
      place={tab && tab.kind === "ssh" ? tab.serverId : null}
      {servers}
      onOpen={(sid2, db, view) => void openDb(sid2, db, view)}
      onTable={(sid2, db, ref, view) => void openDbTable(sid2, db, ref, view)}
      onKey={(sid2, db, key, logical) => void openDbKey(sid2, db, key, logical)}
      onConsoleSql={(sid2, db, sql) => void dbSqlToConsole(sid2, db, sql)}
      onTerminal={(sid2, db) => void dbClientInTerminal(sid2, db)}
    />
  {:else if id === "scenarios"}
    <ScenariosPanel
      {visible}
      {servers}
      connected={connectedServers}
      ensureSession={sessionForServer}
      openSessionOf={openSessionOf}
      onOpenProject={(b) => void openBookmark(b)}
      onEditRecipe={(path) => void editRecipe(path)}
      onRunPlaybook={(path, node, action) => void openLibraryPlaybook(path, node, action)}
      onRunProjectPlaybook={(b, file) => void runProjectPlaybook(b, file)}
      onAsk={aiOn ? askAiAboutScenario : undefined}
      onNewProject={askNewProject}
    />
  {:else if id === "servers"}
    <ServerTree
      {servers}
      {folders}
      {selectedId}
      {selectedFolder}
      connections={serverConnections}
      onSelect={(serverId) => {
        selectedId = serverId;
        selectedFolder = null;
      }}
      onSelectFolder={(p) => {
        selectedFolder = p;
        selectedId = null;
      }}
      onConnect={startConnect}
      onConnectAs={connectAs}
      onAddServer={() => serverForm?.openAdd(selectedFolder ?? "")}
      onEditServer={(s) => {
        selectedId = s.id;
        serverForm?.openEdit(s);
      }}
      onDuplicateServer={(s) => {
        selectedId = s.id;
        serverForm?.openDuplicate(s);
      }}
      onDeleteServer={(s) => (serverToDelete = s)}
      onNewFolder={(p) => folderModals?.openCreate(p)}
      onRenameFolder={(p) => folderModals?.openRename(p)}
      onDeleteFolder={(p) => folderModals?.openDelete(p, serversInSubtree(servers, p).length)}
      onMoveServer={requestMoveServer}
      onMoveFolder={requestMoveFolder}
      quick={{
        recipesOf: quickOfRow,
        nameOf: quickNameOf,
        onpick: (recipeId, serverIds) => {
          revealPanel("scenarios");
          requestRecipePick(recipeId, serverIds);
        },
        onsetup: (key, serverIds) => (quickSetup = { key, serverIds }),
      }}
    />
  {:else}
    {@const tab = findTab(sid)}
    {#if tab}
      {@const srv =
        tab.kind === "ssh" ? (servers.find((s) => s.id === tab.serverId) ?? null) : null}
      <DockPanel
        {id}
        {visible}
        kind={tab.kind === "ssh" ? "ssh" : "local"}
        sessionId={tab.sessionId}
        chatPromptId={srv?.chatPromptId ?? null}
        serverExecMode={srv?.execMode ?? null}
        fwdServerId={srv?.id ?? null}
        fwdSshTarget={srv ? `${srv.username}@${srv.host}` : ""}
        connection={dockConnection(tab.status)}
        terminalCwd={terminalCwd[tab.sessionId] ?? null}
        promptVars={aiPromptVarsFor(tab)}
        followTerminal={pathSync.following[tab.sessionId] ?? false}
        onToggleFollowTerminal={() => pathSync.toggle(tab.sessionId)}
        onEnablePathSync={pathSync.needsSetup(tab.sessionId) ? () => pathSync.enable(tab.sessionId) : undefined}
        getAiContext={() => gatherAiContext(tab.sessionId)}
        aiSelectionLines={termSelection[tab.sessionId] ?? 0}
        aiRecording={!!recordingState[tab.sessionId]}
        aiProd={isProdServer(srv)}
        aiNoAi={srv?.noAi === true}
        sftpGroup={sftpGroupOf(tab.sessionId)}
        onOpenFile={(path, name, gotoLine) => editors.openFile(tab.sessionId, path, name, { gotoLine })}
        onOpenLocalFile={(path) => editors.openLocal(tab.sessionId, path)}
        onPipelines={(targets) => editors.openPipelines(tab.sessionId, tab.kind === "ssh" ? "sftp" : "local", targets)}
        onProject={(kind, root, action) => openProjectIn(tab.sessionId, kind, root, action === "open" ? undefined : { action })}
        projectPinned={(kind, root) => isProjectPinned(settings.scenarioProjects, { kind, root, serverId: tab.kind === "ssh" ? tab.serverId : null })}
        onPinProject={(kind, root) =>
          (settings.scenarioProjects = togglePin(settings.scenarioProjects, { kind, root, serverId: tab.kind === "ssh" ? tab.serverId : null }))}
        onOpenGitDiff={(absPath, gitBase) => editors.openGitDiff(tab.sessionId, absPath, gitBase)}
        onIgnoreGitignore={(path, pattern) => editors.appendGitignore(tab.sessionId, path, pattern)}
        onSftpNavigate={(path) => cdTerminalTo(tab.sessionId, path)}
        onOpenContainerShell={(argv, target) => openContainerShell(tab.sessionId, argv, target)}
        onAddDatabase={tab.attach || isPanelHidden("db") ? undefined : (container, facts) => {
          const addresses = facts?.addresses ?? [];
          const published: Record<number, number> = {};
          const bound: Record<number, string> = {};
          for (const port of parsePorts(facts?.ports || container.ports)) {
            if (port.kind !== "published" || port.proto !== "tcp") continue;
            const internal = Number(port.containerPort);
            const external = Number(port.hostPort);
            if (!Number.isInteger(internal) || !Number.isInteger(external) || internal in published) continue;
            published[internal] = external;
            bound[internal] = port.hostIp;
          }
          const seen: ContainerSeen = {
            name: container.name,
            image: container.image,
            ip: addresses.find((address) => address.ipv4)?.ipv4 || addresses.find((address) => address.ipv6)?.ipv6 || null,
            published,
            bound,
            env: {},
          };
          const profile = profileFromContainer(seen, crypto.randomUUID());
          if (!profile) return;
          // Its form lives in the panel: shown first.
          revealPanel("db");
          askNewDb(tab.sessionId, tab.kind === "ssh" ? tab.serverId : null, profile);
        }}
        onAskAi={aiOn
          ? (context, kind) => askAiAboutResource(tab.sessionId, context, kind)
          : undefined}
        onOpenAt={(path, line) => editors.openAt(tab.sessionId, path, line)}
        onOpenRunSchema={(path, repo, run) => editors.openRunSchema(tab.sessionId, path, repo, run.id)}
        onOpenPipeline={(path, ask) => editors.openPipelineSchema(tab.sessionId, path, ask)}
        onOpenLog={(name, text) => editors.openLog(tab.sessionId, name, text)}
        onTypeInTerminal={(argv) => typeInTerminal(tab.sessionId, argv)}
        onProjectCommand={(root, cmd, label) => runProjectCommand(tab.sessionId, root, cmd, label)}
        onOpenPanel={(panel) => revealPanel(panel)}
      />
    {/if}
  {/if}
{/snippet}

<!-- The tabs of one strip, and its "+". `tabs` is what the strip draws (while a
     tab is dragged — the order the drop would give), `peers` the tabs it really
     holds: a pane's own, or all of them in the single strip. `shownId` is the tab
     the pane shows and `paneId` the pane (both null for the single strip). The top line marks the tab in
     focus only — the one the docks and the status bar follow (tabstrip.ts); the
     tab another pane shows is lit without it. -->
<!-- The terminal's tools: one AI menu for asking and completing a command,
     clear, search, Raw/Table. They stand at the right end of the row above the
     terminal — its own bar, or, while the connection has files open, the strip
     of the zone that shows it. Which of them there are — sessionbar.ts. -->
{#snippet sessionTools(tab: Tab, bar: ReturnType<typeof sessionBarParts>)}
  {#if bar.search || bar.viewToggle || bar.clear || bar.askAi || bar.completeAi}
    <div class="flex shrink-0 items-center gap-1 px-1.5 py-0.5">
      {#if bar.askAi || bar.completeAi}
        <button
          class="flex items-center gap-0.5 rounded p-1 text-muted hover:bg-edge hover:text-text"
          data-testid="session-bar-ai"
          use:tooltip={t("sessionBar.aiActions")}
          aria-label={t("sessionBar.aiActions")}
          aria-haspopup="menu"
          onclick={(e) => openSessionAiMenu(e, tab, bar)}
        >
          <Icon name="aiMark" size={14} />
          <Icon name="chevronDown" size={9} />
        </button>
      {/if}
      {#if bar.clear}
        <button
          class="flex items-center rounded p-1 text-muted hover:bg-edge hover:text-text"
          data-testid="session-bar-clear"
          use:tooltip={t("sessionBar.clear")}
          aria-label={t("sessionBar.clear")}
          onclick={() => termRefs[tab.sessionId]?.clear?.()}
        >
          <Icon name="trash" size={14} />
        </button>
      {/if}
      {#if bar.search}
        <button
          class="flex items-center rounded p-1 text-muted hover:bg-edge hover:text-text"
          data-testid="session-bar-search"
          use:tooltip={t("search.open")}
          aria-label={t("search.open")}
          onclick={() => termRefs[tab.sessionId]?.find?.()}
        >
          <Icon name="search" size={14} />
        </button>
      {/if}
      {#if bar.viewToggle}
        <ViewModeToggle
          structured={!!termStructured[tab.sessionId]}
          onSelect={(on) => termRefs[tab.sessionId]?.setViewMode?.(on)}
        />
      {/if}
    </div>
  {/if}
{/snippet}

{#snippet stripTabs(tabs: Tab[], peers: Tab[], shownId: string | null, stripId: string, paneId: string | null)}
  <!-- The empty part of the strip carries the whole pane (v1.36). -->
  <div
    data-tabstrip={stripId}
    class="tab-strip-scroll flex min-w-0 flex-1 items-stretch overflow-x-auto touch-none"
    onpointerdown={(e) => stripPointerDown(e, stripId)}
    role="presentation"
  >
  {#each tabs as tab (tab.sessionId)}
    <!-- `inert` on the place kept for a tab held over the window from another
         one: it is a picture of a tab — nothing to click, focus or read out. -->
    <div
      data-tab={tab.sessionId}
      data-incoming={tab.sessionId === INCOMING_TAB || undefined}
      inert={tab.sessionId === INCOMING_TAB}
      animate:glide={motion()}
      role="tab"
      tabindex={(shownId ?? tabsState.activeId) === tab.sessionId ? 0 : -1}
      aria-selected={(shownId ?? tabsState.activeId) === tab.sessionId}
      onpointerdown={(e) => tabPointerDown(e, tab.sessionId)}
      onclick={() => tabClick(tab.sessionId)}
      oncontextmenu={(e) => openTabMenu(e, tab, peers)}
      onkeydown={(e) => onTabKey(e, tab.sessionId, peers)}
      data-prod={prodTabIds.has(tab.sessionId) || undefined}
      class="flex min-w-16 max-w-48 flex-1 basis-0 cursor-grab items-center gap-2 overflow-hidden border-r border-edge px-2.5 py-1.5 text-sm touch-none active:cursor-grabbing {tabsState.activeId ===
      tab.sessionId
        ? `bg-panel text-text ${activeTabStrip(prodTabIds.has(tab.sessionId), 2)}`
        : shownId === tab.sessionId
          ? 'bg-panel text-text'
          : 'text-muted hover:bg-edge'} {fileDrags.overSession === tab.sessionId
        ? 'ring-1 ring-inset ring-accent'
        : ''}"
      data-file-over={fileDrags.overSession === tab.sessionId || undefined}
      title={tab.attach ? undefined : localizedStatus(tab.status)}
      use:tooltip={attachTooltip(tab)}
    >
      <!-- Status / recording / broadcast dots grouped tightly together. -->
      <span class="flex shrink-0 items-center gap-0.5">
        <span class="h-2 w-2 rounded-full {dotClass(tab.status)}"></span>
        {#if recordingState[tab.sessionId]}
          {#if recordingPaused[tab.sessionId]}
            <Icon
              name="pause"
              size={12}
              class="text-ok"
              title={t("recordings.paused")}
            />
          {:else}
            <span
              class="h-2 w-2 animate-pulse rounded-full bg-danger"
              use:tooltip={t("recordings.recording")}
              aria-label={t("recordings.recording")}
            ></span>
          {/if}
        {/if}
        <!-- Broadcast membership indicator: a blue dot on every tab that
             belongs to the group — shown regardless of which tab is active,
             so the group stays visible while viewing a non-member tab. -->
        {#if isBroadcastMember(tab.sessionId)}
          <span
            data-broadcast-member
            class="h-2 w-2 rounded-full bg-accent"
            use:tooltip={t("broadcast.memberDot")}
            aria-label={t("broadcast.memberDot")}
          ></span>
        {/if}
      </span>
      {#if tab.attach}
        <!-- Container/pod tab: its mark, the target's name, the host muted.
             The host yields its width first — the name is what tells two
             container tabs of one host apart. -->
        <Icon
          name={attachIcon(tab.attach.kind)}
          size={14}
          class="shrink-0 {isLive(tab.status) ? 'text-accent' : 'text-muted'}"
        />
        <span class="flex min-w-0 flex-1 items-baseline gap-1">
          <span class="min-w-0 truncate">{tab.attach.name}</span>
          <span class="min-w-0 truncate text-muted">· {tabAlias(tab)}</span>
        </span>
      {:else}
        {@const user = tabLoginUser(tab)}
        <span class="min-w-0 flex-1 truncate" data-testid="tab-title"
          >{#if user}<span class="font-mono text-accent">{user}@</span>{/if}{tabAlias(tab)}</span
        >
      {/if}
      {#if prodTabIds.has(tab.sessionId)}
        <span class="shrink-0 rounded bg-bad/15 px-1 text-caption text-bad">prod</span>
      {/if}
      <button
        data-close
        class="shrink-0 rounded p-0.5 text-muted hover:text-danger"
        aria-label={t("tab.close")}
        onclick={(e) => {
          e.stopPropagation();
          requestCloseTab(tab.sessionId);
        }}
      >
        <Icon name="close" size={12} />
      </button>
    </div>
  {/each}
  <!-- Open a local-shell terminal tab (same "+" as the top bar) — in this pane.
       A mouse press has already given the pane the focus; Enter on the button has
       not, so it is given here. -->
  <button
    data-testid="new-local-terminal"
    class="flex shrink-0 items-center rounded-none px-2.5 py-1.5 text-muted hover:bg-edge hover:text-text"
    use:tooltip={t("tab.openLocalTerminal")}
    aria-label={t("tab.openLocalTerminal")}
    onclick={() => {
      if (paneId) focusPane(paneId);
      openLocalTab();
    }}
  >
    <Icon name="plus" size={14} />
  </button>
  </div>
{/snippet}


<div class="flex h-screen w-screen flex-col">
  <!-- Signature-theme depth: a subtle full-window overlay above all content,
       below modals — unifies terminal + chrome without touching the renderer. -->
  <ThemeOverlay />
  <!-- Idle screensaver (Phase 0.28): full-window canvas over the terminal after
       inactivity, and the NO SIGNAL takeover on an unexpected drop. Copies the
       buffer; never writes to the PTY. -->
  <IdleOverlay
    sessionId={monitoredSessionId(activeTab)}
    tabs={tabsState.list.length}
    alias={activeTab?.alias ?? ""}
    bufferText={() => termRefs[tabsState.activeId ?? ""]?.bufferText?.() ?? ""}
    outputTick={idleOutputTick}
    noSignal={noSignalSession !== null}
    prod={!!activeTab && prodTabIds.has(activeTab.sessionId)}
    targetEl={terminalArea ?? mainArea ?? null}
    onnosignaldismiss={() => (noSignalSession = null)}
  />
  {#if showWindowChrome}
    <TitleBar
      onChangelog={() => { helpTab = "changelog"; showHelp = true; }}
      onUpdates={() => { helpTab = "updates"; showHelp = true; }}
      onSettings={() => openSettings()}
      onMonitoring={() => openMonitoring()}
      onAbout={() => {
        helpTab = "about";
        showHelp = true;
      }}
      onHelp={() => {
        helpTab = "help";
        showHelp = true;
      }}
      onManual={() => {
        helpTab = "manual";
        showHelp = true;
      }}
    />
  {/if}
  <TopBar
    title={topTitle}
    subtitle={topSubtitle}
    connected={sessionActions.connected}
    canRecord={sessionActions.canRecord}
    recording={sessionActions.recording}
    onToggleRecording={() => runSessionAction("record")}
    onOpenRecordings={() => runSessionAction("recordings")}
    onOpenMonitoring={() => runSessionAction("monitoring")}
    onOpenSettings={() => openSettings("servertools")}
    onOpenJournalSettings={() => openSettings("journal")}
    onOpenUtilities={(utility) => openUtilities(utility ?? null)}
    commands={paletteCommands}
    canBroadcast={sessionActions.canBroadcast}
    broadcastActive={sessionActions.broadcastActive}
    onToggleBroadcast={() => runSessionAction("broadcast")}
    showNotes={sessionActions.notesFor !== null}
    hasNotes={hasNotes(notesServerTarget?.notes)}
    onOpenNotes={() => runSessionAction("notes")}
  />

  <div class="flex min-h-0 flex-1">
    <Dock
      side="left"
      sessionId={dockSessionId}
      sessions={dockSessions}
      caption={dockCaption}
      sessionKind={activeTab?.kind ?? "ssh"}
      connection={dockConn}
      unavailable={dockUnavailable}
      stripHeight={tabBarHeight}
      panel={dockPanel}
    />

    <!-- Right: tabbed terminals -->
    <main bind:this={mainArea} class="flex min-w-0 flex-1 flex-col bg-panel">
      <!-- The single tab strip: there while the centre is one pane, so the
           local-terminal "+" is reachable even with no open sessions. Split,
           each pane carries its own strip inside the area below. -->
      {#if !paneStrips}
        <div
          bind:offsetHeight={flatBarHeight}
          role="tablist"
          tabindex={-1}
          class="flex min-h-8 min-w-0 select-none items-stretch border-b border-edge bg-panel-alt"
        >
          {@render stripTabs(
            tabsOf(
              incoming.tab
                ? previewIncoming(center, paneList[0].id, INCOMING_TAB, incoming.over)
                : previewTabs(center, paneList[0].id, tabDrag.tab, tabDrag.over),
            ),
            tabsOf(paneList[0].tabs),
            null,
            paneList[0].id,
            null,
          )}
        </div>
      {/if}

      <div class="flex min-h-0 flex-1">
        {#if tabsState.list.length > 0}
          <div class="flex min-h-0 min-w-0 flex-1 flex-col">
            {#if bcOn}
              <!-- Broadcast toolbar: group size, the grid of members and the
                   way back from it, quick actions, exit. The two layout buttons
                   are commands of the centre's layout (v1.9), not modes of a view
                   of its own. -->
              <div class="flex shrink-0 items-center gap-2 border-b border-edge bg-panel-alt px-2 py-1 text-xs">
                <Icon name="broadcast" size={14} class="text-accent" />
                <span class="font-medium text-text">{t("broadcast.title")}</span>
                <span class="text-muted">{t("broadcast.targetCount", { count: bcTargets.length })}</span>
                <div class="mx-1 flex items-center gap-0.5 rounded bg-panel p-0.5">
                  <button
                    class="rounded p-1 text-muted enabled:hover:text-text disabled:opacity-40"
                    data-testid="broadcast-grid"
                    disabled={bcMemberTabs.length < 2}
                    onclick={() => tileSessions(bcMemberTabs.map((tab) => tab.sessionId))}
                    use:tooltip={t("broadcast.layoutGrid")}
                    aria-label={t("broadcast.layoutGrid")}
                  >
                    <Icon name="layoutGrid" size={14} />
                  </button>
                  <button
                    class="rounded p-1 text-muted enabled:hover:text-text disabled:opacity-40"
                    data-testid="broadcast-ungrid"
                    disabled={!isSplit && !tabsState.tiled}
                    onclick={untilePanes}
                    use:tooltip={t(tabsState.tiled ? "broadcast.layoutBack" : "broadcast.layoutFocus")}
                    aria-label={t(tabsState.tiled ? "broadcast.layoutBack" : "broadcast.layoutFocus")}
                  >
                    <Icon name="layoutFocus" size={14} />
                  </button>
                </div>
                {#if tabsState.tiled && bcGrid}
                  {@const grid = bcGrid}
                  <!-- Not every member fits: the grid is turned page by page (v1.35). -->
                  <div class="flex items-center gap-0.5 text-muted" data-testid="broadcast-grid-pages">
                    <button
                      class="rounded p-1 enabled:hover:text-text disabled:opacity-40"
                      disabled={grid.page === 0}
                      onclick={() => tileSessions(bcMemberTabs.map((tab) => tab.sessionId), grid.page - 1)}
                      use:tooltip={t("broadcast.gridPrev")}
                      aria-label={t("broadcast.gridPrev")}
                    >
                      <Icon name="chevronLeft" size={14} />
                    </button>
                    <span class="tabular-nums">{t("broadcast.gridRange", { from: grid.from, to: grid.to, total: grid.total })}</span>
                    <button
                      class="rounded p-1 enabled:hover:text-text disabled:opacity-40"
                      disabled={grid.page >= grid.pages - 1}
                      onclick={() => tileSessions(bcMemberTabs.map((tab) => tab.sessionId), grid.page + 1)}
                      use:tooltip={t("broadcast.gridNext")}
                      aria-label={t("broadcast.gridNext")}
                    >
                      <Icon name="chevronRight" size={14} />
                    </button>
                  </div>
                {/if}
                <button
                  class="flex items-center rounded p-1 text-muted hover:bg-edge hover:text-text"
                  onclick={addAllConnected}
                  use:tooltip={t("broadcast.addAllConnected")}
                  aria-label={t("broadcast.addAllConnected")}
                >
                  <Icon name="plus" size={14} />
                </button>
                <button
                  class="flex items-center rounded p-1 text-muted hover:bg-edge hover:text-danger"
                  onclick={clearBroadcastMembers}
                  use:tooltip={t("broadcast.clear")}
                  aria-label={t("broadcast.clear")}
                >
                  <Icon name="trash" size={14} />
                </button>
                <div class="flex-1"></div>
                <button
                  class="flex items-center rounded p-1 text-muted hover:bg-edge hover:text-text"
                  onclick={() => {
                    if (tabsState.activeId) removeBroadcastMember(tabsState.activeId);
                    void recFlow.syncBatchRecording();
                  }}
                  use:tooltip={t("broadcast.exit")}
                  aria-label={t("broadcast.exit")}
                >
                  <Icon name="minus" size={14} />
                </button>
              </div>
            {/if}
            <div class="flex min-h-0 min-w-0 flex-1">
            <div
              bind:this={terminalArea}
              bind:clientWidth={bcAreaWidth}
              bind:clientHeight={areaHeight}
              class="relative min-h-0 min-w-0 flex-1"
            >
            {#if paneStrips}
              <!-- The panes: each is its tab strip. The terminals are NOT inside
                   them: they follow in one flat list and are placed over the pane
                   that holds them, under its strip. -->
              {#each paneList as pane (pane.id)}
                <div
                  data-pane={pane.id}
                  data-testid="pane"
                  data-focused={pane.id === center.focus || undefined}
                  class="absolute flex flex-col"
                  style={rectStyle(placement.panes[pane.id], areaBounds)}
                  onpointerdowncapture={() => focusPane(pane.id)}
                >
                  <div
                    role="tablist"
                    tabindex={-1}
                    style="height: {tabBarHeight}px"
                    class="flex min-w-0 shrink-0 select-none items-stretch border-b border-edge bg-panel-alt"
                  >
                    {@render stripTabs(
                      tabsOf(
                        incoming.tab
                          ? previewIncoming(center, pane.id, INCOMING_TAB, incoming.over)
                          : previewTabs(center, pane.id, tabDrag.tab, tabDrag.over),
                      ),
                      tabsOf(pane.tabs),
                      pane.active,
                      pane.id,
                      pane.id,
                    )}
                    {#if tabsState.tiled && pane.active}
                      <!-- In the grid, where each pane is connected (v1.35): the tab says
                           its name, not which server the next command reaches. -->
                      <span
                        class="max-w-[45%] shrink-0 self-center truncate px-2 font-mono text-caption text-muted"
                        data-testid="pane-address"
                      >
                        {tabAddress(tabsState.list.find((tab) => tab.sessionId === pane.active))}
                      </span>
                    {/if}
                  </div>
                </div>
              {/each}
              {#each placement.dividers as divider (divider.split)}
                <SplitDivider
                  {divider}
                  bounds={areaBounds}
                  onratio={(ratio) => setSplitRatio(divider.split, ratio)}
                />
              {/each}
            {/if}
            {#each tabsState.list as tab (tab.sessionId)}
              {@const bcSrv = servers.find((s) => s.id === tab.serverId)}
              {@const bar = sessionBarParts({
                connected: tab.status.startsWith("Connected"),
                smartLogs: settings.smartLogs.enabled,
                structured: !!termStructured[tab.sessionId],
                ai: aiOn && bcSrv?.noAi !== true,
                inlineAi: (settings.ai.inlineComplete === "ai" || settings.ai.inlineComplete === "both") && bcSrv?.noAi !== true,
              })}
              {@const ws = getWorkspace(tab.sessionId)}
              {@const views = ws.layout}
              {@const hasFiles = ws.editors.length > 0}
              {@const vb = sessionBounds(tab.sessionId)}
              {@const vp = layoutRects(views.root, vb)}
              {@const termZone = paneOf(views, TERMINAL_VIEW)}
              {@const prod = prodTabIds.has(tab.sessionId)}
              <!-- One connection, placed over its pane: its terminal and the
                   files open through it, in zones of its own (v1.11, ADR 0024).
                   A click or a keystroke inside gives that pane the focus. -->
              <!-- svelte-ignore a11y_no_static_element_interactions -->
              <div
                data-pane-body={tabPane[tab.sessionId]}
                data-views-of={tab.sessionId}
                class="absolute {shownIds.has(tab.sessionId) ? '' : 'invisible'}"
                style={rectStyle(placement.panes[tabPane[tab.sessionId]], areaBounds, stripInset)}
                onpointerdowncapture={() => focusPane(tabPane[tab.sessionId])}
                onfocusin={() => focusPane(tabPane[tab.sessionId])}
              >
                {#if hasFiles}
                  <!-- Each zone's strip of views: the terminal and the files that
                       stand in it. There is none while the connection has no
                       file open — a terminal alone needs no strip. The top line
                       marks the view in focus only, as on the tabs above.
                       A view is dragged like a session's tab above: along its
                       strip, into another zone's, or onto a zone's body. While
                       one is in the air the strips draw the order the drop would
                       give — the layout itself changes on release. -->
                  {#each panes(views) as zone (zone.id)}
                    {@const shownView = zone.active}
                    <div
                      class="absolute z-10 flex select-none items-stretch border-b border-edge bg-panel-alt text-xs"
                      style={stripStyle(vp.panes[zone.id], vb, VIEW_STRIP)}
                      data-testid="view-strip"
                      data-viewstrip={zone.id}
                    >
                      <div
                        class="flex min-w-0 flex-1 items-stretch overflow-x-auto"
                        role="tablist"
                        aria-label={t("views.strip")}
                      >
                        {#each viewDrag.session === tab.sessionId ? previewTabs(views, zone.id, viewDrag.view, viewDrag.over) : zone.tabs as view (view)}
                          {@const ed = ws.editors.find((e) => e.id === view)}
                          {@const shown = shownView === view}
                          <!-- svelte-ignore a11y_no_static_element_interactions -->
                          <div
                            animate:glide={motion()}
                            class="group flex shrink-0 cursor-grab touch-none items-center border-r border-edge active:cursor-grabbing {shown &&
                            views.focus === zone.id
                              ? `bg-panel text-text ${activeTabStrip(prod, 1)}`
                              : shown
                                ? 'bg-panel text-text'
                                : 'text-muted hover:bg-edge'}"
                            data-view={view}
                            onpointerdown={(e) => viewPointerDown(e, tab.sessionId, view)}
                            oncontextmenu={(e) => openViewMenu(e, tab.sessionId, view)}
                          >
                            {#if view === TERMINAL_VIEW}
                              <button
                                role="tab"
                                aria-selected={shown}
                                class="flex cursor-[inherit] items-center gap-1.5 px-3 py-1"
                                onclick={() => viewClick(tab.sessionId, view)}
                              >
                                <Icon name="terminal" size={13} />
                                {t("workspace.terminal")}
                              </button>
                            {:else if ed}
                              <!-- Two files of one name: the folder that tells them apart (v1.35). -->
                              {@const hint = pathHints(ws.editors.map((e) => e.path))[ws.editors.indexOf(ed)]}
                              <button
                                role="tab"
                                aria-selected={shown}
                                class="flex cursor-[inherit] items-center gap-1.5 py-1 pl-2"
                                title={ed.path}
                                onclick={() => viewClick(tab.sessionId, view)}
                              >
                                <Icon name={ed.db ? dbViewIcon(ed.db.view) : "file"} size={13} />
                                <span class="max-w-32 truncate">{ed.name}</span>
                                {#if hint}
                                  <span class="max-w-28 truncate text-meta text-muted" data-testid="doc-hint">{hint}</span>
                                {/if}
                                {#if isDirty(ed)}
                                  <span
                                    class="h-1.5 w-1.5 rounded-full bg-accent"
                                    data-testid="doc-unsaved"
                                    use:tooltip={t("editor.unsaved")}
                                  ></span>
                                {/if}
                              </button>
                              <button
                                data-close
                                class="rounded px-1.5 py-1 opacity-60 hover:text-danger hover:opacity-100"
                                aria-label={t("common.close")}
                                onclick={() => editors.requestClose(tab.sessionId, ed)}
                              >
                                <Icon name="close" size={12} />
                              </button>
                            {/if}
                          </div>
                        {/each}
                      </div>
                      {#if shownView === TERMINAL_VIEW}
                        {#if sessionToolsInline(bar, vp.panes[zone.id]?.w ?? 0, uiPx(100) / 100)}
                          {@render sessionTools(tab, bar)}
                        {:else if showSessionBar(bar)}
                          <!-- A zone too narrow for the views and the tools both: the
                               tools give way to one «⋯» that holds them (v1.35). -->
                          <button
                            class="flex shrink-0 items-center rounded px-1.5 text-muted hover:bg-edge hover:text-text"
                            data-testid="session-tools-more"
                            use:tooltip={t("sessionBar.more")}
                            aria-label={t("sessionBar.more")}
                            aria-haspopup="menu"
                            onclick={(e) => openSessionToolsMenu(e, tab, bar)}
                          >
                            <Icon name="dots" size={14} strokeWidth={3} />
                          </button>
                        {/if}
                      {/if}
                    </div>
                  {/each}
                  {#each vp.dividers as divider (divider.split)}
                    <SplitDivider
                      {divider}
                      bounds={vb}
                      onratio={(ratio) => setSessionZoneRatio(tab.sessionId, divider.split, ratio)}
                    />
                  {/each}
                {/if}
                <!-- The terminal, over the zone that holds it. -->
                <div
                  class="absolute flex flex-col {terminalShown(views) ? '' : 'invisible'}"
                  style={rectStyle(termZone ? vp.panes[termZone.id] : undefined, vb, hasFiles ? VIEW_STRIP : 0)}
                  data-testid="terminal-body"
                  data-zone-body={termZone?.id}
                  onpointerdowncapture={() => termZone && focusSessionZone(tab.sessionId, termZone.id)}
                  onfocusin={() => termZone && focusSessionZone(tab.sessionId, termZone.id)}
                >
                {#if !hasFiles && showSessionBar(bar)}
                  <!-- The terminal's own bar: its tools, at its right end. They
                       used to float over the terminal and covered full-screen
                       programs' first row (nano's title line). While the
                       connection has files open they stand in the strip of the
                       zone that shows the terminal instead. -->
                  <div
                    class="flex shrink-0 items-stretch border-b border-edge bg-panel-alt text-xs"
                    data-testid="session-bar"
                  >
                    <div class="min-w-0 flex-1"></div>
                    {@render sessionTools(tab, bar)}
                  </div>
                {/if}
                <div class="relative min-h-0 flex-1 p-1">
                <div class="absolute inset-0">
                {#if tab.waiting}
                  <!-- A tab of the previous launch whose session is not open
                       (ADR 0019): its place says so and holds the one button
                       that opens it. Nothing is connected to until it is used. -->
                  {@const wait = waitView(tab.waiting, tab)}
                  <div class="absolute inset-0 z-20 bg-panel" data-testid="tab-waiting">
                    <EmptyState icon={wait.icon} title={tabTitle(tab)} hint={t(wait.hint)}>
                      {#if wait.action}
                        <button
                          class="rounded bg-accent px-3 py-1 text-sm text-panel-alt hover:bg-accent-hover"
                          data-testid="tab-wake"
                          onclick={() => restoreFlow.wake(tab.sessionId)}
                        >
                          {t(wait.action)}
                        </button>
                      {/if}
                    </EmptyState>
                  </div>
                {:else if tab.attach && tab.status.startsWith("Disconnected")}
                  <!-- The container session ended (`exit`, or the container
                       stopped): the tab's shell ended with it, so its output stays
                       and the one way on is back into the same target. -->
                  <div
                    class="absolute inset-x-0 top-0 z-10 flex items-center justify-center gap-3 border-b border-edge bg-panel-alt/95 px-3 py-1.5 text-xs"
                    data-testid="attach-ended"
                  >
                    <span class="text-muted">
                      {t(tab.attach.kind === "pod" ? "tab.attachPodEnded" : "tab.attachEnded", {
                        name: tab.attach.name,
                      })}
                    </span>
                    <button
                      class="rounded bg-accent px-2 py-0.5 text-panel-alt hover:bg-accent-hover"
                      onclick={() => reconnectTabStore(tab.sessionId)}
                    >
                      {t("tab.attachReenter")}
                    </button>
                  </div>
                {:else if tab.kind === "ssh" && tab.status.startsWith("Connecting")}
                  {@const srv = servers.find((s) => s.id === tab.serverId)}
                  <ConnectingOverlay
                    alias={tab.alias}
                    host={srv ? `${choiceUser(srv, tab.login) ?? srv.username}@${srv.host}:${srv.port}` : tab.alias}
                    phase={connPhase[tab.sessionId] ?? "connecting"}
                    proxy={srv?.proxy ? (srv.proxy.kind === "jump" ? "jump" : "tcp") : null}
                    via={srv?.proxy ? `${srv.proxy.host}:${srv.proxy.port}` : undefined}
                  />
                {:else if tab.kind === "ssh" && (tab.status.startsWith("Error") || tab.status.startsWith("Disconnected"))}
                  {@const srv = servers.find((s) => s.id === tab.serverId)}
                  {@const ev = sshErrorView(
                    tab.status,
                    connPhase[tab.sessionId] ?? "connecting",
                  )}
                  <ConnectingOverlay
                    failed
                    alias={tab.alias}
                    host={srv ? `${choiceUser(srv, tab.login) ?? srv.username}@${srv.host}:${srv.port}` : tab.alias}
                    phase={ev.phase}
                    title={t(ev.titleKey)}
                    detail={ev.detailKey ? t(ev.detailKey, ev.detailVars) : ev.detailText}
                    showSteps={ev.showSteps}
                    proxy={srv?.proxy ? (srv.proxy.kind === "jump" ? "jump" : "tcp") : null}
                    via={srv?.proxy ? `${srv.proxy.host}:${srv.proxy.port}` : undefined}
                  >
                    {#if ev.action === "reauth" || ev.action === "pickLogin"}
                      {#if ev.action === "reauth"}
                        <button
                          class="flex items-center gap-1.5 rounded bg-accent px-3 py-1 text-xs font-medium text-panel-alt hover:bg-accent-hover"
                          onclick={() => reauth(tab.sessionId)}
                        >
                          {t("connecting.retryAuth")}
                        </button>
                      {/if}
                      {#if srv}
                        <!-- Another login of the server, for this tab (ADR 0074). -->
                        <button
                          class="flex items-center gap-1.5 rounded border border-edge px-3 py-1 text-xs text-text hover:bg-edge"
                          data-testid="connect-other-login"
                          onclick={() => (loginAsk = { server: srv, forTab: tab.sessionId })}
                        >
                          <Icon name="users" size={13} />{t("logins.otherLogin")}
                        </button>
                      {/if}
                    {:else}
                      <button
                        class="flex items-center gap-1.5 rounded bg-accent px-3 py-1 text-xs font-medium text-panel-alt hover:bg-accent-hover"
                        onclick={() => reconnectTabStore(tab.sessionId)}
                      >
                        <Icon name="refresh" size={14} />
                        {t("common.reconnect")}
                      </button>
                    {/if}
                  </ConnectingOverlay>
                {:else if tab.status.startsWith("Disconnected") || tab.status.startsWith("Error")}
                  <!-- Local shells: keep the lightweight top banner. -->
                  <div
                    class="absolute inset-x-0 top-0 z-10 flex items-center justify-center gap-3 border-b border-edge bg-panel-alt/95 px-3 py-1.5 text-xs"
                  >
                    <span class="text-muted">{localizedStatus(tab.status)}</span>
                    <button
                      class="rounded bg-accent px-2 py-0.5 text-panel-alt hover:bg-accent-hover"
                      onclick={() => reconnectTabStore(tab.sessionId)}
                    >
                      {t("common.reconnect")}
                    </button>
                  </div>
                {/if}
                {#key tab.gen}
                  <TerminalView
                    bind:this={termRefs[tab.sessionId]}
                    sessionId={tab.sessionId}
                    serverId={tab.serverId}
                    login={tab.login}
                    secret={tab.secret}
                    remember={tab.remember}
                    local={tab.kind === "local"}
                    pasteShell={tab.attach ? "posix" : (localShellKind[tab.sessionId] ?? "posix")}
                    tint={prodTabIds.has(tab.sessionId) ? settings.prodTint : null}
                    focusOnConnect={tabsState.activeId === tab.sessionId && terminalFocused(views)}
                    adopt={tab.adopt ?? null}
                    replay={tab.replay ?? null}
                    startDir={tab.kind === "local" ? (tab.startDir ?? null) : null}
                    shellCwd={terminalCwd[tab.sessionId] ?? null}
                    waiting={!!tab.waiting}
                    onadopted={() => {
                      clearAdopt(tab.sessionId);
                      windowHasHadTab = true;
                    }}
                    onadoptfailed={() => windows.adoptFailed(tab.sessionId)}
                    onresize={(cols, rows) => (termDims[tab.sessionId] = { cols, rows })}
                    onactivity={() => recFlow.activity(tab.sessionId)}
                    onoutput={() => {
                      idleOutputTick++;
                      restoreFlow.printed(tab.sessionId);
                    }}
                    oncwd={(path) => {
                      terminalCwd[tab.sessionId] = path;
                      restoreFlow.shellAt(tab.sessionId, path);
                    }}
                    onExplain={aiOn && servers.find((s) => s.id === tab.serverId)?.noAi !== true
                      ? (sel) => explainWithAi(tab.sessionId, sel)
                      : undefined}
                    prod={prodTabIds.has(tab.sessionId)}
                    noAi={servers.find((s) => s.id === tab.serverId)?.noAi === true}
                    onAskInline={aiOn && servers.find((s) => s.id === tab.serverId)?.noAi !== true
                      ? () => openQuickAsk(tab.sessionId)
                      : undefined}
                    onselection={(lines) => (termSelection[tab.sessionId] = lines)}
                    onlocalshell={(kind) => (localShellKind[tab.sessionId] = kind)}
                    onviewmode={(on) => (termStructured[tab.sessionId] = on)}
                    onfilelink={fileLinksAllowed(tab)
                      ? (target) => fileLinks.clicked(tab.sessionId, target)
                      : undefined}
                    filelinkDirs={!isPanelHidden("files")}
                    onscreen={(screen) => (termScreen[tab.sessionId] = screen)}
                    onkeys={bcOn && bcFlow.mode === "keys" && tabsState.activeId === tab.sessionId
                      ? (data) => bcFlow.keys(tab.sessionId, data)
                      : undefined}
                    ongrouphistory={bcOn && isBroadcastMember(tab.sessionId)
                      ? () => {
                          broadcastBar?.focusLine?.();
                          void bcFlow.openHistory();
                        }
                      : undefined}
                    onphase={(p) => (connPhase[tab.sessionId] = p)}
                    onauthprompt={(req) => setAuthPrompt(tab.sessionId, req)}
                    onstatus={(st, d) => {
                      setTabStatus(tab.sessionId, st, d);
                      // The login finished either way — no question can still be open.
                      if (st !== "connecting") clearAuthPrompt(tab.sessionId);
                      if (st === "connecting") connPhase[tab.sessionId] = "connecting";
                      if (st === "connected") {
                        idleWasConnected.add(tab.sessionId);
                        // What it brought from the previous launch: its files are read now.
                        restoreFlow.connected(tab.sessionId);
                      }
                      // A container/pod tab enters its target on EVERY connect (so
                      // "Enter again" is a plain reconnect); a one-shot command once.
                      const attach = findTab(tab.sessionId)?.attach;
                      // Read before the pending command is consumed below.
                      const runs = { attach: !!attach, pendingCommand: !!pendingCommand[tab.sessionId] };
                      if (st === "connected" && (attach || pendingCommand[tab.sessionId])) {
                        const argv = attach ? attach.argv : pendingCommand[tab.sessionId];
                        delete pendingCommand[tab.sessionId];
                        // SSH is always POSIX; a local tab reported its shell before
                        // it spawned (cmd.exe needs double quotes, not `'…'`).
                        const shell =
                          tab.kind === "local" ? (localShellKind[tab.sessionId] ?? "posix") : "posix";
                        const cmd = attach
                          ? renderSessionCommand(argv, shell)
                          : renderArgv(argv, shell);
                        if (!cmd) {
                          notifyError(t("page.commandUnquotable"), { source: "terminal", sessionId: tab.sessionId });
                        } else {
                          // Small delay so the login shell prompt is ready first.
                          setTimeout(() => {
                            void writeToTerminal(
                              tab.sessionId,
                              new TextEncoder().encode(submitLine(cmd)),
                            ).catch(writtenByCall);
                          }, LOGIN_PROMPT_DELAY_MS);
                        }
                      }
                      if (st === "connecting" && noSignalSession === tab.sessionId)
                        noSignalSession = null;
                      if (st === "closed") {
                        recFlow.finalizeOnClose(tab.sessionId);
                        pathSync.closed(tab.sessionId);
                        // Unexpected drop of a connected session (tab survives) →
                        // NO SIGNAL, unless auto-reconnect will bring it back.
                        const was = idleWasConnected.delete(tab.sessionId);
                        // A container tab closing is its session ending (`exit`),
                        // not a drop: no NO SIGNAL, no auto-reconnect back inside.
                        if (
                          findTab(tab.sessionId) &&
                          !attach &&
                          !settings.autoReconnect &&
                          tab.kind === "ssh" &&
                          showNoSignal({ userInitiated: false, wasConnected: was })
                        ) {
                          noSignalSession = tab.sessionId;
                        }
                      }
                      if (st === "connected") recFlow.maybeAutoRecord(tab);
                      if (st === "connected") pathSync.connected(tab, runs);
                      // Auth failures keep the tab and show the error overlay (the
                      // user re-enters the secret via its button). A drop — and an
                      // attempt of its own that failed — is the reconnect flow's: a
                      // growing pause, a limited count, the journal told quietly. A
                      // container tab's end is its session ending, not a drop.
                      if (tab.kind === "ssh" && !attach) reconnectFlow.status(tab.sessionId, st, d);
                    }}
                  />
                {/key}
                {#if quickAsk?.sessionId === tab.sessionId}
                  {@const srv = servers.find((s) => s.id === tab.serverId)}
                  <!-- The quick-ask overlay: over this terminal, not in a dock.
                       It is the same per-session chat — the dock continues it. -->
                  <AiQuickAsk
                    open
                    sessionId={tab.sessionId}
                    title={tab.alias}
                    getContext={() => gatherAiContext(tab.sessionId)}
                    chatPromptId={srv?.chatPromptId ?? null}
                    serverExecMode={srv?.execMode ?? null}
                    prod={isProdServer(srv)}
                    noAi={srv?.noAi === true}
                    isLocal={tab.kind === "local"}
                    promptVars={aiPromptVarsFor(tab)}
                    selectionLines={termSelection[tab.sessionId] ?? 0}
                    hasRecording={!!recordingState[tab.sessionId]}
                    onclose={closeQuickAsk}
                    onOpenDock={() => {
                      revealPanel("ai");
                      quickAsk = null;
                    }}
                    onInsert={(block) => insertAiCommand(tab.sessionId, block)}
                  />
                {/if}
                </div>
                </div>
                </div>
                <!-- The connection's files: one flat keyed list, each placed over
                     the zone that holds it — moving a file to another zone changes
                     a rectangle, never the component, so its editor keeps its undo
                     history and its place. Outside `{#key tab.gen}`: a reconnect
                     makes a new terminal, not new editors. -->
                {#each ws.editors as ed (ed.id)}
                  {@const zone = paneOf(views, ed.id)}
                  <div
                    class="absolute flex flex-col {zone?.active === ed.id ? '' : 'invisible'}"
                    style={rectStyle(zone ? vp.panes[zone.id] : undefined, vb, VIEW_STRIP)}
                    data-testid="doc-body"
                    data-doc={ed.id}
                    data-zone-body={zone?.id}
                    onpointerdowncapture={() => zone && focusSessionZone(tab.sessionId, zone.id)}
                    onfocusin={() => zone && focusSessionZone(tab.sessionId, zone.id)}
                  >
                    <!-- Clipped to its zone: the editor's own bar does not wrap,
                         and in a narrow zone it would run into the next one. -->
                    <div class="relative min-h-0 flex-1 overflow-hidden p-1">
                      <div class="absolute inset-0">
                        {#if ed.loadError}
                          <div class="p-4 text-sm text-danger">{ed.loadError}</div>
                        {:else if ed.awaiting}
                          <!-- A file of the previous launch: read once the connection is open. -->
                          <div class="p-4 text-sm text-muted" data-testid="doc-awaiting">{t("editor.awaiting")}</div>
                        {:else if ed.loading}
                          <div class="p-4 text-sm text-muted">{t("editor.loading")}</div>
                        {:else if ed.project}
                          <!-- An Ansible or Terraform project of the connection (ADR 0071): no text of its own. -->
                          {@const projServer = tab.kind === "ssh" ? (servers.find((s) => s.id === tab.serverId) ?? null) : null}
                          <ProjectView
                            sessionId={tab.sessionId}
                            local={ed.source === "local"}
                            doc={ed}
                            {servers}
                            shell={tab.kind === "local" ? (localShellKind[tab.sessionId] ?? "posix") : "posix"}
                            serverId={tab.kind === "ssh" ? tab.serverId : null}
                            prod={isProdServer(projServer)}
                            onTypeLine={(line) => typeLine(tab.sessionId, line)}
                            onTypeArgv={(argv) => typeInTerminal(tab.sessionId, argv)}
                            onShowTerminal={() => showSessionView(tab.sessionId, TERMINAL_VIEW)}
                            onOpenFile={(path) =>
                              ed.project?.library
                                ? void editRecipe(path)
                                : ed.source === "sftp"
                                  ? void editors.openFile(tab.sessionId, path, path.split("/").pop() ?? path)
                                  : void editors.openLocal(tab.sessionId, path)}
                            onAsk={aiOn ? (ctx) => askAiAboutScenario(tab.sessionId, ctx) : undefined}
                            onMoveTo={ed.project.library
                              ? (serverId) => {
                                  settings.playbookNode = serverId;
                                  void openLibraryPlaybook(ed.path, serverId, "check");
                                }
                              : undefined}
                          />
                        {:else if ed.db}
                          <!-- A database of the connection (ADR 0080): its console or its activity, no file. -->
                          {@const dbProfile = profilesOf(ed.db.place, servers).find((x) => x.id === ed.db?.dbId) ?? null}
                          {@const dbServer = ed.db.place === null ? t("db.here") : (servers.find((x) => x.id === ed.db?.place)?.alias ?? "")}
                          {#if ed.db.view === "console"}
                            <DbConsole
                              sessionId={tab.sessionId}
                              doc={ed}
                              profile={dbProfile}
                              serverName={dbServer}
                              onTerminal={(argv) => {
                                if (!terminalShown(getWorkspace(tab.sessionId).layout)) showSessionView(tab.sessionId, TERMINAL_VIEW);
                                typeInTerminal(tab.sessionId, argv);
                              }}
                              onAsk={aiOn ? (context) => askAiAboutResource(tab.sessionId, context, "db") : undefined}
                            />
                          {:else if ed.db.view === "table"}
                            <DbTableView
                              doc={ed}
                              profile={dbProfile}
                              serverName={dbServer}
                              onopen={(ref, where) => dbProfile && void openDbTable(tab.sessionId, dbProfile, ref, "data", where)}
                              onconsole={(sql) => dbProfile && void dbSqlToConsole(tab.sessionId, dbProfile, `${sql};`)}
                            />
                          {:else if ed.db.view === "key"}
                            <DbKeyView
                              doc={ed}
                              profile={dbProfile}
                              serverName={dbServer}
                              onrename={(name) => ed.db?.key && renameDbKeyDoc(tab.sessionId, ed.id, `${name} · ${dbProfile ? profileTitle(dbProfile) : ""}`.trim(), { db: ed.db.key.db, name })}
                            />
                          {:else if ed.db.kind === "redis"}
                            <!-- A Redis server's overview (ADR 0100): the same document kind, its own view. -->
                            <DbRedisOverview docId={ed.id} visible={zone?.active === ed.id && tabsState.activeId === tab.sessionId} profile={dbProfile} serverName={dbServer} />
                          {:else}
                            <DbActivityView sessionId={tab.sessionId} docId={ed.id} visible={zone?.active === ed.id && tabsState.activeId === tab.sessionId} profile={dbProfile} serverName={dbServer} />
                          {/if}
                        {:else if ed.pipelines}
                          <!-- The map of a group of pipelines (ADR 0068): no text of its own. -->
                          <PipelinesTab
                            sessionId={tab.sessionId}
                            doc={ed}
                            onOpenFile={(path, line) =>
                              ed.source === "sftp"
                                ? void editors.openFile(tab.sessionId, path, path.split("/").pop() ?? path, { gotoLine: line })
                                : void editors.openLocal(tab.sessionId, path, { gotoLine: line })}
                          />
                        {:else}
                          <EditorTab
                            sessionId={tab.sessionId}
                            doc={ed}
                            onOpenFileAt={(path, line) =>
                              ed.source === "sftp"
                                ? void editors.openFile(tab.sessionId, path, path.split("/").pop() ?? path, { gotoLine: line })
                                : void editors.openLocal(tab.sessionId, path, { gotoLine: line })}
                            saving={editors.savingId === ed.id}
                            onsave={() => editors.save(tab.sessionId, ed)}
                            onCheckSudo={() => editors.askSudo(tab.sessionId, ed, "check")}
                            onSaveWithSudo={() => editors.askSudo(tab.sessionId, ed, "save")}
                            onSaveCopy={() => void editors.saveCopy(ed)}
                            openAs={ed.source === "sftp" ? otherLoginsOf(tab) : []}
                            onOpenAs={(loginId) => openAsLogin(tab.sessionId, ed, loginId)}
                            onDismissSaveIssue={() => setEditorSaveIssue(tab.sessionId, ed.id, "none")}
                            onLintMissing={offerLintInstall}
                            groupServers={ed.source === "sftp" ? edFlow.servers(tab.sessionId) : null}
                            onGroup={() => edFlow.open(tab.sessionId, ed)}
                            onScenario={isAbsolutePath(ed.path)
                              ? (action) =>
                                  openProjectIn(tab.sessionId, action === "plan" ? "terraform" : "ansible", parentOf(ed.path), {
                                    action,
                                    playbook: baseName(ed.path),
                                  })
                              : undefined}
                            onToLibrary={!isAbsolutePath(ed.path) && ed.lang.kind === "shell" ? () => void scriptToLibrary(ed.name, ed.content) : undefined}
                            terminalHere={ed.source === "sftp" ? tab.kind === "ssh" : tab.kind === "local"}
                            hostKey={ed.source === "sftp" && tab.kind === "ssh" ? tab.serverId : "local"}
                            prod={ed.source === "sftp" && tab.kind === "ssh" && isProdServer(servers.find((s) => s.id === tab.serverId))}
                            onTerminal={(argv) => {
                              if (!terminalShown(getWorkspace(tab.sessionId).layout)) showSessionView(tab.sessionId, TERMINAL_VIEW);
                              typeInTerminal(tab.sessionId, argv);
                            }}
                          />
                        {/if}
                      </div>
                    </div>
                  </div>
                {/each}
                {#if prod}
                  <!-- Prod frame: an inert overlay ring over the whole connection
                       — its terminal and its files alike: a file of a prod server
                       is edited on prod. Never a border/padding on the terminal
                       itself — FitAddon measures that element (termfit.guard), and
                       a real border would shrink the grid. z-20 keeps it above the
                       connecting overlay and the structured log view.
                       It begins under the top row of view strips, when there is
                       one: the line that marks the view in focus runs along that
                       same top edge in the same red, and under a frame laid over
                       it nobody could tell which view that was (v1.11.3). What a
                       view shows — the file's text — is inside the frame still. -->
                  <div
                    class="pointer-events-none absolute inset-x-0 bottom-0 z-20 ring-1 ring-inset ring-bad/60"
                    style="top: {hasFiles ? VIEW_STRIP : 0}px"
                    data-testid="prod-frame"
                    aria-hidden="true"
                  ></div>
                {/if}
              </div>
            {/each}
            </div>
              {#if bcOn && bcOffScreen.length > 0}
                <!-- Members no pane shows: they receive what is sent all the
                     same, so they are named here. A click brings one on screen. -->
                <BroadcastRoster
                  rows={bcRosterRows}
                  onfocus={activateTab}
                  onremove={(id) => {
                    removeBroadcastMember(id);
                    void recFlow.syncBatchRecording();
                  }}
                />
              {/if}
            </div>
            {#if bcOn}
              <BroadcastBar
                bind:this={broadcastBar}
                disabled={bcTargets.length === 0}
                prodWarn={bcHasProd}
                mode={bcFlow.mode}
                keysTo={bcKeys.to}
                keysSkipped={bcKeys.skipped}
                keysHeld={bcKeys.held}
                recent={bcFlow.recent}
                history={bcFlow.history}
                onsend={(cmd) => bcFlow.send(cmd)}
                onmode={(mode) => bcFlow.switchMode(mode)}
                onhistory={() => void bcFlow.openHistory()}
                onhistoryclose={() => bcFlow.closeHistory()}
                onpasteall={(text) => bcFlow.openPaste(text)}
              />
            {/if}
          </div>
        {:else}
          <div class="min-h-0 min-w-0 flex-1">
            <EmptyState
              icon="server"
              title={selected ? t("page.emptyServerTitle", { alias: selected.alias }) : t("page.emptyNoSession")}
              hint={selected ? t("page.hintConnect") : t("page.hintSelect")}
            >
              {#if selected}
                <button
                  data-testid="connect"
                  class="rounded bg-green-600 px-3 py-1 text-sm font-medium text-white hover:bg-green-500"
                  onclick={startConnect}
                >
                  {t("common.connect")}
                </button>
              {/if}
            </EmptyState>
          </div>
        {/if}
        <!-- Split, there is no strip above the row: the right dock stands next to
             the panes' own strips and takes their height, like the left one. -->
        <Dock
          side="right"
          sessionId={dockSessionId}
          sessions={dockSessions}
          caption={dockCaption}
          sessionKind={activeTab?.kind ?? "ssh"}
          connection={dockConn}
          unavailable={dockUnavailable}
          stripHeight={paneStrips ? tabBarHeight : 0}
          panel={dockPanel}
        />
      </div>
    </main>
  </div>

  <!-- Bottom dock: the full width of the window, above the status bar. -->
  <Dock
    side="bottom"
    sessionId={dockSessionId}
    sessions={dockSessions}
    caption={dockCaption}
    sessionKind={activeTab?.kind ?? "ssh"}
    connection={dockConn}
    unavailable={dockUnavailable}
    panel={dockPanel}
  />

  <!-- Always reachable, including without a session or metrics. The optional
       status bar inside is not keyed by the active tab. -->
  <WorkspaceFooter sessionId={monitorConnected ? tabsState.activeId : null} onopen={openMonitoring} />
</div>

{#if tabsState.activeId}
  <MonitoringOverlay
    bind:open={showMonitoring}
    bind:section={monitoringSection}
    sessionId={tabsState.activeId}
    onInstallTool={openToolInstallByName}
    onAskAi={aiOn ? askAiAboutMetrics : undefined}
    onRunInTerminal={runFromMonitoring}
    onOpenDocker={settings.hiddenPanels.includes("docker") ? undefined : () => revealPanel("docker")}
  />
{/if}

<!-- The label following the pointer while a tool-panel tab is dragged. -->
<DockDragGhost />
<FileDragGhost bind:this={fileGhost} />

<!-- Where a dragged terminal tab would land on a pane's body: the whole pane (it
     joins the pane) or the half a new pane would take. A tint, not a change of
     layout — the terminals keep their size until the drop. -->
{#if dropZone}
  <div
    aria-hidden="true"
    data-testid="pane-drop-zone"
    class="pointer-events-none fixed z-40 border-2 border-dashed border-accent bg-accent/25"
    style="left: {dropZone.x}px; top: {dropZone.y}px; width: {dropZone.w}px; height: {dropZone.h}px"
  ></div>
{/if}

<!-- Drag ghost for a terminal tab being moved: one of this window's — or one
     held over this window from another (ADR 0018), which keeps the pointer
     while this window draws it. -->
{#if draggingTab && windows.leavesWindow}
  <!-- The tab as its strip draws it, unseen — what the floating label over the
       desktop is a copy of (v1.36): its size, colours, font at the app's scale,
       its dot, name, a container's host and the prod chip. -->
  {@const prodGhost = prodTabIds.has(draggingTab.sessionId)}
  <div
    bind:this={ghostProbe}
    aria-hidden="true"
    class="pointer-events-none invisible fixed left-0 top-0 flex max-w-48 items-center gap-2 border-t-2 bg-panel px-2.5 py-1.5 text-sm text-text {prodGhost
      ? 'border-bad'
      : 'border-accent'}"
  >
    <span data-part="dot" class="h-2 w-2 shrink-0 rounded-full {dotClass(draggingTab.status)}"></span>
    <span data-part="title" class="truncate">{draggingTab.attach ? draggingTab.attach.name : tabAlias(draggingTab)}</span>
    {#if draggingTab.attach}
      <span data-part="sub" class="truncate text-muted">· {tabAlias(draggingTab)}</span>
    {/if}
    {#if prodGhost}
      <span data-part="chip" class="shrink-0 rounded bg-bad/15 px-1 text-caption text-bad">prod</span>
    {/if}
  </div>
{/if}
{#if viewDrag.view !== null && viewDrag.session !== null}
  <!-- A view of a connection in the air (v1.11.1): its label hangs from the
       pointer and stops at the edge of the connection's area — a file cannot
       be taken out of the connection it is saved through. -->
  {@const at = confinedGhost(viewDrag.x, viewDrag.y, viewDrag.area, viewGhost)}
  {@const file = getWorkspace(viewDrag.session).editors.find((e) => e.id === viewDrag.view)}
  <div
    in:fade={motion()}
    data-testid="view-drag-ghost"
    bind:offsetWidth={viewGhost.w}
    bind:offsetHeight={viewGhost.h}
    class="pointer-events-none fixed z-50 flex max-w-48 items-center gap-1.5 rounded border border-accent bg-panel-alt px-2 py-1 text-xs opacity-90 shadow-lg"
    style="left: {at.x}px; top: {at.y}px"
  >
    <Icon name={file ? "file" : "terminal"} size={13} class="shrink-0 text-muted" />
    <span class="truncate">{file ? file.name : t("workspace.terminal")}</span>
  </div>
{/if}
{#if draggingTab && !heldOverWindow && !tabDrag.floating}
  <!-- Outside the window the label cannot follow the pointer, so it waits at the
       edge the pointer left through and says what letting go will do. Over
       another window of the app there is nothing to draw here: that window
       shows the tab under the pointer. -->
  {@const ghost = ghostPlace(tabDrag, { width: viewportWidth, height: viewportHeight })}
  <div
    in:fade={motion()}
    data-testid="tab-drag-ghost"
    class="pointer-events-none fixed z-50 flex max-w-64 items-center gap-2 rounded border border-accent bg-panel-alt px-3 py-1.5 text-sm opacity-90 shadow-lg"
    style="left: {ghost.x}px; top: {ghost.y}px"
  >
    <span class="h-2 w-2 shrink-0 rounded-full {dotClass(draggingTab.status)}"></span>
    <span class="truncate">{tabAlias(draggingTab)}</span>
    {#if tabDrag.outside && windows.canOfferDetach && !floatsOutside}
      <Icon name="popOut" size={13} class="shrink-0 text-accent" />
      <span class="min-w-0 truncate text-meta text-muted" data-testid="tab-drag-outside">
        {t("ctx.moveToWindow")}
      </span>
    {/if}
  </div>
{:else if incomingTab && !incoming.landing}
  <!-- Let go of here, the label goes and the place kept in the strip stays
       until the tab itself arrives. -->
  {@const ghost = ghostPlace(
    { x: incoming.x, y: incoming.y, outside: false },
    { width: viewportWidth, height: viewportHeight },
  )}
  <div
    in:fade={motion()}
    data-testid="tab-incoming-ghost"
    class="pointer-events-none fixed z-50 flex max-w-64 items-center gap-2 rounded border border-accent bg-panel-alt px-3 py-1.5 text-sm opacity-90 shadow-lg"
    style="left: {ghost.x}px; top: {ghost.y}px"
  >
    <span class="h-2 w-2 shrink-0 rounded-full {dotClass(incomingTab.status)}"></span>
    <span class="truncate">{tabAlias(incomingTab)}</span>
  </div>
{/if}

<!-- A tab is on its way to a new window: nothing here may be clicked until it
     has settled — closing the tab now would end the session being handed over. -->
{#if windows.detaching}
  <div class="fixed inset-0 z-[60] cursor-progress" data-testid="detach-shield"></div>
{/if}

<SettingsPanel
  bind:open={showSettings}
  onImported={refresh}
  {toolsSessionId}
  {toolsReloadToken}
  onInstallTool={openToolInstall}
  initialSection={settingsSection}
/>

<UtilitiesPanel
  bind:open={showUtilities}
  initialUtility={utilitiesInitial}
  session={utilSession}
  {netServers}
  {netTabs}
  onConnectServer={connectServerById}
  onInstallTool={(tool, sid) => openToolInstallByName(tool, sid)}
  {toolsReloadToken}
  actions={sessionActions}
  onSessionAction={runSessionAction}
/>

<!-- Server tool install dialog (Phase 12.8) -->
{#if newProject}
  {@const np = newProject}
  <NewProjectDialog
    open
    tab={np.parent ? { sessionId: np.sid, local: np.local, parent: np.parent, where: np.where } : null}
    {servers}
    onclose={() => (newProject = null)}
    oncreate={(root) => {
      newProject = null;
      // Made in the tab's folder: its view in that tab; in the library: a local
      // tab, readied like any pinned project of this computer (ADR 0095).
      if (np.sid) openProjectIn(np.sid, "ansible", root);
      else void openBookmark({ kind: "ansible", root, serverId: null });
    }}
  />
{/if}

<ToolInstallDialog
  open={!!installTool}
  sessionId={installTool?.sessionId ?? ""}
  tool={installTool?.tool ?? null}
  who={installTool ? editors.sudoWho(installTool.sessionId).who : ""}
  onRunInTerminal={runInstallInTerminal}
  onInstalled={() => (toolsReloadToken += 1)}
  onclose={() => (installTool = null)}
/>
<HelpPanel bind:open={showHelp} bind:tab={helpTab} onInstall={(version) => void askToUpdate(version)} mainWindow={isMainWindow} />
<Modal open={updateFreeze} title={t("updates.preparing")} onclose={() => {}}><p class="text-xs text-muted">{t("updates.preparing")}</p></Modal>

<!-- Per-server notes editor (opened from the top bar for the selected server). -->
{#if notesServer}
  <NotesModal
    server={notesServer}
    onsave={(notes) => saveNotes(notesServer!.id, notes)}
    onclose={() => (notesServer = null)}
  />
{/if}

<!-- Folder create / rename / delete modals (own their own state; Phase 18.4.3) -->
<FolderModals
  bind:this={folderModals}
  onDeleteWithServers={doDeleteFolderWithServers}
  onchanged={async () => {
    [servers, folders] = await Promise.all([listServers(), listFolders()]);
  }}
/>

<!-- Transfers (v1.12): where a copy to another session lands, and — for every
     way a transfer starts — the question about names already taken there. -->
<CopyToDialog
  open={!!copyFlow.ask}
  target={copyFlow.ask?.target ?? null}
  names={copyFlow.ask?.request.entries.map((e) => e.name) ?? []}
  bind:dir={copyFlow.dir}
  throughApp={!!copyFlow.ask && !copyFlow.ask.request.local && !copyFlow.ask.target.local}
  onconfirm={copyFlow.confirm}
  oncancel={copyFlow.cancel}
/>
<ReplaceDialog />
<LinkHint />
<LinkOpenDialog />
<FileLinkDialog ask={fileLinks.ask} onanswer={fileLinks.answer} />

<QuitDialog
  open={showQuit}
  kind={quitForUpdate ? "update" : isMainWindow ? "quit" : "window"}
  rows={showQuit ? closeRowsNow() : []}
  onconfirm={() => {
    if (quitForUpdate) { void confirmUpdate(); return; }
    if (isMainWindow) {
      // What the tabs printed since the last round is written down first (briefly).
      void restoreFlow.flush().finally(() => void quitApp());
      return;
    }
    // This window's sessions end with it: its tabs are not to come back.
    forgetSavedTabs();
    void closeWindow();
  }}
  oncancel={() => (showQuit = false)}
/>

<!-- Drag-and-drop move confirmation (server or folder → folder / root) -->
<ConfirmDialog
  open={!!pendingMove}
  title={t("page.moveTitle")}
  confirmLabel={t("page.moveConfirm")}
  danger={false}
  onconfirm={confirmMove}
  oncancel={() => (pendingMove = null)}
>
  {#if pendingMove && pendingMoveKeys}
    {t(pendingMoveKeys.subject)} <span class="text-text">{pendingMove.label}</span>
    {t(pendingMoveKeys.dest)}
    {#if pendingMove.target}<span class="text-text">{pendingMove.target}</span>.{/if}
  {/if}
</ConfirmDialog>

<!-- Delete server confirmation -->
<ConfirmDialog
  open={!!serverToDelete}
  title={t("page.deleteServerTitle")}
  confirmLabel={t("common.delete")}
  onconfirm={async () => {
    if (serverToDelete) await doDeleteServer(serverToDelete.id);
    serverToDelete = null;
  }}
  oncancel={() => (serverToDelete = null)}
>
  {t("page.deleteServerBody1")} <span class="text-text">{serverToDelete?.alias}</span> {t("page.deleteServerBody2")}
</ConfirmDialog>

<!-- Broadcast: confirm before sending to a group that includes a prod server.
     Confirmed, the whole group is recorded first (audit trail), then sent. -->
<ConfirmDialog
  open={!!bcFlow.pending}
  title={t("broadcast.prodConfirmTitle")}
  confirmLabel={t("broadcast.prodConfirmSend")}
  danger
  onconfirm={() => void bcFlow.confirmSend()}
  oncancel={() => bcFlow.cancelSend()}
>
  {t("broadcast.prodConfirmBody1")}
  <span class="text-text">{bcFlow.pending?.targets.length ?? 0}</span>
  {t("broadcast.prodConfirmBody2")}
  <span class="text-danger">{bcFlow.pendingProd.join(", ")}</span>
  <pre
    class="mt-2 overflow-x-auto rounded border border-edge bg-panel p-2 text-meta leading-relaxed text-muted"
  >{bcFlow.pending ? bcFlow.pending.frame.replace(/\r$/, "") : ""}</pre>
</ConfirmDialog>

<!-- Keys mode with prod in the group (ADR 0064): every key goes there, so it is
     asked once, as it is switched on, and the group is recorded. -->
<ConfirmDialog
  open={bcFlow.keysAsk}
  title={t("groupKeys.prodTitle")}
  confirmLabel={t("groupKeys.prodConfirm")}
  danger
  onconfirm={() => void bcFlow.confirmKeys()}
  oncancel={() => bcFlow.cancelKeys()}
>
  {t("groupKeys.prodBody")}
  <span class="text-danger">{bcFlow.keysAsk ? labelsOf(prodMembers(bcTargets, tabsState.list, servers)).join(", ") : ""}</span>
</ConfirmDialog>

<!-- Edit on the group (ADR 0064): the source's edit carried to every other server's copy. -->
<GroupEditDialog
  ask={edFlow.ask}
  dirty={!!edDoc && edDoc.content !== edDoc.baseContent}
  ontoggle={(id) => edFlow.toggle(id)}
  onsudo={(password) => edFlow.sudo(password)}
  onapply={() => {
    if (edDoc) void edFlow.apply(edDoc);
  }}
  onclose={() => edFlow.close()}
/>

<!-- Upload to the group (ADR 0064): what the folder holds on each server, asked once. -->
<GroupUploadDialog
  ask={upFlow.ask}
  ontoggle={(id) => upFlow.toggle(id)}
  onreplace={(replace) => upFlow.setReplace(replace)}
  onconfirm={() => void upFlow.confirm()}
  oncancel={() => upFlow.cancel()}
/>

<!-- Paste into all (ADR 0064): a block into every member's terminal, as a paste. -->
<GroupPasteDialog
  open={!!bcFlow.pasteAsk}
  text={bcFlow.pasteAsk?.text ?? ""}
  targets={labelsOf(bcTargets)}
  prod={labelsOf(prodMembers(bcTargets, tabsState.list, servers))}
  onpaste={(text) => void bcFlow.paste(text)}
  oncancel={() => bcFlow.cancelPaste()}
/>

<!-- Path sync's question where it has no answer yet (v1.23) — shows the OSC 7
     setup command whenever the answer lets the app type it -->
<PathSyncDialog ask={pathSync.ask} onanswer={pathSync.answer} oncancel={pathSync.cancel} />

<!-- Tab close confirmation -->
<ConfirmDialog
  open={!!closeConfirmTab}
  title={t("page.closeTabTitle")}
  confirmLabel={t("common.close")}
  danger={false}
  onconfirm={() => {
    if (closeConfirmId) closeTabFully(closeConfirmId);
    closeConfirmId = null;
  }}
  oncancel={() => (closeConfirmId = null)}
>
  {t("page.closeTabBody1")} <span class="text-text">{closeConfirmTab ? tabAlias(closeConfirmTab) : ""}</span>
  {t("page.closeTabBody2")}
  {#if closeConfirmUnsaved > 0}
    <span class="mt-1 block text-meta text-warn" data-testid="close-tab-unsaved">
      {t("page.closeTabUnsaved", { n: closeConfirmUnsaved })}
    </span>
  {/if}
  {#if closeConfirmDb > 0}
    <span class="mt-1 block text-meta text-warn" data-testid="close-tab-db">{t("page.closeTabDb", { n: closeConfirmDb })}</span>
  {/if}
</ConfirmDialog>

<!-- Tab-bar right-click menu -->
<ContextMenu menu={tabCtxMenu} onclose={() => (tabCtxMenu = null)} />

<!-- Save / Don't save / Cancel when closing an edited file -->
<UnsavedCloseDialog
  open={!!editors.closeAsk}
  name={editors.closeAsk?.doc.name ?? ""}
  canSave={!editors.closeAsk?.doc.readOnly}
  onsave={() => void editors.saveAndClose()}
  ondiscard={() => editors.discardAndClose()}
  oncancel={() => editors.cancelClose()}
/>

<!-- A database's console closing with work to lose (ADR 0080) -->
<ConfirmDialog
  open={!!editors.dbCloseAsk}
  title={t("db.close.title")}
  confirmLabel={t("common.close")}
  danger
  onconfirm={() => editors.confirmDbClose()}
  oncancel={() => editors.cancelDbClose()}
>
  {#if editors.dbCloseAsk}<p class="text-xs text-muted">{t(`db.close.${editors.dbCloseAsk.work}`)}</p>{/if}
</ConfirmDialog>

<!-- Sudo prompt (ADR 0073): reopen, edit or save a file as root -->
<SudoPrompt
  ask={editors.sudo}
  who={sudoWho.who}
  prod={sudoWho.prod}
  busy={editors.sudoBusy}
  bind:password={editors.sudoPassword}
  bind:remember={editors.sudoRemember}
  onconfirm={() => void editors.confirmSudo()}
  oncancel={() => editors.cancelSudo()}
/>

<!-- Pre-save diff: server version ⇄ what we'll write (settings-gated). The right
     pane takes typing; it is written as it stands (ADR 0089). -->
<DiffModal
  open={!!editors.diffSave}
  title={editors.diffSave ? t("editor.diffSaveTitle", { name: editors.diffSave.doc.name }) : ""}
  original={editors.diffSave?.base ?? ""}
  modified={editors.diffSave?.text ?? ""}
  originalLabel={t("editor.serverVersion")}
  modifiedLabel={t("editor.yourVersion")}
  lang={editors.diffSave?.doc.lang}
  path={editors.diffSave?.doc.path}
  editable
  chunk={{ label: t("diff.revertChunk"), icon: "history" }}
  onchange={(text) => editors.setDiffDraft(text)}
  onconfirm={() => void editors.confirmDiffSave()}
  onclose={() => editors.cancelDiffSave()}
>
  {#if editors.diffSaveEmpty}
    <span class="mr-auto text-meta text-muted" data-testid="diff-nothing">{t("diff.nothingToSave")}</span>
  {/if}
  <button
    class="rounded px-3 py-1 text-sm text-muted hover:text-text"
    use:tooltip={t("diff.cancelHint")}
    onclick={() => editors.cancelDiffSave()}>{t("common.cancel")}</button
  >
  <button
    class="rounded bg-green-600 px-3 py-1 text-sm font-medium text-white hover:bg-green-500 disabled:cursor-not-allowed disabled:opacity-40"
    disabled={editors.diffSaveEmpty}
    onclick={() => void editors.confirmDiffSave()}>{t("editor.save")}</button
  >
</DiffModal>

<!-- Conflict: the file changed on the server since it was opened. The right
     pane takes typing; "Overwrite" writes it against the version on the left. -->
<DiffModal
  open={!!editors.conflict}
  title={editors.conflict ? t("editor.conflictTitle", { name: editors.conflict.doc.name }) : ""}
  original={editors.conflict?.base ?? ""}
  modified={editors.conflict?.text ?? ""}
  originalLabel={t("editor.serverNow")}
  modifiedLabel={t("editor.yourVersion")}
  lang={editors.conflict?.doc.lang}
  path={editors.conflict?.doc.path}
  editable
  chunk={{ label: t("diff.takeFromServer"), icon: "arrowRight" }}
  onchange={(text) => editors.setConflictDraft(text)}
  onconfirm={() => editors.overwriteConflict()}
  onclose={() => editors.cancelConflict()}
>
  {#if editors.conflictEmpty}
    <span class="mr-auto text-meta text-muted" data-testid="diff-nothing">{t("diff.nothingToOverwrite")}</span>
  {/if}
  <button
    class="rounded px-3 py-1 text-sm text-muted hover:text-text"
    use:tooltip={t("diff.cancelHint")}
    onclick={() => editors.cancelConflict()}>{t("common.cancel")}</button
  >
  <button
    class="rounded bg-edge px-3 py-1 text-sm hover:bg-accent hover:text-panel-alt"
    onclick={() => editors.reopenConflict()}>{t("editor.reopen")}</button
  >
  <button
    class="rounded bg-danger px-3 py-1 text-sm text-panel-alt hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40"
    disabled={editors.conflictEmpty}
    onclick={() => editors.overwriteConflict()}>{t("editor.overwrite")}</button
  >
</DiffModal>

<!-- Name/describe (or discard) a recording right after stopping it -->
<RecordingSaveDialog
  open={recFlow.saveRec !== null}
  heading={t("recordings.saveTitle")}
  defaultTitle={recFlow.saveRec?.defaultTitle ?? ""}
  onsave={recFlow.saveRecording}
  ondelete={recFlow.discardRecording}
  onclose={recFlow.closeSavePrompt}
/>

<!-- Name (or discard) a just-stopped broadcast bundle. -->
<RecordingSaveDialog
  open={recFlow.saveBatch !== null}
  heading={t("recordings.saveBroadcastTitle")}
  onsave={(title) => recFlow.saveBatchName(title)}
  ondelete={recFlow.discardBatch}
  onclose={recFlow.closeBatchPrompt}
/>

<!-- Password / passphrase prompt (owns its own state; Phase 18.4.4) -->
<SecretPrompt bind:this={secretPrompt} />
<LoginPicker ask={loginAsk} onpick={(choice, add) => void loginPicked(choice, add)} oncancel={() => (loginAsk = null)} />

<!-- The server's own login questions (keyboard-interactive) for a tab on screen —
     the one in focus first; a background tab's wait until the user switches to it. -->
{#if authSession && authPrompts[authSession]}
  {@const sid = authSession}
  <AuthPromptDialog
    sessionId={sid}
    request={authPrompts[sid]}
    ondone={() => clearAuthPrompt(sid)}
  />
{/if}

<!-- Add / Edit server modal (owns its own form state; Phase 18.4.2) -->
<ServerFormModal
  bind:this={serverForm}
  onsaved={(server, mode) => {
    if (mode === "edit") {
      servers = servers.map((s) => (s.id === server.id ? server : s));
    } else {
      servers = [...servers, server];
      selectedId = server.id;
      selectedFolder = null;
    }
  }}
  onforgotten={(id) => {
    servers = servers.map((s) => (s.id === id ? { ...s, hasSavedPassword: false, hasSavedSudo: false } : s));
  }}
  onOpenAiPrompts={() => openSettings("ai")}
/>

<!-- Command palette (⌘K) -->
<CommandPalette
  bind:open={showPalette}
  commands={paletteCommands}
  pin={{
    can: isPinnableCommand,
    pinned: (id) => isPinned(commandAction(id)),
    toggle: (item) => togglePinCommand(item),
  }}
/>

<!-- Session recordings library (Phase 11) -->
<RecordingsPanel bind:open={showRecordings} onOpenScript={openGeneratedScript} />

<!-- The quick scenarios of a row of the server tree (ADR 0093) -->
<QuickRecipesDialog
  open={quickSetup !== null}
  row={quickSetup ? { name: quickRowName(quickSetup.key), picked: quickOfRow(quickSetup.key) } : null}
  recipes={libRecipes}
  onsave={(ids) => {
    const key = quickSetup?.key;
    quickSetup = null;
    if (!key) return;
    const next = { ...settings.quickRecipes };
    if (ids.length) next[key] = ids;
    else delete next[key];
    settings.quickRecipes = next;
  }}
  onclose={() => (quickSetup = null)}
/>

<!-- Global non-blocking notifications -->
<Toast />
