// What the Scenarios panel remembers (ADR 0071, 0072): the folders of this
// computer the library reads recipes from, the projects pinned to its
// "Projects" group — a folder of a server of the catalog or of this computer —
// and the shipped recipes it wrote into "Mine". Settings data: a backup carries
// it, every window shares it. Pure.
import type { ProjectKind } from "./project";

export interface ProjectBookmark {
  kind: ProjectKind;
  /** The project folder, absolute. */
  root: string;
  /** The server it lies on; null — this computer. */
  serverId: string | null;
}

export type ScenarioTab = "library" | "runs";

/** The most folders the library reads, and the most pinned projects. */
export const MAX_SOURCES = 20;
export const MAX_BOOKMARKS = 50;

const absolute = (p: string): boolean => p.startsWith("/") || /^[A-Za-z]:[\\/]/.test(p) || p.startsWith("\\\\");

/** Recipe folders as stored: absolute paths, each once. */
export function sanitizeSources(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  const out: string[] = [];
  for (const x of v) {
    if (typeof x !== "string") continue;
    const p = x.trim();
    if (p && absolute(p) && !out.includes(p)) out.push(p);
    if (out.length >= MAX_SOURCES) break;
  }
  return out;
}

const sameBookmark = (a: ProjectBookmark, b: ProjectBookmark): boolean => a.root === b.root && a.serverId === b.serverId;

/** Pinned projects as stored: a known kind, an absolute folder, each once. */
export function sanitizeBookmarks(v: unknown): ProjectBookmark[] {
  if (!Array.isArray(v)) return [];
  const out: ProjectBookmark[] = [];
  for (const x of v) {
    if (!x || typeof x !== "object") continue;
    const o = x as Record<string, unknown>;
    if ((o.kind !== "ansible" && o.kind !== "terraform") || typeof o.root !== "string" || !absolute(o.root)) continue;
    const b: ProjectBookmark = { kind: o.kind, root: o.root, serverId: typeof o.serverId === "string" && o.serverId ? o.serverId : null };
    if (!out.some((y) => sameBookmark(y, b))) out.push(b);
    if (out.length >= MAX_BOOKMARKS) break;
  }
  return out;
}

export const sanitizeScenarioTab = (v: unknown): ScenarioTab => (v === "runs" ? "runs" : "library");

// ── The folders of the list (ADR 0091) ────────────────────────────────────────

/** A folder the user made in the Scenarios list: membership only — files stay where they are. */
export interface LibraryFolder {
  id: string;
  name: string;
  /** The folder it is in; null — the root of the list. */
  parent: string | null;
}

/** The most folders of the list, and the most things filed into them. */
export const MAX_LIB_FOLDERS = 100;
export const MAX_LIB_MEMBERS = 2000;
/** A parent chain shorter than this many levels, the folder itself counted. */
const MAX_LIB_DEPTH = 8;

const FOLDER_ID = /^[\w-]{1,64}$/;

/** A folder name as stored: trimmed, without control characters, not empty, not long. */
function folderNameOf(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const name = v.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 80);
  return name || null;
}

/**
 * The folders of the list as stored: an id each once, a name that reads, a
 * parent that is in the list. A parent that is gone, loops, or runs deeper than
 * `MAX_LIB_DEPTH` lifts the folder to the root — nothing of the list disappears
 * because its folder could not be placed.
 */
export function sanitizeFolders(v: unknown): LibraryFolder[] {
  if (!Array.isArray(v)) return [];
  const out: LibraryFolder[] = [];
  const seen = new Set<string>();
  for (const x of v) {
    if (!x || typeof x !== "object") continue;
    const o = x as Record<string, unknown>;
    const id = typeof o.id === "string" ? o.id : "";
    const name = folderNameOf(o.name);
    if (!FOLDER_ID.test(id) || !name || seen.has(id)) continue;
    out.push({ id, name, parent: typeof o.parent === "string" && o.parent ? o.parent : null });
    seen.add(id);
    if (out.length >= MAX_LIB_FOLDERS) break;
  }
  const at = new Map(out.map((f) => [f.id, f]));
  // Walk the chain as it came, before any lifting below changes it.
  const was = new Map(out.map((f) => [f.id, f.parent]));
  // A parent that is gone, or a chain that loops or runs deeper than the list
  // holds, ends at the root — the folder stays, its place does not.
  for (const f of out) {
    const seenIds = new Set([f.id]);
    let p = f.parent;
    let depth = 0;
    while (p !== null) {
      // Taking `p` in would make the chain `depth + 2` levels deep.
      if (!at.has(p) || seenIds.has(p) || depth + 2 >= MAX_LIB_DEPTH) {
        f.parent = null;
        break;
      }
      seenIds.add(p);
      depth++;
      p = was.get(p) ?? null;
    }
  }
  return out;
}

/** What is filed where, as stored: a key each, the id of a folder that is there. */
export function sanitizeMembers(v: unknown, folders: readonly LibraryFolder[]): Record<string, string> {
  if (!v || typeof v !== "object" || Array.isArray(v)) return {};
  const ids = new Set(folders.map((f) => f.id));
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(v as Record<string, unknown>).slice(0, MAX_LIB_MEMBERS)) {
    if (!key || key.length > 1024) continue;
    if (typeof value !== "string" || !ids.has(value)) continue;
    out[key] = value;
    if (Object.keys(out).length >= MAX_LIB_MEMBERS) break;
  }
  return out;
}

/** Whether the project is pinned. */
export const isPinned = (list: readonly ProjectBookmark[], b: ProjectBookmark): boolean => list.some((y) => sameBookmark(y, b));

/** The list with the project pinned, or unpinned when it was. */
export function togglePin(list: readonly ProjectBookmark[], b: ProjectBookmark): ProjectBookmark[] {
  return isPinned(list, b) ? list.filter((y) => !sameBookmark(y, b)) : [...list, b].slice(-MAX_BOOKMARKS);
}

/** The last segment of a folder: how a project is named in a list. */
export function folderName(root: string): string {
  const parts = root.split(/[\\/]+/).filter(Boolean);
  return parts[parts.length - 1] ?? root;
}

/**
 * What the app remembers of a shipped file it wrote into "Mine": the
 * fingerprint of the text written and its language. `hash: ""` — a file of that
 * name was already the user's when the build came: never the app's to write.
 */
export interface SeedMark {
  hash: string;
  lang: string;
}

export type SeedState = Record<string, SeedMark>;

/** The marks as stored: library file names, each with a fingerprint and a language. */
export function sanitizeSeeded(v: unknown): SeedState {
  if (!v || typeof v !== "object" || Array.isArray(v)) return {};
  const out: SeedState = {};
  for (const [file, mark] of Object.entries(v as Record<string, unknown>).slice(0, 200)) {
    if (!/^[\w.-]+\.(sh|ya?ml)$/.test(file) || !mark || typeof mark !== "object") continue;
    const m = mark as Record<string, unknown>;
    if (typeof m.hash !== "string" || typeof m.lang !== "string" || m.hash.length > 32 || m.lang.length > 16) continue;
    out[file] = { hash: m.hash, lang: m.lang };
  }
  return out;
}

// ── What a run is remembered by (ADR 0093) ───────────────────────────────────

/** The most recipes whose last ask is kept, the most parameters each, and the longest a remembered value. */
export const MAX_LAST_RECIPES = 200;
export const MAX_LAST_PARAMS = 40;
export const MAX_LAST_VALUE = 512;

const recordOf = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

/** The last values of each recipe as stored: plain strings within their size. A secret is never among them — it is not written, not stripped here. */
export function sanitizeScenarioValues(v: unknown): Record<string, Record<string, string>> {
  const out: Record<string, Record<string, string>> = {};
  for (const [rid, params] of Object.entries(recordOf(v)).slice(0, MAX_LAST_RECIPES)) {
    if (!rid || rid.length > 1024) continue;
    const inner: Record<string, string> = {};
    for (const [name, value] of Object.entries(recordOf(params)).slice(0, MAX_LAST_PARAMS)) {
      if (typeof value !== "string" || value.length > MAX_LAST_VALUE) continue;
      inner[name] = value;
    }
    out[rid] = inner;
  }
  return out;
}

/** The last servers of each recipe as stored: id lists within their count. */
export function sanitizeScenarioTargets(v: unknown): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const [rid, ids] of Object.entries(recordOf(v)).slice(0, MAX_LAST_RECIPES)) {
    if (!rid || rid.length > 1024 || !Array.isArray(ids)) continue;
    out[rid] = ids.filter((x): x is string => typeof x === "string" && x !== "").slice(0, 100);
  }
  return out;
}

/** Who a recipe ran as the last time: the login, or sudo (a password is nobody's to remember). */
export type RunAs = "user" | "sudo";

/** The last «Run as» of each recipe as stored. */
export function sanitizeScenarioElevation(v: unknown): Record<string, RunAs> {
  const out: Record<string, RunAs> = {};
  for (const [rid, value] of Object.entries(recordOf(v)).slice(0, MAX_LAST_RECIPES)) {
    if (!rid || rid.length > 1024) continue;
    if (value === "user" || value === "sudo") out[rid] = value;
  }
  return out;
}

// ── Quick scenarios (ADR 0093) ────────────────────────────────────────────────

/** The most quick scenarios one row holds. */
export const MAX_QUICK_RECIPES = 10;

/** The quick scenarios of a row of the server tree (`server:<id>` or `folder:<path>`) as stored: recipe ids. */
export function sanitizeQuickRecipes(v: unknown): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const [key, ids] of Object.entries(recordOf(v)).slice(0, 200)) {
    if (!key || key.length > 1024 || !Array.isArray(ids)) continue;
    const list = ids.filter((x): x is string => typeof x === "string" && x !== "").slice(0, MAX_QUICK_RECIPES);
    if (list.length) out[key] = list;
  }
  return out;
}

// ── Schedules (ADR 0094) ──────────────────────────────────────────────────────

/** A recipe's schedule: when it runs, where and as whom — never a value of a parameter, secret or not. */
export interface ScenarioSchedule {
  id: string;
  /** The recipe's file path in the library. */
  recipeId: string;
  /** Five fields, or a `@macro`. */
  cron: string;
  mode: "check" | "apply";
  /** The login, or sudo — a sudo password cannot be asked for (ADR 0094). */
  elevation: RunAs;
  servers: string[];
  enabled: boolean;
  /** Why it was switched off at its tick: re-checked before every run. */
  offWhy: string | null;
}

/** The most schedules. */
export const MAX_SCHEDULES = 50;

/** The schedules as stored: whole records, each field within its size. */
export function sanitizeSchedules(v: unknown): ScenarioSchedule[] {
  if (!Array.isArray(v)) return [];
  const out: ScenarioSchedule[] = [];
  for (const x of v) {
    const o = recordOf(x);
    const id = typeof o.id === "string" ? o.id : "";
    const recipeId = typeof o.recipeId === "string" ? o.recipeId : "";
    const cron = typeof o.cron === "string" ? o.cron.slice(0, 100) : "";
    if (!FOLDER_ID.test(id) || !recipeId || !cron) continue;
    out.push({
      id,
      recipeId,
      cron,
      mode: o.mode === "check" ? "check" : "apply",
      elevation: o.elevation === "sudo" ? "sudo" : "user",
      servers: Array.isArray(o.servers) ? o.servers.filter((s): s is string => typeof s === "string" && s !== "").slice(0, 100) : [],
      enabled: o.enabled === true,
      offWhy: typeof o.offWhy === "string" && o.offWhy ? o.offWhy.slice(0, 200) : null,
    });
    if (out.length >= MAX_SCHEDULES) break;
  }
  return out;
}
