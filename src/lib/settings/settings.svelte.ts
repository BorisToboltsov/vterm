// Global, reactive application settings (Svelte 5 runes module).
//
// Persisted to localStorage — the app runs as an SPA inside a WebView, so sync
// access at import time is fine. UI theme changes are applied to the document
// automatically whenever the relevant settings change.

import { sanitizeForges, type Forge } from "../ci/forge";
import { DEFAULT_DB_THRESHOLDS, type DbThresholds } from "../db/dbactivity";
import { EDITOR_DEFAULTS, sanitizeEditorSettings, type EditorSettings } from "../editor/editorprefs";
import { diag, swallowed } from "../api/diag";
import { DEFAULT_PROD_TINT, sanitizeProdTint, type ProdTint } from "../appearance/prodtint";
import { DEFAULT_FONT, migrateFont, themeFont, type FontMode } from "../appearance/fonts";
import {
  DEFAULT_UI_SCALE,
  rootFontSize,
  sanitizeUiScale,
  scaledPx,
  terminalFontPx,
  UI_SCALE_KEY,
} from "../appearance/uiscale";
import {
  ANIMATIONS_KEY,
  DEFAULT_ANIMATIONS,
  motionReduced,
  onSystemMotion,
  sanitizeAnimationMode,
  systemReducesMotion,
  type AnimationMode,
} from "../ui/motion";
import {
  applyRailPalette,
  applyUiPalette,
  DEFAULT_THEME_ID,
  getTheme,
  type TerminalTheme,
} from "../appearance/themes";
import { DEFAULT_LOCALE, isLocale, pickLocale, type Locale } from "../i18n/locales";
import { defaultSnippets, sanitizeSnippets, type Snippet } from "../editor/snippets";
import { WINDOWS_SHELLS, type WindowsShell } from "../terminal/localshell";
import { isRightClickAction, type RightClickAction } from "../terminal/termmouse";
import { pathSyncMode, type PathSyncMode } from "../pathsync/pathsync";
import { DEFAULT_TERMINAL_LINK_MODE, type TerminalLinkMode } from "../terminal/termlink";
import { DEFAULT_FILE_LINK_MODE, type FileLinkMode } from "../terminal/termfiles";
import { DEFAULT_LINK_CLICK, migrateLinkSettings, type LinkClick } from "../terminal/linkgate";
import { DEFAULT_RESTORE_MODE, isRestoreMode, type RestoreMode } from "../tabs/tabrestore";
import { DEFAULT_JOURNAL_DAYS, sanitizeJournalDays } from "../notifications/journal";
import { sanitizeDockerRegistries, type DockerRegistry } from "../docker/docker";
import { sanitizeHiddenPanels, type PanelId } from "../layout/docklayout";
import {
  BUILTIN_ACTIONS,
  DEFAULT_TOPBAR,
  knownBuiltins,
  sanitizePinnedCommands,
  sanitizeTopbar,
  type BuiltinAction,
  type PinnedCommand,
  type TopbarId,
} from "../topbar/topbaractions";
import { sanitizeStoredOrders, type StoredOrder } from "../ui/listview";
import { DEFAULT_FAVORITE_BRANCHES, sanitizeFavoriteBranches } from "../git/gitrefs";
import type { LogScope } from "../git/git";
import {
  sanitizeBookmarks,
  sanitizeFolders,
  sanitizeMembers,
  sanitizeQuickRecipes,
  sanitizeScenarioElevation,
  sanitizeScenarioTargets,
  sanitizeScenarioValues,
  sanitizeSchedules,
  sanitizeSeeded,
  sanitizeSources,
  type LibraryFolder,
  type ProjectBookmark,
  type RunAs,
  type ScenarioSchedule,
  type SeedState,
} from "../scenarios/bookmarks";
import { defaultAiSettings, sanitizeAiSettings, type AiSettings } from "../ai/ai";
import {
  clampIdleTimeout,
  DEFAULT_IDLE_SHIFT,
  DEFAULT_IDLE_EFFECT,
  DEFAULT_IDLE_TIMEOUT,
  isIdleSetting,
  sanitizeShiftInterval,
  type IdleShiftInterval,
  type IdleSetting,
} from "../screensaver/idle";

export type CursorStyle = "block" | "bar" | "underline";
export type BellStyle = "none" | "sound" | "visual";
export type HostKeyPolicy = "strict" | "ask" | "accept";

/** Which metric groups the bottom status bar shows. */
export interface StatusBarItems {
  os: boolean;
  host: boolean;
  cpu: boolean;
  load: boolean;
  ram: boolean;
  swap: boolean;
  disk: boolean;
  diskio: boolean;
  net: boolean;
  netConns: boolean;
  uptime: boolean;
  users: boolean;
  ip: boolean;
  topProc: boolean;
  cpuTemp: boolean;
  kernel: boolean;
  serverTime: boolean;
}

/** Numeric metrics that support average/limit thresholds with colour coding. */
export type ThresholdKey =
  | "cpu"
  | "ram"
  | "swap"
  | "disk"
  | "load"
  | "cpuTemp"
  | "fd"
  | "inodes";

/** A pair of thresholds for one numeric metric; `null` disables that level. */
export interface Threshold {
  /** Average/soft limit — value at/above this is highlighted amber. */
  warn: number | null;
  /** Hard limit — value at/above this is highlighted red. */
  crit: number | null;
}

export type StatusBarThresholds = Record<ThresholdKey, Threshold>;

/**
 * Phase 10 "smart logs & text" terminal enhancements. `enabled` is the master
 * switch: turning it off makes the terminal behave exactly like before (plain
 * xterm — no search, no highlighting, no structured view), regardless of the
 * per-feature flags below.
 */
export interface SmartLogs {
  // Single master toggle for the whole "Logs & text" feature set — full-buffer
  // search, regex highlighting, clickable links and the structured log view.
  // (The per-feature sub-flags were folded into this one switch.)
  enabled: boolean;
}

/** Named highlight colour — rendered in the active theme's ANSI palette. */
export type HighlightColor = "red" | "green" | "yellow" | "blue" | "magenta" | "cyan" | "white";

/** A single regex highlight rule for terminal output (Phase 10). */
export interface HighlightRule {
  id: string;
  name: string;
  pattern: string; // regex source
  color: HighlightColor;
  enabled: boolean;
  caseSensitive: boolean;
  wholeLine: boolean; // colour the entire line, not just the match
  bold: boolean;
  background: boolean; // colour the background instead of the text
}

/** Config-editor behaviour (Phase 12.3; ADR 0076). */
export type { EditorSettings } from "../editor/editorprefs";

/** SFTP behaviour (Phase 12). */
export interface SftpSettings {
  /** Largest file (in MB) that may be opened in the in-app editor. */
  maxOpenMb: number;
  /** Show dotfiles in the SFTP listing (off by default). */
  showHiddenFiles: boolean;
  /** Hide what a project's tools made — `target/`, `.venv`, `node_modules` (ADR 0077; off by default). */
  hideGenerated: boolean;
}

/** Hard ceiling (MB) for the editor open size — the setting is clamped to this. */
export const MAX_OPEN_MB_LIMIT = 64;

/** What a session recording captures (mirrors `RecordMode` parsing in Rust). */
export type RecordMode = "full" | "fullNoTiming" | "commands";

/** Remembered options for the terminal buffer-search box. */
export interface SearchOptions {
  caseSensitive: boolean;
  wholeWord: boolean;
  regex: boolean;
}

export interface Settings {
  // Language
  language: Locale; // UI language code (see src/lib/i18n)
  // Appearance
  theme: string; // preset id, or "custom"
  customTheme: TerminalTheme;
  /** The interface scale, percent — one of `UI_SCALE_STOPS` (ADR 0049). */
  uiScale: number;
  /** Whether the app moves: as the system asks, always, or never (ADR 0066). */
  animations: AnimationMode;
  fontFamily: string;
  fontMode: FontMode;
  /** The terminal's font at 100 %; on screen it is `activeFontSize()`. */
  fontSize: number;
  lineHeight: number;
  // Cursor
  cursorStyle: CursorStyle;
  cursorBlink: boolean;
  // Terminal
  scrollback: number;
  bell: BellStyle;
  copyOnSelect: boolean;
  middleClickPaste: boolean;
  /** Right-click in the terminal: paste or the context menu (Shift gives the other). */
  rightClick: RightClickAction;
  /** Opening a web link in terminal output: ask first, open, or nothing (termlink.ts). */
  terminalLinks: TerminalLinkMode;
  /** Opening a file named in terminal output: ask first, open, or nothing (termfiles.ts). */
  terminalFileLinks: FileLinkMode;
  /** Which click opens either kind: ⌘/Ctrl-click only (a plain one shows a hint), or a plain one (linkgate.ts). */
  terminalLinkClick: LinkClick;
  /** Plain Ctrl+V pastes on Windows/Linux (off = it goes to the shell). */
  ctrlVPaste: boolean;
  /** How path sync starts in a local tab (pathsync.ts). A server keeps its own
   *  answer in its profile; a local tab has none, so it lives here. */
  localPathSync: PathSyncMode;
  /** Intercept Ctrl+R to open the command-history overlay (off = native shell reverse-search). */
  historySearch: boolean;
  /** Which shell a local terminal tab spawns on Windows (ignored elsewhere). */
  windowsShell: WindowsShell;
  /** Custom local-shell program/path: used on Windows when `windowsShell` is
   *  `custom`, and on macOS/Linux as a `$SHELL` override when non-empty. */
  localShellPath: string;
  // Connection
  connectTimeout: number; // seconds
  keepaliveInterval: number; // seconds
  termType: string;
  defaultPort: number;
  // Status bar
  showStatusBar: boolean;
  statusBarExpanded: boolean; // false = compact (icons + percentages)
  statusBarItems: StatusBarItems;
  statusBarThresholds: StatusBarThresholds;
  statusPollInterval: number; // seconds
  // Reconnect
  autoReconnect: boolean;
  /** What happens to the tabs of the previous launch (tabrestore.ts, ADR 0019). */
  restoreTabs: RestoreMode;
  /**
   * Keep what the tabs printed and their conversation with the assistant
   * across a restart (v1.36, ADR 0057) — written to the data folder, never for
   * a production server. Off by default: it is everything that was printed.
   */
  restoreOutput: boolean;
  /**
   * The journal of notifications (ADR 0062): kept across launches, in the
   * settings folder (masked, never in a backup), or only until the app quits.
   */
  journalKeep: boolean;
  /** How many days its entries are kept — one of `JOURNAL_DAYS`. */
  journalDays: number;
  // Logs & text (Phase 10)
  smartLogs: SmartLogs;
  highlightRules: HighlightRule[];
  searchOptions: SearchOptions;
  // Session recording (Phase 11)
  recordMaskPasswords: boolean; // redact input after password prompts
  recordMode: RecordMode;
  /** Pause recording after this many seconds idle on the active tab (0 = never). */
  recordIdlePauseSecs: number;
  // Config editor (Phase 12)
  editor: EditorSettings;
  /** User-editable config snippets/templates (Phase 12.8). */
  snippets: Snippet[];
  // SFTP (Phase 12)
  sftp: SftpSettings;
  // Security
  hostKeyPolicy: HostKeyPolicy;
  // AI assistant (Phase 17, opt-in)
  ai: AiSettings;
  // Idle screensaver (Phase 0.28) — which effect to show after inactivity, and
  // after how many seconds. "off" disables it. See idle.ts.
  idleEffect: IdleSetting;
  idleTimeoutSec: number;
  /** How often, s, the card shifts a couple of pixels against burn-in; null — it never does. */
  idleShiftEverySec: IdleShiftInterval;
  // Docker panel (Phase 35) — how often the live view (list + logs + stats)
  // re-polls the daemon while the panel is open, in seconds. See docker.ts.
  dockerRefreshSec: number;
  // Databases (ADR 0080): the most rows a statement brings back, how often the
  // activity view reads the server while it is on screen (s), and where
  // activity turns into a problem (dbactivity.ts); the rows of a table's page
  // (ADR 0081).
  dbMaxRows: number;
  dbPageRows: number;
  dbActivitySec: number;
  dbThresholds: DbThresholds;
  // Git panel (v1.27): the branches starred in its tree, by name, for every
  // repository; whether a history row shows tags; whether the commits of the
  // current branch stand out from the rest.
  gitFavoriteBranches: string[];
  gitShowTags: boolean;
  gitHighlightCurrent: boolean;
  // Whether the history is the current branch's or every ref's (ADR 0067): the
  // last of the two the user picked, for every repository.
  gitLogScope: LogScope;
  // The CI panel (ADR 0069): the forge of a host whose name does not say it
  // (a GitLab on a LAN address), by host, as the user said it once.
  ciForges: Record<string, Forge>;
  // The CI panel's tab the user picked last (ADR 0070): the repository's
  // pipelines or their runs. Where the runs cannot be read, the pipelines show.
  ciTab: "pipelines" | "runs";
  // Scenarios (ADR 0071): folders of this computer the recipe library reads,
  // the projects pinned to its "Projects" group, the folders the user made in
  // the panel's list, and what is filed into them (ADR 0091) — membership only,
  // files stay where they are.
  scenarioSources: string[];
  scenarioProjects: ProjectBookmark[];
  scenarioFolders: LibraryFolder[];
  scenarioMembers: Record<string, string>;
  // What a run is remembered by (ADR 0093): the last values (a secret never),
  // servers and «Run as» of each recipe — the card opens with them.
  scenarioValues: Record<string, Record<string, string>>;
  scenarioTargets: Record<string, string[]>;
  scenarioElevation: Record<string, RunAs>;
  // The quick scenarios of a row of the server tree (ADR 0093): `server:<id>` or
  // `folder:<path>` → recipe ids. Choosing one opens it with the row's servers;
  // nothing runs.
  quickRecipes: Record<string, string[]>;
  // Recipes by cron (ADR 0094): run while vterm is open, in the main window
  // alone; a missed minute is not caught up.
  scenarioSchedules: ScenarioSchedule[];
  // The shipped recipes and playbooks written into "Mine" (ADR 0072): by file,
  // the fingerprint of the text written and its language — a file still so is
  // written anew by a later build, a changed or deleted one never. Read
  // through `sanitizeSeeded` (recipelib.ts).
  scenarioSeeded: SeedState;
  // Where a playbook of the library runs (ADR 0072): a server of the catalog by
  // id, or null — this computer. The last place the user picked.
  playbookNode: string | null;
  // Docker registry credentials (Phase 36) — non-secret half (url + username);
  // the password lives only in the OS keychain, keyed by url. See docker.ts.
  dockerRegistries: DockerRegistry[];
  // Tool panels the user does not want in the docks (v1.1). A hidden panel is not
  // drawn, does not poll and is not offered by ⌘K, but keeps its place in its dock
  // (the layout is a separate store). Never contains the server tree — see
  // `sanitizeHiddenPanels` in docklayout.ts.
  hiddenPanels: PanelId[];
  // The buttons of the top bar, left to right (v1.16): built-in actions and
  // tools of the Utilities panel the user put there. Always contains Settings.
  // Changed only through `stores/topbarpins.svelte.ts`; read from storage and
  // from a backup through `sanitizeTopbar` (topbaractions.ts).
  topbar: TopbarId[];
  // The built-in buttons `topbar` was made knowing (ADR 0062): a button added
  // by a later build joins a stored bar once (`LATER_BUILTINS`) and, taken off
  // since, stays off. Every built-in of this build once the list is read.
  topbarKnown: BuiltinAction[];
  // What the bar remembers of each ⌘K command pinned on it (v1.35): its title
  // and icon, for while the palette does not offer it. Written with the list,
  // by `stores/topbarpins.svelte.ts`; read through `sanitizePinnedCommands`.
  topbarCommands: Record<string, PinnedCommand>;
  // The order and grouping of each list, by list (v1.29, in the settings since
  // v1.35 — so every window and a backup have it). Changed only through
  // `stores/listview.svelte.ts`; each entry is read through its list's schema.
  listOrders: Record<string, StoredOrder>;
  // Kubernetes panel (Phase 37) — how often the live view re-polls the cluster
  // while the panel is open, in seconds. See k8s.ts.
  k8sRefreshSec: number;
  // Optional kubectl program override (e.g. "k3s kubectl", "microk8s kubectl",
  // or an absolute path); empty = the `kubectl` on PATH. Split into tokens by
  // `kubectlProg` in k8s.ts.
  kubectlPath: string;
  /** Tint the terminal background of prod sessions (v1.0.42, prodtint.ts). */
  prodTint: ProdTint;
}

/** Built-in starter highlight rules (a fresh copy each call). */
export function defaultHighlightRules(): HighlightRule[] {
  const base = { enabled: true, caseSensitive: false, wholeLine: false, bold: false, background: false };
  return [
    {
      id: "error",
      name: "ERROR/FATAL",
      pattern: "\\b(ERROR|FATAL|CRITICAL|FAILED|FAIL|PANIC)\\b",
      color: "red",
      ...base,
      bold: true,
    },
    {
      id: "warn",
      name: "WARNING",
      pattern: "\\b(WARN|WARNING)\\b",
      color: "yellow",
      ...base,
    },
    {
      id: "success",
      name: "SUCCESS/OK",
      pattern: "\\b(SUCCESS|SUCCEEDED|PASSED|READY|OK|UP|ONLINE|ACTIVE)\\b",
      color: "green",
      ...base,
    },
    {
      id: "ip",
      name: "IP",
      pattern: "\\b\\d{1,3}(\\.\\d{1,3}){3}\\b",
      color: "blue",
      ...base,
    },
  ];
}

/**
 * The default UI language: the OS/browser locale when we ship it, else English.
 * `navigator.language(s)` reflects the OS locale inside the Tauri WebView; the
 * pure pick lives in `locales.ts`. Applies on first run (no saved settings) and
 * on reset-to-defaults; an explicit choice in Settings always wins and persists.
 */
function detectOsLocale(): Locale {
  if (typeof navigator === "undefined") return DEFAULT_LOCALE;
  const prefs = navigator.languages?.length ? navigator.languages : [navigator.language];
  return pickLocale(prefs);
}

const DEFAULTS: Settings = {
  language: detectOsLocale(),
  theme: DEFAULT_THEME_ID,
  customTheme: { ...getTheme(DEFAULT_THEME_ID).terminal },
  uiScale: DEFAULT_UI_SCALE,
  animations: DEFAULT_ANIMATIONS,
  fontFamily: DEFAULT_FONT,
  fontMode: "theme",
  fontSize: 13,
  lineHeight: 1.0,
  cursorStyle: "block",
  cursorBlink: true,
  scrollback: 5000,
  bell: "none",
  copyOnSelect: true,
  middleClickPaste: false,
  rightClick: "paste",
  terminalLinks: DEFAULT_TERMINAL_LINK_MODE,
  terminalFileLinks: DEFAULT_FILE_LINK_MODE,
  terminalLinkClick: DEFAULT_LINK_CLICK,
  ctrlVPaste: true,
  localPathSync: "ask",
  historySearch: true,
  windowsShell: "cmd",
  localShellPath: "",
  connectTimeout: 10,
  keepaliveInterval: 15,
  termType: "xterm-256color",
  defaultPort: 22,
  showStatusBar: true,
  statusBarExpanded: true,
  // Fresh-install default: only the core five groups (OS, CPU, RAM, disk, net).
  // The rest ship off so a new user isn't drowned in metrics; each is one toggle
  // away in Settings. Existing users keep their saved selection (localStorage
  // merge in `load()`), so this only affects a clean install.
  statusBarItems: {
    os: true,
    host: false,
    cpu: true,
    load: false,
    ram: true,
    swap: false,
    disk: true,
    diskio: false,
    net: true,
    netConns: false,
    uptime: false,
    users: false,
    ip: false,
    topProc: false,
    cpuTemp: false,
    kernel: false,
    serverTime: false,
  },
  statusBarThresholds: {
    cpu: { warn: 80, crit: 95 },
    ram: { warn: 85, crit: 95 },
    swap: { warn: 50, crit: 90 },
    disk: { warn: 85, crit: 95 },
    load: { warn: null, crit: null },
    cpuTemp: { warn: 75, crit: 90 },
    fd: { warn: 80, crit: 95 },
    inodes: { warn: 85, crit: 95 },
  },
  statusPollInterval: 5,
  autoReconnect: false,
  restoreTabs: DEFAULT_RESTORE_MODE,
  restoreOutput: false,
  journalKeep: true,
  journalDays: DEFAULT_JOURNAL_DAYS,
  smartLogs: {
    enabled: true,
  },
  highlightRules: defaultHighlightRules(),
  searchOptions: { caseSensitive: false, wholeWord: false, regex: false },
  recordMaskPasswords: true,
  recordMode: "commands",
  recordIdlePauseSecs: 20,
  editor: { ...EDITOR_DEFAULTS },
  snippets: defaultSnippets(),
  sftp: { maxOpenMb: 2, showHiddenFiles: false, hideGenerated: false },
  hostKeyPolicy: "ask",
  ai: defaultAiSettings(),
  idleEffect: DEFAULT_IDLE_EFFECT,
  idleTimeoutSec: DEFAULT_IDLE_TIMEOUT,
  idleShiftEverySec: DEFAULT_IDLE_SHIFT,
  dockerRefreshSec: 3,
  dbMaxRows: 1000,
  dbPageRows: 200,
  dbActivitySec: 5,
  dbThresholds: { ...DEFAULT_DB_THRESHOLDS },
  dockerRegistries: [],
  gitFavoriteBranches: [...DEFAULT_FAVORITE_BRANCHES],
  gitShowTags: true,
  gitHighlightCurrent: true,
  gitLogScope: "head",
  ciForges: {},
  ciTab: "pipelines",
  scenarioSources: [],
  scenarioProjects: [],
  scenarioFolders: [],
  scenarioMembers: {},
  scenarioValues: {},
  scenarioTargets: {},
  scenarioElevation: {},
  quickRecipes: {},
  scenarioSchedules: [],
  scenarioSeeded: {},
  playbookNode: null,
  hiddenPanels: [],
  topbar: [...DEFAULT_TOPBAR],
  topbarKnown: [...BUILTIN_ACTIONS],
  topbarCommands: {},
  listOrders: {},
  k8sRefreshSec: 5,
  kubectlPath: "",
  prodTint: { ...DEFAULT_PROD_TINT },
};

/** The rows a statement brings back: 100…10 000 (the backend's own cap). */
export function clampDbRows(v: unknown): number {
  const n = typeof v === "number" && Number.isFinite(v) ? Math.round(v) : DEFAULTS.dbMaxRows;
  return Math.max(100, Math.min(10_000, n));
}

/** The rows of a table's page: 20…1000. */
export function clampDbPage(v: unknown): number {
  const n = typeof v === "number" && Number.isFinite(v) ? Math.round(v) : DEFAULTS.dbPageRows;
  return Math.max(20, Math.min(1000, n));
}

/** How often the activity view reads: 2…60 s. */
export function clampDbActivity(v: unknown): number {
  const n = typeof v === "number" && Number.isFinite(v) ? Math.round(v) : DEFAULTS.dbActivitySec;
  return Math.max(2, Math.min(60, n));
}

/** Database thresholds from storage: each a positive number in its bounds, the default otherwise. */
export function sanitizeDbThresholds(v: unknown): DbThresholds {
  const r = (v && typeof v === "object" ? v : {}) as Record<string, unknown>;
  const pick = (k: keyof DbThresholds, lo: number, hi: number): number => {
    const n = r[k];
    return typeof n === "number" && Number.isFinite(n) ? Math.max(lo, Math.min(hi, Math.round(n))) : DEFAULT_DB_THRESHOLDS[k];
  };
  return {
    idleTxSec: pick("idleTxSec", 5, 86_400),
    lockWaitSec: pick("lockWaitSec", 1, 3600),
    replLagSec: pick("replLagSec", 1, 86_400),
    connPct: pick("connPct", 10, 100),
    cacheHitPct: pick("cacheHitPct", 50, 100),
  };
}

/** Clamp the Docker refresh interval to 1…30 s (polling, not streaming). */
export function clampDockerRefresh(v: unknown): number {
  const n = typeof v === "number" && Number.isFinite(v) ? Math.round(v) : DEFAULTS.dockerRefreshSec;
  return Math.max(1, Math.min(30, n));
}

/** Clamp the Kubernetes refresh interval to 1…30 s (polling, not streaming). */
export function clampK8sRefresh(v: unknown): number {
  const n = typeof v === "number" && Number.isFinite(v) ? Math.round(v) : DEFAULTS.k8sRefreshSec;
  return Math.max(1, Math.min(30, n));
}

/** Clamp the editor open-size setting to a sane positive range (1…limit MB). */
export function clampMaxOpenMb(v: unknown): number {
  const n = typeof v === "number" && Number.isFinite(v) ? v : DEFAULTS.sftp.maxOpenMb;
  return Math.min(MAX_OPEN_MB_LIMIT, Math.max(1, Math.round(n)));
}

const STORAGE_KEY = "vterm.settings";

/** Deep-merge a stored thresholds object onto defaults, key by key, ignoring junk. */
function mergeThresholds(raw: unknown): StatusBarThresholds {
  const out = {} as StatusBarThresholds;
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  for (const key of Object.keys(DEFAULTS.statusBarThresholds) as ThresholdKey[]) {
    const def = DEFAULTS.statusBarThresholds[key];
    const v = r[key] as Partial<Threshold> | undefined;
    out[key] = {
      warn: typeof v?.warn === "number" ? v.warn : v?.warn === null ? null : def.warn,
      crit: typeof v?.crit === "number" ? v.crit : v?.crit === null ? null : def.crit,
    };
  }
  return out;
}

const HIGHLIGHT_COLORS: HighlightColor[] = [
  "red",
  "green",
  "yellow",
  "blue",
  "magenta",
  "cyan",
  "white",
];

/** Validate a stored highlight-rules array, falling back to defaults for junk. */
function mergeHighlightRules(raw: unknown): HighlightRule[] {
  if (!Array.isArray(raw)) return defaultHighlightRules();
  const out: HighlightRule[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const r = item as Record<string, unknown>;
    if (typeof r.pattern !== "string") continue;
    out.push({
      id: typeof r.id === "string" ? r.id : crypto.randomUUID(),
      name: typeof r.name === "string" ? r.name : "",
      pattern: r.pattern,
      color: HIGHLIGHT_COLORS.includes(r.color as HighlightColor)
        ? (r.color as HighlightColor)
        : "yellow",
      enabled: r.enabled !== false,
      caseSensitive: r.caseSensitive === true,
      wholeLine: r.wholeLine === true,
      bold: r.bold === true,
      background: r.background === true,
    });
  }
  return out;
}

function load(): Settings {
  try {
    const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "{}");
    const scenarioFolders = sanitizeFolders(raw.scenarioFolders);
    return {
      ...DEFAULTS,
      ...raw,
      ...migrateFont(raw),
      uiScale: sanitizeUiScale(raw.uiScale),
      animations: sanitizeAnimationMode(raw.animations),
      language: isLocale(raw.language) ? raw.language : DEFAULTS.language,
      windowsShell: WINDOWS_SHELLS.includes(raw.windowsShell)
        ? raw.windowsShell
        : DEFAULTS.windowsShell,
      rightClick: isRightClickAction(raw.rightClick) ? raw.rightClick : DEFAULTS.rightClick,
      ...migrateLinkSettings(raw, DEFAULTS),
      ctrlVPaste: typeof raw.ctrlVPaste === "boolean" ? raw.ctrlVPaste : DEFAULTS.ctrlVPaste,
      localPathSync: pathSyncMode(raw.localPathSync),
      localShellPath:
        typeof raw.localShellPath === "string" ? raw.localShellPath : DEFAULTS.localShellPath,
      customTheme: { ...DEFAULTS.customTheme, ...(raw.customTheme ?? {}) },
      statusBarItems: { ...DEFAULTS.statusBarItems, ...(raw.statusBarItems ?? {}) },
      statusBarThresholds: mergeThresholds(raw.statusBarThresholds),
      smartLogs: { ...DEFAULTS.smartLogs, ...(raw.smartLogs ?? {}) },
      highlightRules: "highlightRules" in raw
        ? mergeHighlightRules(raw.highlightRules)
        : defaultHighlightRules(),
      searchOptions: { ...DEFAULTS.searchOptions, ...(raw.searchOptions ?? {}) },
      recordMode: (["full", "fullNoTiming", "commands"] as RecordMode[]).includes(raw.recordMode)
        ? raw.recordMode
        : DEFAULTS.recordMode,
      recordIdlePauseSecs:
        typeof raw.recordIdlePauseSecs === "number" && raw.recordIdlePauseSecs >= 0
          ? Math.floor(raw.recordIdlePauseSecs)
          : DEFAULTS.recordIdlePauseSecs,
      editor: sanitizeEditorSettings(raw.editor),
      snippets: "snippets" in raw ? sanitizeSnippets(raw.snippets) : defaultSnippets(),
      sftp: {
        maxOpenMb: clampMaxOpenMb((raw.sftp ?? {}).maxOpenMb),
        showHiddenFiles: (raw.sftp ?? {}).showHiddenFiles === true,
        hideGenerated: (raw.sftp ?? {}).hideGenerated === true,
      },
      ai: sanitizeAiSettings(raw.ai),
      idleEffect: isIdleSetting(raw.idleEffect) ? raw.idleEffect : DEFAULTS.idleEffect,
      idleTimeoutSec: clampIdleTimeout(raw.idleTimeoutSec),
      idleShiftEverySec: sanitizeShiftInterval(raw.idleShiftEverySec),
      dockerRefreshSec: clampDockerRefresh(raw.dockerRefreshSec),
      dbMaxRows: clampDbRows(raw.dbMaxRows),
      dbPageRows: clampDbPage(raw.dbPageRows),
      dbActivitySec: clampDbActivity(raw.dbActivitySec),
      dbThresholds: sanitizeDbThresholds(raw.dbThresholds),
      dockerRegistries: sanitizeDockerRegistries(raw.dockerRegistries),
      gitFavoriteBranches: "gitFavoriteBranches" in raw
        ? sanitizeFavoriteBranches(raw.gitFavoriteBranches)
        : [...DEFAULT_FAVORITE_BRANCHES],
      gitShowTags: raw.gitShowTags !== false,
      gitHighlightCurrent: raw.gitHighlightCurrent !== false,
      gitLogScope: raw.gitLogScope === "all" ? "all" : "head",
      ciForges: sanitizeForges(raw.ciForges),
      ciTab: raw.ciTab === "runs" ? "runs" : "pipelines",
      scenarioSources: sanitizeSources(raw.scenarioSources),
      scenarioProjects: sanitizeBookmarks(raw.scenarioProjects),
      scenarioFolders,
      scenarioMembers: sanitizeMembers(raw.scenarioMembers, scenarioFolders),
      scenarioValues: sanitizeScenarioValues(raw.scenarioValues),
      scenarioTargets: sanitizeScenarioTargets(raw.scenarioTargets),
      scenarioElevation: sanitizeScenarioElevation(raw.scenarioElevation),
      quickRecipes: sanitizeQuickRecipes(raw.quickRecipes),
      scenarioSchedules: sanitizeSchedules(raw.scenarioSchedules),
      scenarioSeeded: sanitizeSeeded(raw.scenarioSeeded),
      playbookNode: typeof raw.playbookNode === "string" && raw.playbookNode ? raw.playbookNode : null,
      hiddenPanels: sanitizeHiddenPanels(raw.hiddenPanels),
      topbar: sanitizeTopbar(raw.topbar, knownBuiltins(raw.topbarKnown)),
      topbarKnown: [...BUILTIN_ACTIONS],
      topbarCommands: sanitizePinnedCommands(raw.topbarCommands),
      listOrders: sanitizeStoredOrders(raw.listOrders),
      k8sRefreshSec: clampK8sRefresh(raw.k8sRefreshSec),
      kubectlPath: typeof raw.kubectlPath === "string" ? raw.kubectlPath : DEFAULTS.kubectlPath,
      prodTint: sanitizeProdTint(raw.prodTint),
      restoreTabs: isRestoreMode(raw.restoreTabs) ? raw.restoreTabs : DEFAULTS.restoreTabs,
      restoreOutput: raw.restoreOutput === true,
      journalKeep: raw.journalKeep !== false,
      journalDays: sanitizeJournalDays(raw.journalDays),
    };
  } catch {
    return {
      ...DEFAULTS,
      customTheme: { ...DEFAULTS.customTheme },
      statusBarItems: { ...DEFAULTS.statusBarItems },
      statusBarThresholds: mergeThresholds(undefined),
      smartLogs: { ...DEFAULTS.smartLogs },
      highlightRules: defaultHighlightRules(),
      searchOptions: { ...DEFAULTS.searchOptions },
      editor: { ...EDITOR_DEFAULTS },
      snippets: defaultSnippets(),
      sftp: { ...DEFAULTS.sftp },
      ai: defaultAiSettings(),
      dockerRegistries: [],
      gitFavoriteBranches: [...DEFAULT_FAVORITE_BRANCHES],
      scenarioSources: [],
      scenarioProjects: [],
      scenarioFolders: [],
      scenarioMembers: {},
      scenarioValues: {},
      scenarioTargets: {},
      scenarioElevation: {},
      quickRecipes: {},
      scenarioSchedules: [],
      scenarioSeeded: {},
      hiddenPanels: [],
      topbar: [...DEFAULT_TOPBAR],
      topbarKnown: [...BUILTIN_ACTIONS],
      topbarCommands: {},
      listOrders: {},
      prodTint: { ...DEFAULT_PROD_TINT },
    };
  }
}

export const settings = $state<Settings>(load());

export function activeFontFamily(): string {
  return settings.fontMode === "theme" ? themeFont(settings.theme) : settings.fontFamily;
}

/** The terminal's font on screen: the size in the settings, at the interface scale. */
export function activeFontSize(): number {
  return terminalFontPx(settings.fontSize, settings.uiScale);
}

/**
 * A size given at 100 %, at the current interface scale (reactive). For a number
 * the markup does not derive by itself: what a virtual list counts rows with, a
 * width a model adds up. `uiPx(1)` is the factor, for going the other way.
 */
export function uiPx(px: number): number {
  return scaledPx(px, settings.uiScale);
}

export function selectFont(font: string): void {
  settings.fontFamily = font;
  settings.fontMode = "user";
}

/** The resolved terminal palette (preset or the user's custom one). */
export function activeTerminalTheme(): TerminalTheme {
  return settings.theme === "custom"
    ? settings.customTheme
    : getTheme(settings.theme).terminal;
}

/** Reset all settings to their defaults. */
export function resetSettings(): void {
  Object.assign(settings, {
    ...DEFAULTS,
    customTheme: { ...DEFAULTS.customTheme },
    statusBarItems: { ...DEFAULTS.statusBarItems },
    statusBarThresholds: mergeThresholds(undefined),
    dbThresholds: { ...DEFAULT_DB_THRESHOLDS },
    smartLogs: { ...DEFAULTS.smartLogs },
    highlightRules: defaultHighlightRules(),
    searchOptions: { ...DEFAULTS.searchOptions },
    editor: { ...DEFAULTS.editor },
    snippets: defaultSnippets(),
    sftp: { ...DEFAULTS.sftp },
    dockerRegistries: [],
    gitFavoriteBranches: [...DEFAULT_FAVORITE_BRANCHES],
    scenarioSources: [],
    scenarioProjects: [],
    scenarioFolders: [],
    scenarioMembers: {},
    scenarioValues: {},
    scenarioTargets: {},
    scenarioElevation: {},
    quickRecipes: {},
    scenarioSchedules: [],
    // The files in «Mine» outlive a reset — so does what the app knows of them:
    // a shipped recipe the user deleted does not come back.
    scenarioSeeded: { ...settings.scenarioSeeded },
    hiddenPanels: [],
    topbar: [...DEFAULT_TOPBAR],
    topbarKnown: [...BUILTIN_ACTIONS],
    topbarCommands: {},
    listOrders: {},
  });
}

/**
 * Apply a settings snapshot restored from a backup. Only known keys are taken
 * (unknown junk is ignored); missing keys fall back to defaults — same merge as
 * load(). Safe to call with arbitrary parsed JSON.
 */
export function applyImportedSettings(raw: unknown): void {
  if (!raw || typeof raw !== "object") return;
  const r = raw as Record<string, unknown>;
  const next: Settings = {
    ...DEFAULTS,
    customTheme: { ...DEFAULTS.customTheme },
    statusBarItems: { ...DEFAULTS.statusBarItems },
    statusBarThresholds: mergeThresholds(undefined),
    smartLogs: { ...DEFAULTS.smartLogs },
    highlightRules: defaultHighlightRules(),
    searchOptions: { ...DEFAULTS.searchOptions },
    editor: { ...DEFAULTS.editor },
    snippets: defaultSnippets(),
    sftp: { ...DEFAULTS.sftp },
    ai: defaultAiSettings(),
    dockerRegistries: [],
    gitFavoriteBranches: [...DEFAULT_FAVORITE_BRANCHES],
    scenarioSources: [],
    scenarioProjects: [],
    scenarioFolders: [],
    scenarioMembers: {},
    scenarioValues: {},
    scenarioTargets: {},
    scenarioElevation: {},
    quickRecipes: {},
    scenarioSchedules: [],
    scenarioSeeded: {},
    hiddenPanels: [],
    topbar: [...DEFAULT_TOPBAR],
    topbarKnown: [...BUILTIN_ACTIONS],
    topbarCommands: {},
    listOrders: {},
  };
  const sink = next as unknown as Record<string, unknown>;
  const nested = [
    "customTheme",
    "statusBarItems",
    "statusBarThresholds",
    "dbThresholds",
    "smartLogs",
    "highlightRules",
    "searchOptions",
    "editor",
    "snippets",
    "sftp",
    "ai",
    "dockerRegistries",
    "scenarioSources",
    "scenarioProjects",
    "scenarioFolders",
    "scenarioMembers",
    "scenarioValues",
    "scenarioTargets",
    "scenarioElevation",
    "quickRecipes",
    "scenarioSchedules",
    "scenarioSeeded",
    "hiddenPanels",
    "topbar",
    "topbarCommands",
    "listOrders",
  ];
  for (const key of Object.keys(DEFAULTS)) {
    if (!nested.includes(key) && key in r) {
      sink[key] = r[key];
    }
  }
  next.uiScale = sanitizeUiScale(next.uiScale);
  next.animations = sanitizeAnimationMode(next.animations);
  if (!isLocale(next.language)) next.language = DEFAULTS.language;
  if (!WINDOWS_SHELLS.includes(next.windowsShell)) next.windowsShell = DEFAULTS.windowsShell;
  if (typeof next.localShellPath !== "string") next.localShellPath = DEFAULTS.localShellPath;
  if (!isRightClickAction(next.rightClick)) next.rightClick = DEFAULTS.rightClick;
  Object.assign(next, migrateLinkSettings(r, DEFAULTS));
  if (typeof next.ctrlVPaste !== "boolean") next.ctrlVPaste = DEFAULTS.ctrlVPaste;
  next.localPathSync = pathSyncMode(next.localPathSync);
  if (!isIdleSetting(next.idleEffect)) next.idleEffect = DEFAULTS.idleEffect;
  if (!isRestoreMode(next.restoreTabs)) next.restoreTabs = DEFAULTS.restoreTabs;
  next.restoreOutput = next.restoreOutput === true;
  next.idleTimeoutSec = clampIdleTimeout(next.idleTimeoutSec);
  next.idleShiftEverySec = sanitizeShiftInterval(next.idleShiftEverySec);
  next.dockerRefreshSec = clampDockerRefresh(next.dockerRefreshSec);
  next.dbMaxRows = clampDbRows(next.dbMaxRows);
  next.dbPageRows = clampDbPage(next.dbPageRows);
  next.dbActivitySec = clampDbActivity(next.dbActivitySec);
  next.dbThresholds = sanitizeDbThresholds(r.dbThresholds);
  next.dockerRegistries = sanitizeDockerRegistries(r.dockerRegistries);
  next.hiddenPanels = sanitizeHiddenPanels(r.hiddenPanels);
  next.scenarioSources = sanitizeSources(r.scenarioSources);
  next.scenarioProjects = sanitizeBookmarks(r.scenarioProjects);
  next.scenarioFolders = sanitizeFolders(r.scenarioFolders);
  next.scenarioMembers = sanitizeMembers(r.scenarioMembers, next.scenarioFolders);
  next.scenarioValues = sanitizeScenarioValues(r.scenarioValues);
  next.scenarioTargets = sanitizeScenarioTargets(r.scenarioTargets);
  next.scenarioElevation = sanitizeScenarioElevation(r.scenarioElevation);
  next.quickRecipes = sanitizeQuickRecipes(r.quickRecipes);
  next.scenarioSchedules = sanitizeSchedules(r.scenarioSchedules);
  next.scenarioSeeded = sanitizeSeeded(r.scenarioSeeded);
  next.playbookNode = typeof next.playbookNode === "string" && next.playbookNode ? next.playbookNode : null;
  next.topbar = sanitizeTopbar(r.topbar, knownBuiltins(r.topbarKnown));
  next.topbarKnown = [...BUILTIN_ACTIONS];
  next.journalKeep = next.journalKeep !== false;
  next.journalDays = sanitizeJournalDays(next.journalDays);
  next.topbarCommands = sanitizePinnedCommands(r.topbarCommands);
  next.listOrders = sanitizeStoredOrders(r.listOrders);
  next.k8sRefreshSec = clampK8sRefresh(next.k8sRefreshSec);
  if (typeof next.kubectlPath !== "string") next.kubectlPath = DEFAULTS.kubectlPath;
  if (r.customTheme && typeof r.customTheme === "object") {
    next.customTheme = { ...DEFAULTS.customTheme, ...(r.customTheme as Partial<TerminalTheme>) };
  }
  if (r.statusBarItems && typeof r.statusBarItems === "object") {
    next.statusBarItems = {
      ...DEFAULTS.statusBarItems,
      ...(r.statusBarItems as Partial<StatusBarItems>),
    };
  }
  if (r.statusBarThresholds !== undefined) {
    next.statusBarThresholds = mergeThresholds(r.statusBarThresholds);
  }
  if (r.smartLogs && typeof r.smartLogs === "object") {
    // Only `enabled` survives now; ignore any stale per-feature sub-flags from
    // settings saved before the switches were folded into one.
    const raw = r.smartLogs as Partial<SmartLogs>;
    next.smartLogs = {
      enabled: typeof raw.enabled === "boolean" ? raw.enabled : DEFAULTS.smartLogs.enabled,
    };
  }
  if (r.highlightRules !== undefined) {
    next.highlightRules = mergeHighlightRules(r.highlightRules);
  }
  if (r.snippets !== undefined) {
    next.snippets = sanitizeSnippets(r.snippets);
  }
  if (r.searchOptions && typeof r.searchOptions === "object") {
    next.searchOptions = { ...DEFAULTS.searchOptions, ...(r.searchOptions as Partial<SearchOptions>) };
  }
  if (r.editor && typeof r.editor === "object") {
    next.editor = sanitizeEditorSettings(r.editor);
  }
  if (r.sftp && typeof r.sftp === "object") {
    const s = r.sftp as Partial<SftpSettings>;
    next.sftp = {
      maxOpenMb: clampMaxOpenMb(s.maxOpenMb),
      showHiddenFiles: s.showHiddenFiles === true,
      hideGenerated: s.hideGenerated === true,
    };
  }
  if (r.ai !== undefined) {
    next.ai = sanitizeAiSettings(r.ai);
  }
  Object.assign(settings, next, migrateFont(r));
}

/** localStorage key holding the last chrome panel colour, read by the pre-CSS
 *  boot script in `app.html` to paint the first frame before styles load. */
export const CHROME_PANEL_KEY = "vterm.chromePanel";

/**
 * The active chrome panel colour (hex) — the preset's `ui.panel`, or the neutral
 * dark default for a custom terminal theme (whose chrome stays on `app.css`
 * defaults).
 */
export function activeChromePanel(): string {
  return settings.theme !== "custom" ? getTheme(settings.theme).ui.panel : "#1e1e2e";
}

/**
 * Push the active theme's chrome palette onto the document. For a custom
 * terminal theme the surrounding chrome stays on the neutral dark defaults
 * (from `app.css`); presets carry their own coordinated UI palette. Also mirrors
 * the panel colour onto `documentElement`'s background and persists it under
 * `CHROME_PANEL_KEY` so the next launch's pre-CSS boot script (in `app.html`)
 * paints the very first frame in the theme colour — no white startup flash.
 */
export function applyActiveTheme(): void {
  if (settings.theme !== "custom") {
    const theme = getTheme(settings.theme);
    applyUiPalette(theme.ui, theme.group === "light");
    applyRailPalette(theme.terminal, theme.ui);
  }
  const panel = activeChromePanel();
  if (typeof document !== "undefined") {
    document.documentElement.style.backgroundColor = panel;
    // Tell the UA which scheme to paint native controls in (number spinners,
    // select carets, scrollbars). Custom keeps the neutral dark chrome; presets
    // follow their group so light themes get dark glyphs and dark themes light.
    const isLight = settings.theme !== "custom" && getTheme(settings.theme).group === "light";
    document.documentElement.style.colorScheme = isLight ? "light" : "dark";
  }
  try {
    localStorage.setItem(CHROME_PANEL_KEY, panel);
  } catch (e) {
    /* storage unavailable — non-fatal */
    swallowed("settings", "the panel colour for the first frame was not kept", e, "warn");
  }
}

/**
 * Put the interface scale on the document (ADR 0049) and keep it where the boot
 * script in `app.html` reads it, so the next launch's first frame has the size too.
 */
export function applyUiScale(): void {
  if (typeof document !== "undefined") {
    document.documentElement.style.fontSize = rootFontSize(settings.uiScale);
  }
  try {
    localStorage.setItem(UI_SCALE_KEY, String(settings.uiScale));
  } catch (e) {
    /* storage unavailable — non-fatal */
    swallowed("settings", "the interface scale for the first frame was not kept", e, "warn");
  }
}

/**
 * Put the choice of motion on the document (ADR 0066): the choice itself on
 * `data-animations` — what `reducedMotion()` reads with the system's answer — and
 * the decision on `data-motion`, which the CSS guard keys on. Kept where the boot
 * script in `app.html` reads it, so the next launch's first frame decides too.
 */
export function applyAnimations(): void {
  const mode = settings.animations;
  if (typeof document !== "undefined") {
    const root = document.documentElement;
    root.dataset.animations = mode;
    if (motionReduced(mode, systemReducesMotion())) root.dataset.motion = "reduce";
    else delete root.dataset.motion;
  }
  try {
    localStorage.setItem(ANIMATIONS_KEY, mode);
  } catch (e) {
    /* storage unavailable — non-fatal */
    swallowed("settings", "the choice of animations for the first frame was not kept", e, "warn");
  }
}

/** Whether the system's own wish is what keeps the app still now (1А, ADR 0066). */
export function stillBySystem(): boolean {
  return settings.animations === "system" && systemReducesMotion();
}

/**
 * Follow the system's answer while the app runs: the CSS guard sits on the
 * decision, and the decision changes when the user flips the system switch. The
 * main window also says, in the diagnostics, when the system is what keeps the
 * app still — at start and on a change — so "no animation on this machine" has
 * an answer in the journal. Returns the stop.
 */
export function watchMotion(main: boolean): () => void {
  const note = () => {
    if (main && stillBySystem()) {
      diag.info(
        "settings",
        "animations off: the system asks for reduced motion (Windows: Animation effects; macOS: Reduce motion); Settings → Appearance → Animations overrides it",
        { setting: settings.animations },
        { code: "reduced-motion" },
      );
    }
  };
  note();
  return onSystemMotion(() => {
    applyAnimations();
    note();
  });
}

// Persist on any change and keep the UI chrome in sync with the chosen theme.
// `$effect.root` lives for the whole app session (never torn down).
$effect.root(() => {
  $effect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
    } catch (e) {
      /* storage unavailable — non-fatal */
      swallowed("settings", "the settings were not saved: they last until the app quits", e, "warn");
    }
  });

  $effect(() => {
    applyActiveTheme();
  });

  $effect(() => {
    applyUiScale();
  });

  $effect(() => {
    applyAnimations();
  });
});
