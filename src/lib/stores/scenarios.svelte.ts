// Scenarios (ADR 0071, 0072): the library — the user's recipes and playbooks,
// the shipped ones written into "Mine" once, the projects found in the folders
// the user added — the runs of recipes on servers of the catalog, and — per
// session that is the host of a project or of a playbook run — the playbook run
// being watched and the Terraform plan being read. The one owner of the
// backend's scenario commands (`vterm/owned-imports`): a recipe reaches a
// server, and a project's checks run, only through here.
//
// What a run does on a server is the server's answer; what is shown of it is
// the store's: the per-host state, the line that tells it, the whole output on
// request. `ansible-playbook` and `terraform plan/apply` run in the tab's
// terminal — the page types them; this store only watches what they leave in
// the run's temporary folder, and removes that folder when it is done with it.

import {
  connectionFiles,
  readLocalText,
  localMkdir,
  sftpMkdir,
  sftpWriteText,
  writeLocalText,
  iacCleanup,
  iacRead,
  iacRun,
  iacTemp,
  projectDelete,
  projectImport,
  recipeDelete,
  recipeRun,
  recipeSave,
  recipesScan,
  scenarioRunsLoad,
  scenarioRunsSave,
  sftpCancel,
  sudoCheck,
  type Elevation,
  type RecipeScan,
  type RunRecord,
} from "../api";
import { isProdServer } from "../ai/aiexec";
import { diag, orNull, swallow, swallowed } from "../api/diag";
import { REFUSAL_TITLE, sudoAnswer, triedNote, type SudoAnswer } from "../sudo/sudo";
import { parentOf, joinPath } from "../files/fspath";
import { isPinned, togglePin, type ProjectBookmark } from "../scenarios/bookmarks";
import { currentLocale, DEFAULT_LOCALE, isLocale, resolve, type MessageKey } from "../i18n";
import { loadYaml, parseYaml } from "../pipeline/yamldoc";
import { settings } from "../settings/settings.svelte";
import { notifyError, notifySuccess } from "../stores/toasts.svelte";
import { readPlaybook, readRequirements, installedCollections, type Playbook } from "../scenarios/ansibleplay";
import { COLLECTOR_FILE, EVENTS_FILE, CATALOG_INVENTORY_FILE, carriedName } from "../scenarios/ansibleargv";
import { emptyRun, feedRun, runEnded, type AnsibleRun } from "../scenarios/ansibleevents";
import { parseIniInventory, parseInventoryJson, type Inventory } from "../scenarios/inventory";
import { cfgInventory, inventoryCandidates, playbookCandidate, projectSigns, type ProjectKind } from "../scenarios/project";
import { insideDir, projectEntries, projectKey } from "../scenarios/libtree";
import { dueSchedules, minuteKey, resolveScheduleServers, scheduleProblem } from "../scenarios/schedules";
import {
  foundProjects,
  isPlaybookFile,
  isRecipeFile,
  itemName,
  libraryItems,
  libraryRecipe,
  restorePlan,
  seedPlan,
  type FoundProject,
  type LibraryItem,
  type LibraryRecipe,
  type SeedPlan,
  type Translate,
} from "../scenarios/recipelib";
import { checkVerdict, recipeScript, summaryLine, withHeader, type RecipeMeta, type RecipeMode } from "../scenarios/recipe";
import { lockedProviders, readProject, varFiles, type TfProject } from "../scenarios/tfproject";
import { parsePlan, showArgv, type TfPlan } from "../scenarios/tfplan";
import { SCAFFOLD_DIRS, scaffoldFiles } from "../scenarios/scaffold";
import COLLECTOR from "../scenarios/vterm_events.py?raw";
import type { ServerProfile } from "../types";

const SOURCE = "scenarios";
/** How many servers a recipe runs on at once. */
export const PARALLEL = 6;
/** A check answers quickly; an apply may install things. */
const CHECK_SECS = 180;
const APPLY_SECS = 1800;
/** The most of a host's output kept for the run's view. */
const OUTPUT_MAX = 64 * 1024;
/** The most of a project's file read for its overview. */
const READ_MAX = 512 * 1024;

// ── The library ───────────────────────────────────────────────────────────────

let scan = $state.raw<RecipeScan | null>(null);
let items = $state.raw<LibraryItem[]>([]);
/** Whether a read of the library has succeeded at least once: a schedule is judged only against a library that was read. */
let libraryRead = false;
let found = $state.raw<FoundProject[]>([]);
let notPlaybooks = $state(0);
let scanning = $state(false);
let scanError = $state<string | null>(null);
/** The read in flight. */
let reading: Promise<void> | null = null;
/** A read was asked for while one was in flight: that one may have started before what asks now was written. */
let again = false;

export interface Library {
  /** The app's folder ("Mine"): recipes and playbooks. */
  own: LibraryItem[];
  /** The folders the user added. */
  sources: LibraryItem[];
  /** Projects found in those folders (ADR 0072). */
  projects: FoundProject[];
  /** YAML that parsed and is not a playbook — not shown, counted. */
  notPlaybooks: number;
  scan: RecipeScan | null;
}

/** The library as last read. */
export function library(): Library {
  return {
    own: items.filter((r) => r.origin === "own"),
    sources: items.filter((r) => r.origin === "source"),
    projects: found,
    notPlaybooks,
    scan,
  };
}

export const libraryLoading = (): boolean => scanning;
export const libraryError = (): string | null => scanError;

/** The dictionary of one language, for the text written into "Mine". */
const dictionaryOf =
  (lang: string): Translate =>
  (key) =>
    resolve(isLocale(lang) ? lang : DEFAULT_LOCALE, key as MessageKey);

/** "Mine" as the scan found it: file name → text. */
const ownFiles = (s: RecipeScan): Map<string, string> => new Map(s.files.filter((f) => f.dir === s.dir).map((f) => [f.name, f.text]));

/**
 * Write a plan's files into "Mine" and remember them. A name another window
 * took meanwhile (`dest-exists`) is that window's write — the same text. The
 * number written.
 */
async function writeShipped(plan: SeedPlan): Promise<number> {
  let written = 0;
  for (const w of plan.writes) {
    try {
      await recipeSave(w.file, w.text, w.replace);
      written++;
    } catch (e) {
      if (!/dest-exists/.test(String(e))) throw e;
    }
  }
  settings.scenarioSeeded = plan.seeded;
  return written;
}

/**
 * The shipped recipes and playbooks into "Mine" (ADR 0072): the new ones once,
 * the ones still as written anew when this build changed them. True when a
 * file was written.
 */
async function seedShipped(s: RecipeScan): Promise<boolean> {
  const plan = seedPlan(ownFiles(s), settings.scenarioSeeded, currentLocale(), dictionaryOf);
  if (!plan.writes.length) {
    if (JSON.stringify(plan.seeded) !== JSON.stringify(settings.scenarioSeeded)) settings.scenarioSeeded = plan.seeded;
    return false;
  }
  const fresh = plan.writes.filter((w) => !w.replace).length;
  const written = await writeShipped(plan);
  diag.info(SOURCE, "the shipped recipes were written into Mine", { written, fresh, updated: plan.writes.length - fresh });
  return written > 0;
}

/** Take a scan: the YAML parsed (the parser is loaded only when there is YAML), the items and projects told. */
async function take(next: RecipeScan): Promise<void> {
  const Y = next.files.some((f) => isPlaybookFile(f.name)) ? await loadYaml() : null;
  const read = Y
    ? (text: string) => {
        const doc = parseYaml(Y, text);
        return { value: doc.value, error: doc.error ? `${doc.error.line}: ${doc.error.message}` : null };
      }
    : null;
  const out = libraryItems(next, read);
  scan = next;
  items = out.items;
  notPlaybooks = out.notPlaybooks;
  found = foundProjects(next);
  libraryRead = true;
}

/**
 * Read the library again: the app's folder and the sources of the settings;
 * the shipped files into "Mine" first. One read at a time — one asked for
 * while another is in flight follows it, and who asked waits for the end.
 */
export function loadLibrary(): Promise<void> {
  if (reading) {
    again = true;
    return reading;
  }
  reading = readLibrary().finally(() => {
    reading = null;
  });
  return reading;
}

async function readLibrary(): Promise<void> {
  scanning = true;
  try {
    do {
      again = false;
      let next = await recipesScan(settings.scenarioSources);
      if (await seedShipped(next)) next = await recipesScan(settings.scenarioSources);
      await take(next);
      scanError = null;
    } while (again);
  } catch (e) {
    scanError = String(e);
  } finally {
    scanning = false;
  }
}

/**
 * The editor saved the local file `path` (ADR 0092): a recipe or a playbook
 * that lies where the library reads — its own folder or a source's — and the
 * library reads again, so that the list and the card stand by the file and not
 * by their last read. Another file is not the library's: nothing is read.
 */
export function libraryFileSaved(path: string): Promise<void> {
  const name = path.split(/[\\/]/).pop() ?? path;
  if (!isRecipeFile(name) && !isPlaybookFile(name)) return Promise.resolve();
  return [scan?.dir, ...settings.scenarioSources].some((dir) => insideDir(path, dir ?? "")) ? loadLibrary() : Promise.resolve();
}

/** "Bring back the shipped ones": every shipped file "Mine" lacks, in the reader's language. The number written. */
export async function restoreShipped(): Promise<number> {
  const now = await recipesScan(settings.scenarioSources);
  const lang = currentLocale();
  const written = await writeShipped(restorePlan(ownFiles(now), settings.scenarioSeeded, lang, dictionaryOf(lang)));
  diag.info(SOURCE, "the shipped recipes were brought back into Mine", { written });
  await loadLibrary();
  return written;
}

/** Save a recipe or a playbook into the app's folder and read the library again; its path. */
export async function saveRecipe(name: string, text: string, replace = false): Promise<string> {
  const path = await recipeSave(name, text, replace);
  await loadLibrary();
  return path;
}

/**
 * Rewrite the header of a recipe of "Mine" from its form (ADR 0092). The one
 * place besides the seeding that may write over a file of "Mine"
 * (`scenarios.guard`): a source folder is the user's, and is edited in the
 * editor alone. The body is the file's as it stands — read here, not taken
 * from the library's last read: the editor may have saved over the file since,
 * and a remembered body would undo what it wrote. Not readable — nothing is
 * written: a file that is gone is not brought back.
 */
export async function saveRecipeHeader(item: LibraryRecipe, meta: RecipeMeta): Promise<void> {
  if (item.origin !== "own") throw new Error("not a recipe of Mine");
  try {
    const header = withHeader(await readRecipeFile(item), meta);
    await recipeSave(item.file, header, true);
  } catch (e) {
    diag.warn(SOURCE, "a recipe's description was not saved", { file: item.file, error: String(e) }, { code: "recipe-header" });
    throw e;
  }
  diag.info(SOURCE, "a recipe's description was saved", { file: item.file });
  await loadLibrary();
}

/**
 * The text of a recipe's file as it stands now. `read_local_text` hands the
 * text with LF and the file's line endings apart: they are put back, so that
 * a CRLF file keeps them (ADR 0092).
 */
async function readRecipeFile(item: LibraryRecipe): Promise<string> {
  const file = await readLocalText(item.id, 64 * 1024);
  return file.eol === "crlf" ? file.content.replace(/\n/g, "\r\n") : file.content;
}

/**
 * The recipe as its file stands now, for its description to be edited
 * (ADR 0092): read again, whatever the library read last — the editor may
 * have saved over it since. Not readable — gone, or not a text any more — the
 * library's copy stands in, and a warn; the save reads the file again, and
 * writes over nothing it could not read.
 */
export async function recipeAsItStands(item: LibraryRecipe): Promise<LibraryRecipe> {
  try {
    return libraryRecipe(item.origin, item.file, item.dir, item.id, await readRecipeFile(item));
  } catch (e) {
    swallowed(SOURCE, "the recipe was not read as it stands", e, "warn");
    return item;
  }
}

/** Delete a recipe or a playbook of the app's folder and read the library again. */
export async function deleteRecipe(path: string): Promise<void> {
  await recipeDelete(path);
  await loadLibrary();
}

/** What a folder of this computer is: a project's kind, or null — none. */
export async function projectKindOf(dir: string): Promise<ProjectKind | null> {
  const entries = await connectionFiles(null, READ_MAX).list(dir);
  return projectSigns(entries)?.kind ?? null;
}

// ── The playbooks of a project (ADR 0091) ─────────────────────────────────────

/** The most playbook files a project of the list shows. */
const MAX_PROJECT_PLAYBOOKS = 50;

let playbooks = $state.raw<Record<string, string[] | null>>({});

/** Each project's playbook file names by `projectKey`; null — its place is not reachable. */
export const projectPlaybooks = (): Record<string, string[] | null> => playbooks;

/** The playbook file names a project's root holds, alphabetically, to its limit. */
function topPlaybooks(entries: readonly { name: string; isDir: boolean }[]): string[] {
  return entries
    .filter((e) => !e.isDir && isPlaybookFile(e.name))
    .map((e) => e.name)
    .sort((a, b) => a.localeCompare(b))
    .slice(0, MAX_PROJECT_PLAYBOOKS);
}

/**
 * The playbook file names of every project of the list: a found one from the
 * library's scan, a pinned one of this computer read once, a pinned one on a
 * server only through a session already open (`openSessionOf` — null when
 * there is none). A place that could not be read is null with a warn naming
 * it; nothing of what was read is kept beyond the file names.
 */
export async function loadProjectPlaybooks(openSessionOf: (serverId: string) => string | null): Promise<void> {
  const scanFolders = new Map((scan?.folders ?? []).map((f) => [f.path, f.entries] as const));
  const next: Record<string, string[] | null> = {};
  for (const e of projectEntries(settings.scenarioProjects, found)) {
    const key = projectKey(e.b);
    if (e.source !== null) {
      next[key] = topPlaybooks(scanFolders.get(e.b.root) ?? []);
      continue;
    }
    // This computer is always there; a server only through a session already open.
    const sid = e.b.serverId === null ? "" : openSessionOf(e.b.serverId);
    if (sid === null) {
      next[key] = null;
      continue;
    }
    try {
      next[key] = topPlaybooks(await connectionFiles(sid === "" ? null : sid, READ_MAX).list(e.b.root));
    } catch {
      next[key] = null;
      diag.warn(SOURCE, "a project's playbooks were not listed", { root: e.b.root, server: e.b.serverId }, { code: "project-unlisted" });
    }
  }
  playbooks = next;
}

// ── The library's projects (ADR 0095) ─────────────────────────────────────────

/** Whether a project's root lies in the library's projects folder: the copy the app owns. */
export const isLibraryProject = (root: string): boolean => insideDir(root, scan?.projectsDir ?? "");

/**
 * Copy a folder of this computer into the library's projects folder (ADR 0095)
 * and pin it there; the copy's root. The original stays where it is — the
 * copy is what `.git` and `node_modules` are left out of.
 */
export async function importProjectIntoLibrary(src: string): Promise<string> {
  const res = await projectImport(src, "");
  diag.info(SOURCE, "a project was copied into the library", { root: res.root, files: res.files }, { code: "project-import" });
  return res.root;
}

/** Delete a project of the library's folder — the copy an import made — and read the library again. */
export async function deleteLibraryProject(root: string): Promise<void> {
  await projectDelete(root);
  await loadLibrary();
}

/**
 * Write a new Ansible project into the library's projects folder (ADR 0095) and
 * pin it there; its root. A project of the library runs on this computer, so
 * its inventory answers here.
 */
export async function scaffoldLibraryProject(name: string, inventory: string): Promise<string> {
  const dir = scan?.projectsDir;
  if (!dir) throw new Error("the library was not read yet");
  const root = await scaffoldAnsibleProject("", true, dir, name, inventory);
  const b: ProjectBookmark = { kind: "ansible", root, serverId: null };
  if (!isPinned(settings.scenarioProjects, b)) settings.scenarioProjects = togglePin(settings.scenarioProjects, b);
  return root;
}

// ── Runs of a recipe ──────────────────────────────────────────────────────────

export type HostState =
  | "waiting"
  | "connecting"
  | "checking"
  | "running"
  | "same"
  | "change"
  | "ok"
  | "skipped"
  | "failed"
  | "stopped";

export interface RunHost {
  serverId: string;
  alias: string;
  prod: boolean;
  sessionId: string | null;
  state: HostState;
  /** The line the answer is told by. */
  summary: string;
  output: string;
  exit: number | null;
  cancelId: string;
}

export interface RecipeRunRecord {
  id: string;
  recipeId: string;
  name: string;
  mode: RecipeMode;
  startedAt: number;
  endedAt: number | null;
  stopping: boolean;
  /** Where the run came from: the card, or a schedule (ADR 0094). */
  origin: "manual" | "schedule";
  /** False — a record of the history file (ADR 0093): how it ended, nothing live in it. */
  live: boolean;
  hosts: RunHost[];
}

let runs = $state.raw<RecipeRunRecord[]>([]);

/** A host's run is over. */
export const hostDone = (s: HostState): boolean => ["same", "change", "ok", "skipped", "failed", "stopped"].includes(s);

function patchRun(id: string, f: (r: RecipeRunRecord) => RecipeRunRecord): void {
  runs = runs.map((r) => (r.id === id ? f(r) : r));
}

function patchHost(runId: string, serverId: string, patch: Partial<RunHost>): void {
  patchRun(runId, (r) => ({ ...r, hosts: r.hosts.map((h) => (h.serverId === serverId ? { ...h, ...patch } : h)) }));
}

const runOf = (id: string) => runs.find((r) => r.id === id) ?? null;

export interface RecipeRunSpec {
  recipe: LibraryRecipe;
  /** The name the run is shown and recorded under (built-in ones in the reader's language). */
  name: string;
  values: Record<string, string>;
  servers: { server: ServerProfile; prod: boolean }[];
  mode: RecipeMode;
  elevation: Elevation;
  /** A schedule's run (ADR 0094): recorded as such, its events carry the id. */
  origin?: "manual" | "schedule";
  scheduleId?: string;
  /** A sudo password typed for this run, kept only for it: given to a server's
   *  sudo only where its own — saved, or its login's — does not work (ADR 0073). */
  password: string | null;
}

/** What sudo answered on a host, as the host's line says it. */
function sudoSummary(answer: SudoAnswer): string {
  if (answer.kind === "refused") return `${resolve(currentLocale(), REFUSAL_TITLE[answer.why])}${answer.said ? ` — ${answer.said}` : ""}`;
  if (answer.kind === "wrong") return resolve(currentLocale(), "sudo.wrongPassword");
  return resolve(currentLocale(), triedNote(answer.tried) ?? "sudo.badge.password");
}

/** The session of a server: one already open, or one the page opens for the run. */
export type EnsureSession = (serverId: string) => Promise<string>;

const tail = (s: string): string => (s.length > OUTPUT_MAX ? s.slice(s.length - OUTPUT_MAX) : s);

async function runOnHost(runId: string, host: RunHost, spec: RecipeRunSpec, ensure: EnsureSession): Promise<void> {
  const meta = spec.recipe.meta!;
  const stopped = () => runOf(runId)?.stopping === true;
  patchHost(runId, host.serverId, { state: "connecting" });
  let sid: string;
  try {
    sid = await ensure(host.serverId);
  } catch (e) {
    patchHost(runId, host.serverId, { state: "failed", summary: String(e) });
    return;
  }
  if (stopped()) {
    patchHost(runId, host.serverId, { state: "stopped", sessionId: sid });
    return;
  }
  const run = (mode: RecipeMode) =>
    recipeRun(sid, {
      name: spec.name,
      mode,
      script: recipeScript(spec.recipe.text, meta, spec.values, mode),
      elevation: spec.elevation,
      timeoutSecs: mode === "check" ? CHECK_SECS : APPLY_SECS,
      cancelId: host.cancelId,
    });
  // sudo with a password: the server's own first; the typed one only where sudo
  // still asks for one. sudo's refusal comes back before the script ran.
  const exec = async (mode: RecipeMode) => {
    try {
      return await run(mode);
    } catch (e) {
      const answer = sudoAnswer(e);
      if (answer?.kind !== "password" || !spec.password) throw e;
      await sudoCheck(sid, spec.password, false);
      return run(mode);
    }
  };
  try {
    if (spec.mode === "check" || meta.check) {
      patchHost(runId, host.serverId, { state: "checking", sessionId: sid });
      const out = await exec("check");
      const verdict = checkVerdict(out.exitCode);
      const said = { summary: summaryLine(out.stdout, out.stderr), output: tail(out.stdout + out.stderr), exit: out.exitCode };
      if (spec.mode === "check") {
        patchHost(runId, host.serverId, { ...said, state: verdict === "error" ? "failed" : verdict });
        return;
      }
      if (verdict === "same") {
        patchHost(runId, host.serverId, { ...said, state: "skipped" });
        return;
      }
      if (verdict === "error") {
        patchHost(runId, host.serverId, { ...said, state: "failed" });
        return;
      }
      if (stopped()) {
        patchHost(runId, host.serverId, { ...said, state: "stopped" });
        return;
      }
    }
    patchHost(runId, host.serverId, { state: "running", sessionId: sid });
    const out = await exec("apply");
    patchHost(runId, host.serverId, {
      state: out.exitCode === 0 ? "ok" : "failed",
      summary: summaryLine(out.stdout, out.stderr),
      output: tail(out.stdout + out.stderr),
      exit: out.exitCode,
    });
  } catch (e) {
    const text = String(e);
    const answer = sudoAnswer(e);
    patchHost(
      runId,
      host.serverId,
      /cancelled/.test(text) ? { state: "stopped" } : { state: "failed", summary: answer ? sudoSummary(answer) : text },
    );
  }
}

/**
 * Run a recipe on servers of the catalog: a check, an apply after a check that
 * says it would change something, or an apply alone for a recipe that cannot
 * check. `PARALLEL` servers at a time; each one's session comes from `ensure`.
 */
export async function startRecipeRun(spec: RecipeRunSpec, ensure: EnsureSession): Promise<string> {
  const id = crypto.randomUUID();
  const origin = spec.origin ?? "manual";
  const record: RecipeRunRecord = {
    id,
    recipeId: spec.recipe.id,
    name: spec.name,
    mode: spec.mode,
    startedAt: Date.now(),
    endedAt: null,
    stopping: false,
    origin,
    live: true,
    hosts: spec.servers.map(({ server, prod }) => ({
      serverId: server.id,
      alias: server.alias,
      prod,
      sessionId: null,
      state: "waiting",
      summary: "",
      output: "",
      exit: null,
      cancelId: `recipe:${id}:${server.id}`,
    })),
  };
  runs = [record, ...runs];
  rememberAsk(spec);
  diag.info(SOURCE, origin === "schedule" ? "scheduled recipe run started" : "recipe run started", {
    recipe: spec.name,
    mode: spec.mode,
    servers: spec.servers.length,
    origin,
    schedule: spec.scheduleId ?? null,
  });
  const queue = [...record.hosts];
  const worker = async () => {
    for (let h = queue.shift(); h; h = queue.shift()) await runOnHost(id, h, spec, ensure);
  };
  void Promise.all(Array.from({ length: Math.min(PARALLEL, queue.length) }, worker)).then(async () => {
    const done = runOf(id);
    patchRun(id, (r) => ({ ...r, endedAt: Date.now() }));
    const failed = done?.hosts.filter((h) => h.state === "failed").length ?? 0;
    diag[failed ? "warn" : "info"](SOURCE, origin === "schedule" ? "scheduled recipe run ended" : "recipe run ended", {
      recipe: spec.name,
      mode: spec.mode,
      servers: spec.servers.length,
      failed,
      origin,
      schedule: spec.scheduleId ?? null,
    });
    await rememberRun(runOf(id));
    notifyRunEnded(runOf(id));
  });
  return id;
}

/** Stop a run: the hosts not started yet do not start, the running ones are signalled. */
export function stopRecipeRun(id: string): void {
  const run = runOf(id);
  if (!run || run.endedAt !== null) return;
  patchRun(id, (r) => ({ ...r, stopping: true }));
  for (const h of run.hosts) {
    if (h.state === "waiting") patchHost(id, h.serverId, { state: "stopped" });
    else if (!hostDone(h.state)) void sftpCancel(h.cancelId).catch(swallow(SOURCE, "a recipe run was not told to stop", "warn"));
  }
}

// ── The history of runs (ADR 0093) ────────────────────────────────────────────

/** The most runs the history keeps (mirror of `scenarios::MAX_RUN_HISTORY`). */
export const MAX_RUN_HISTORY = 200;

let history = $state.raw<RunRecord[]>([]);
let historyRead = false;

/** A record of the history as the runs view shows it: like a live run with nothing live in it. */
function historyRun(h: RunRecord): RecipeRunRecord {
  return {
    id: h.id,
    recipeId: h.recipeId,
    name: h.name,
    mode: h.mode,
    startedAt: h.startedAt,
    endedAt: h.endedAt,
    stopping: false,
    origin: h.origin,
    live: false,
    hosts: h.hosts.map((x) => ({ ...x, state: x.state as HostState, sessionId: null, output: "", cancelId: "" })),
  };
}

/** The recipe runs of this app's life and the launches before, newest first — a run this life already shows is not told twice. */
export const recipeRuns = (): RecipeRunRecord[] => {
  const liveIds = new Set(runs.map((r) => r.id));
  return [...runs, ...history.filter((h) => !liveIds.has(h.id)).map(historyRun)];
};

/** The history file, read once — when the runs are first shown. Every window reads its own copy; nothing syncs live. */
export async function loadRunHistory(): Promise<void> {
  if (historyRead) return;
  historyRead = true;
  try {
    history = await scenarioRunsLoad();
  } catch (e) {
    swallowed(SOURCE, "the run history was not read", e, "warn");
  }
}

/** A finished run into the history file: what ran and how it ended, in one line per server — the output and the values are not kept. */
async function rememberRun(run: RecipeRunRecord | null): Promise<void> {
  if (!run) return;
  const record: RunRecord = {
    id: run.id,
    recipeId: run.recipeId,
    name: run.name,
    mode: run.mode,
    startedAt: run.startedAt,
    endedAt: run.endedAt ?? Date.now(),
    origin: run.origin,
    hosts: run.hosts.map(({ serverId, alias, prod, state, summary, exit }) => ({ serverId, alias, prod, state, summary, exit })),
  };
  history = [record, ...history].slice(0, MAX_RUN_HISTORY);
  try {
    await scenarioRunsSave(history);
    diag.info(SOURCE, "recipe run history was saved", { count: history.length });
  } catch (e) {
    diag.warn(SOURCE, "recipe run history could not be saved", { error: String(e) }, { code: "runs-history" });
  }
}

/**
 * Forget the finished runs and take the history file off the disk. The panel
 * asks first: the file does not come back.
 */
export async function clearRecipeRuns(): Promise<void> {
  runs = runs.filter((r) => r.endedAt === null);
  history = [];
  try {
    await scenarioRunsSave([]);
  } catch (e) {
    swallowed(SOURCE, "the run history was not cleared", e, "warn");
  }
}

/** The run is over: one toast, its level by how it ended — and the journal keeps it (ADR 0093). */
function notifyRunEnded(run: RecipeRunRecord | null): void {
  if (!run) return;
  const ok = run.hosts.filter((h) => h.state === "ok" || h.state === "same" || h.state === "change" || h.state === "skipped").length;
  const failed = run.hosts.filter((h) => h.state === "failed").length;
  const said = resolve(currentLocale(), "scenarios.runs.doneToast", { ok, failed });
  if (failed > 0) notifyError(said, { source: "scenarios" });
  else notifySuccess(said, { source: "scenarios" });
}

// ── What a run is remembered by (ADR 0093) ───────────────────────────────────

/** `rec` with `key` set to `value`, the newest kept: at most `max` entries. */
function keepLast<T>(rec: Record<string, T>, key: string, value: T, max: number): Record<string, T> {
  const next = { ...rec };
  delete next[key];
  next[key] = value;
  const keys = Object.keys(next);
  if (keys.length > max) for (const k of keys.slice(0, keys.length - max)) delete next[k];
  return next;
}

/**
 * What the run was asked with, for the next one: the values — a secret never —
 * the servers and «Run as». The card of the recipe opens with them.
 */
function rememberAsk(spec: RecipeRunSpec): void {
  const meta = spec.recipe.meta;
  if (!meta) return;
  const values: Record<string, string> = {};
  for (const p of meta.params) {
    if (p.type === "secret") continue;
    const v = spec.values[p.name] ?? "";
    if (v !== "") values[p.name] = v.slice(0, 512);
  }
  settings.scenarioValues = keepLast(settings.scenarioValues, spec.recipe.id, values, 200);
  settings.scenarioTargets = keepLast(settings.scenarioTargets, spec.recipe.id, spec.servers.map((s) => s.server.id), 200);
  // A sudo password is nobody's to remember: the last «Run as» keeps plain sudo.
  const as = spec.elevation === "sudoPassword" ? "sudo" : spec.elevation;
  settings.scenarioElevation = keepLast(settings.scenarioElevation, spec.recipe.id, as, 200);
}

// ── Opening a recipe with targets picked (ADR 0093) ──────────────────────────

let pickRequest = $state.raw<{ seq: number; at: number; recipeId: string; serverIds: string[] } | null>(null);

/**
 * Ask the panel to show a recipe with servers picked — from ⌘K, a quick
 * scenario of a row, or «Repeat» of a run. Nothing is run: the card's own
 * questions stand.
 */
export function requestRecipePick(recipeId: string, serverIds: readonly string[]): void {
  pickRequest = { seq: (pickRequest?.seq ?? 0) + 1, at: Date.now(), recipeId, serverIds: [...serverIds] };
}

/** The pending ask, consumed by the panel; `seq` grows with every ask, `at` says when — a panel born later than the ask leaves it alone. */
export const recipePickRequest = (): { seq: number; at: number; recipeId: string; serverIds: string[] } | null => pickRequest;

// ── Schedules (ADR 0094) ──────────────────────────────────────────────────────

/** The minute each schedule last ran on, so one minute never starts one twice. */
let scheduleFired = $state.raw<ReadonlyMap<string, number>>(new Map());

/**
 * The schedules whose minute came (ADR 0094): the page calls this once a
 * minute, the main window alone. Everything is re-checked before a run — a
 * server that became prod, a recipe gone or broken switches the schedule off
 * with the reason said, a warn written; a missed minute is not caught up.
 */
export async function tickSchedules(now: Date, catalog: readonly ServerProfile[], ensure: EnsureSession): Promise<void> {
  // Before the library's first read there is nothing to judge a recipe by —
  // disabling schedules for a library nobody has read yet would be the tick
  // eating itself. The next minute tries again.
  if (!libraryRead) return;
  const fired = new Map(scheduleFired);
  const due = dueSchedules(settings.scenarioSchedules, now, scheduleFired);
  // Prod is what the run flow says it is — the flag or the tag (aiexec).
  const flags = catalog.map((x) => ({ id: x.id, prod: isProdServer(x) }));
  for (const s of due) {
    fired.set(s.id, minuteKey(now));
    const recipe = items.find((r): r is LibraryRecipe => r.id === s.recipeId && r.kind === "recipe") ?? null;
    const servers = resolveScheduleServers(s, flags);
    const why = scheduleProblem(recipe, servers, s.mode, s.elevation);
    if (why !== null) {
      settings.scenarioSchedules = settings.scenarioSchedules.map((x) => (x.id === s.id ? { ...x, enabled: false, offWhy: why } : x));
      diag.warn(SOURCE, "a scheduled recipe run was skipped", { schedule: s.id, recipe: s.recipeId, why }, { code: "schedule-skipped" });
      continue;
    }
    const values: Record<string, string> = settings.scenarioValues[s.recipeId] ?? {};
    await startRecipeRun(
      {
        recipe: recipe!,
        name: itemName(recipe!),
        values,
        servers: servers.flatMap((x) => {
          const server = catalog.find((c) => c.id === x.id);
          return server ? [{ server, prod: x.prod }] : [];
        }),
        mode: s.mode,
        elevation: s.elevation,
        password: null,
        origin: "schedule",
        scheduleId: s.id,
      },
      ensure,
    );
  }
  scheduleFired = fired;
}

// ── An Ansible project ────────────────────────────────────────────────────────

export interface PlaybookEntry {
  file: string;
  book: Playbook;
}

export interface AnsibleOverview {
  root: string;
  /** The project's `ansible.cfg`, when it has one. */
  config: string | null;
  playbooks: PlaybookEntry[];
  /** YAML files at the top that did not read as playbooks. */
  unreadable: string[];
  /** The inventory paths the project names (absolute). */
  inventories: string[];
  inventory: Inventory | null;
  /** Read by `ansible-inventory` itself, or from a file by hand. */
  inventorySource: "ansible" | "file" | null;
  inventoryError: string | null;
  /** `ansible-playbook --version`'s first line; null when it is not installed (`installed: false`). */
  version: string | null;
  installed: boolean;
  requirements: { collections: string[]; roles: string[] };
  /** Collections asked for and not installed; null — not known. */
  missing: string[] | null;
  /**
   * A playbook of the library (ADR 0072) rather than a project: its file on
   * this computer and its text — copied into the run's folder when the run is
   * on a server.
   */
  library: { path: string; text: string } | null;
}

const MAX_PLAYBOOKS = 16;

/** Read an Ansible project: its playbooks, inventory, what it needs and whether Ansible is there. */
export async function loadAnsibleProject(sessionId: string, local: boolean, root: string): Promise<AnsibleOverview> {
  const files = connectionFiles(local ? null : sessionId, READ_MAX);
  const entries = await files.list(root);
  const names = entries.map((e) => e.name);
  const Y = await loadYaml();
  const config = names.includes("ansible.cfg") ? joinPath(root, "ansible.cfg") : null;
  const cfgText = config ? await files.read(config).catch(orNull(SOURCE, "ansible.cfg was not read")) : null;
  const playbooks: PlaybookEntry[] = [];
  const unreadable: string[] = [];
  for (const e of entries.filter((x) => !x.isDir && playbookCandidate(x.name)).slice(0, MAX_PLAYBOOKS)) {
    const text = await files.read(joinPath(root, e.name)).catch(orNull(SOURCE, "a playbook was not read"));
    const book = text === null ? null : readPlaybook(parseYaml(Y, text).value);
    if (book) playbooks.push({ file: e.name, book });
    else if (!/^(requirements|galaxy)\.ya?ml$/i.test(e.name)) unreadable.push(e.name);
  }
  playbooks.sort((a, b) => (a.file === "site.yml" ? -1 : b.file === "site.yml" ? 1 : a.file.localeCompare(b.file)));
  const reqFile = names.find((n) => /^requirements\.ya?ml$/i.test(n));
  const reqText = reqFile ? await files.read(joinPath(root, reqFile)).catch(orNull(SOURCE, "requirements.yml was not read")) : null;
  const requirements = reqText ? readRequirements(parseYaml(Y, reqText).value) : { collections: [], roles: [] };

  const inventories = inventoryCandidates(entries, cfgText ? cfgInventory(cfgText) : []).map((p) =>
    p.startsWith("/") ? p : joinPath(root, p.replace(/^\.\//, "")),
  );
  const out: AnsibleOverview = {
    root,
    config,
    playbooks,
    unreadable,
    inventories,
    inventory: null,
    inventorySource: null,
    inventoryError: null,
    version: null,
    installed: false,
    requirements,
    missing: null,
    library: null,
  };

  const version = await iacRun(sessionId, ["ansible-playbook", "--version"], config).catch(orNull(SOURCE, "ansible-playbook --version did not run"));
  out.installed = version !== null && version.exitCode === 0;
  out.version = out.installed ? (version!.stdout.split("\n")[0] ?? "").trim() : null;

  if (inventories.length && out.installed) {
    const args = ["ansible-inventory", "--list", ...inventories.flatMap((p) => ["-i", p])];
    const res = await iacRun(sessionId, args, config, 60).catch((e: unknown) => ({ stdout: "", stderr: String(e), exitCode: -1 }));
    out.inventory = res.exitCode === 0 ? parseInventoryJson(res.stdout) : null;
    out.inventorySource = out.inventory ? "ansible" : null;
    if (!out.inventory) out.inventoryError = summaryLine(res.stderr, res.stdout) || `exit ${res.exitCode}`;
  } else if (inventories.length) {
    // No Ansible on this host: the first INI file, read by hand and said so.
    for (const p of inventories) {
      // A path that is a folder, or gone: the next one is tried.
      const text = await files.read(p).catch(orNull(SOURCE, "an inventory file was not read"));
      if (text === null) continue;
      // JSON or YAML (a key alone on its line) is Ansible's to read, not ours.
      if (/^\s*\{/.test(text) || /^[\w.-]+:\s*$/m.test(text)) continue;
      out.inventory = parseIniInventory(text);
      out.inventorySource = "file";
      break;
    }
  }
  if (out.installed && requirements.collections.length) {
    const res = await iacRun(sessionId, ["ansible-galaxy", "collection", "list", "--format", "json"], config).catch(
      orNull(SOURCE, "the installed collections were not read"),
    );
    const have = res && res.exitCode === 0 ? installedCollections(res.stdout) : null;
    out.missing = have ? requirements.collections.filter((c) => !have.has(c)) : null;
  }
  diag.debug(SOURCE, "an Ansible project was read", {
    playbooks: playbooks.length,
    hosts: out.inventory?.hosts.length ?? 0,
    installed: out.installed,
  });
  return out;
}

/** `ansible-playbook --version` on the session's host: its first line, or null — not installed. */
async function ansibleVersion(sessionId: string, config: string | null): Promise<string | null> {
  const v = await iacRun(sessionId, ["ansible-playbook", "--version"], config).catch(orNull(SOURCE, "ansible-playbook --version did not run"));
  return v && v.exitCode === 0 ? (v.stdout.split("\n")[0] ?? "").trim() : null;
}

/**
 * A playbook of the library (ADR 0072) as an overview: the file read on this
 * computer — wherever the session is — and Ansible asked for on the session's
 * host, where the run goes. No inventory of its own: the servers come from the
 * catalog when it runs.
 */
export async function loadLibraryPlaybook(sessionId: string, path: string): Promise<AnsibleOverview> {
  const file = await readLocalText(path, 64 * 1024);
  const Y = await loadYaml();
  const doc = parseYaml(Y, file.content);
  if (doc.error) throw new Error(`${doc.error.line}: ${doc.error.message}`);
  const book = readPlaybook(doc.value);
  if (!book) throw new Error("not a playbook: its document is not a list of plays");
  const version = await ansibleVersion(sessionId, null);
  diag.debug(SOURCE, "a playbook of the library was read", { plays: book.plays.length, installed: version !== null }, { sid: sessionId });
  return {
    root: parentOf(path),
    config: null,
    playbooks: [{ file: path.split(/[\\/]/).pop() ?? path, book }],
    unreadable: [],
    inventories: [],
    inventory: null,
    inventorySource: null,
    inventoryError: null,
    version,
    installed: version !== null,
    requirements: { collections: [], roles: [] },
    missing: null,
    library: { path, text: file.content },
  };
}

export interface AnsibleWatch {
  sessionId: string;
  root: string;
  playbook: string;
  tempDir: string;
  offset: number;
  run: AnsibleRun;
  check: boolean;
  limit: string[];
  startedAt: number;
  /** The watch ended: Ansible wrote its recap, or the user stopped watching. */
  ended: boolean;
  /** The run's folder was removed (the events are kept in memory). */
  cleaned: boolean;
  error: string | null;
}

let watches = $state.raw<Record<string, AnsibleWatch>>({});

/** The playbook run watched on a session (the host of the project), if any. */
export const ansibleWatch = (sessionId: string): AnsibleWatch | null => watches[sessionId] ?? null;

function putWatch(sid: string, w: AnsibleWatch | null): void {
  const next = { ...watches };
  if (w) next[sid] = w;
  else delete next[sid];
  watches = next;
}

/**
 * Make the temporary folder of a playbook run on the session's host: vterm's
 * event collector, the inventory of servers picked from the catalog when there
 * are any, and a playbook of the library carried to a server (ADR 0072). Its
 * path; the folder of the run watched before is removed.
 */
export async function prepareAnsibleRun(sessionId: string, catalogInventory: string | null, carried: { file: string; text: string } | null = null): Promise<string> {
  const before = watches[sessionId];
  if (before) {
    putWatch(sessionId, null);
    if (!before.cleaned) void iacCleanup(sessionId, before.tempDir).catch(swallow(SOURCE, "the folder of the previous run was not removed", "warn"));
  }
  const files = [{ name: COLLECTOR_FILE, text: COLLECTOR }];
  if (catalogInventory) files.push({ name: CATALOG_INVENTORY_FILE, text: catalogInventory });
  if (carried) files.push({ name: carriedName(carried.file), text: carried.text });
  return iacTemp(sessionId, files);
}

/** Start watching a run the page has just typed into the terminal. */
export function watchAnsibleRun(w: Omit<AnsibleWatch, "offset" | "run" | "startedAt" | "ended" | "cleaned" | "error">): void {
  putWatch(w.sessionId, { ...w, offset: 0, run: emptyRun(), startedAt: Date.now(), ended: false, cleaned: false, error: null });
  diag.info(SOURCE, "playbook run started", { check: w.check, limit: w.limit.length }, { sid: w.sessionId });
}

/** Read what the collector wrote since the last read. True while the run goes on. */
export async function pollAnsible(sessionId: string): Promise<boolean> {
  const w = watches[sessionId];
  if (!w || w.ended) return false;
  try {
    const chunk = await iacRead(sessionId, `${w.tempDir}/${EVENTS_FILE}`, w.offset);
    const cur = watches[sessionId];
    if (!cur || cur.tempDir !== w.tempDir) return false;
    if (!chunk.read) return true;
    const run = feedRun(cur.run, chunk.text);
    const ended = runEnded(run);
    putWatch(sessionId, { ...cur, run, offset: cur.offset + chunk.read, ended, error: null });
    if (ended) {
      diag.info(SOURCE, "playbook run ended", { hosts: Object.keys(run.stats ?? {}).length }, { sid: sessionId });
      cleanWatch(sessionId);
    }
    return !ended;
  } catch (e) {
    const cur = watches[sessionId];
    if (cur) putWatch(sessionId, { ...cur, error: String(e) });
    return true;
  }
}

/** Stop watching a run (Ansible was interrupted, or the user is done with it). */
export function endAnsibleWatch(sessionId: string): void {
  const w = watches[sessionId];
  if (w && !w.ended) putWatch(sessionId, { ...w, ended: true });
  cleanWatch(sessionId);
}

/**
 * Remove a finished run's folder at once: what it held is in memory now, and
 * task results may carry values of the servers — they do not wait on the disk
 * of the host for the tab to close.
 */
function cleanWatch(sessionId: string): void {
  const w = watches[sessionId];
  if (!w || w.cleaned) return;
  putWatch(sessionId, { ...w, cleaned: true });
  void iacCleanup(sessionId, w.tempDir).catch(swallow(SOURCE, "the folder of a finished playbook run was not removed", "warn"));
}

// ── A Terraform project ───────────────────────────────────────────────────────

export interface TfOverview {
  root: string;
  project: TfProject;
  /** Pinned versions of the lock file: address → version. */
  locked: Record<string, string>;
  varFiles: string[];
  initialized: boolean;
  /** `terraform version`'s; null when it is not installed. */
  version: string | null;
  installed: boolean;
}

const MAX_TF_FILES = 40;

/** Read a Terraform project from its text, and whether Terraform is there. */
export async function loadTfProject(sessionId: string, local: boolean, root: string): Promise<TfOverview> {
  const files = connectionFiles(local ? null : sessionId, READ_MAX);
  const entries = await files.list(root);
  const tf = entries.filter((e) => !e.isDir && /\.tf$/i.test(e.name)).slice(0, MAX_TF_FILES);
  const unread = (what: string) => (e: unknown) => {
    swallowed(SOURCE, what, e);
    return "";
  };
  const texts = await Promise.all(tf.map((e) => files.read(joinPath(root, e.name)).catch(unread("a .tf file was not read"))));
  const lockName = entries.find((e) => e.name === ".terraform.lock.hcl");
  const lock = lockName ? await files.read(joinPath(root, lockName.name)).catch(unread("the lock file was not read")) : "";
  const v = await iacRun(sessionId, ["terraform", "version", "-json"], null).catch(orNull(SOURCE, "terraform version did not run"));
  let version: string | null = null;
  if (v && v.exitCode === 0) {
    try {
      version = String((JSON.parse(v.stdout) as { terraform_version?: string }).terraform_version ?? "") || null;
    } catch {
      version = v.stdout.split("\n")[0]?.trim() || null;
    }
  }
  return {
    root,
    project: readProject(texts),
    locked: lockedProviders(lock),
    varFiles: varFiles(entries.filter((e) => !e.isDir).map((e) => e.name)),
    initialized: entries.some((e) => e.isDir && e.name === ".terraform"),
    version,
    installed: v !== null && v.exitCode === 0,
  };
}

export type PlanPhase = "planning" | "reading" | "ready" | "failed" | "applied";

export interface PlanWatch {
  sessionId: string;
  root: string;
  tempDir: string;
  planPath: string;
  varFiles: string[];
  phase: PlanPhase;
  plan: TfPlan | null;
  error: string | null;
  /** The plan file's size at the last look: it is read once it stops growing. */
  lastSize: number | null;
}

let plans = $state.raw<Record<string, PlanWatch>>({});

/** The plan of a session (the host of a Terraform project), if any. */
export const planWatch = (sessionId: string): PlanWatch | null => plans[sessionId] ?? null;

function putPlan(sid: string, p: PlanWatch | null): void {
  const next = { ...plans };
  if (p) next[sid] = p;
  else delete next[sid];
  plans = next;
}

/** A folder for a new plan on the session's host; the path the plan is saved to. */
export async function preparePlan(sessionId: string, root: string, chosen: string[]): Promise<string> {
  const before = plans[sessionId];
  if (before) void iacCleanup(sessionId, before.tempDir).catch(swallow(SOURCE, "the folder of the previous plan was not removed", "warn"));
  const tempDir = await iacTemp(sessionId, []);
  const planPath = `${tempDir}/plan.tfplan`;
  putPlan(sessionId, { sessionId, root, tempDir, planPath, varFiles: chosen, phase: "planning", plan: null, error: null, lastSize: null });
  diag.info(SOURCE, "terraform plan started", { files: chosen.length }, { sid: sessionId });
  return planPath;
}

/** Look for the saved plan; once its size holds, read it. True while it is awaited. */
export async function pollPlan(sessionId: string): Promise<boolean> {
  const p = plans[sessionId];
  if (!p || p.phase !== "planning") return false;
  // Past the end: only whether it is there, and its size.
  const probe = await iacRead(sessionId, p.planPath, Number.MAX_SAFE_INTEGER).catch(orNull(SOURCE, "the plan file was not looked for"));
  if (!probe || !probe.exists || probe.size === 0) return true;
  if (probe.size !== p.lastSize) {
    putPlan(sessionId, { ...p, lastSize: probe.size });
    return true;
  }
  putPlan(sessionId, { ...p, phase: "reading" });
  const res = await iacRun(sessionId, showArgv(p.root, p.planPath), null, 120).catch((e: unknown) => ({ stdout: "", stderr: String(e), exitCode: -1 }));
  const cur = plans[sessionId];
  if (!cur || cur.planPath !== p.planPath) return false;
  const plan = res.exitCode === 0 ? parsePlan(res.stdout) : null;
  if (!plan || plan.errored) {
    putPlan(sessionId, { ...cur, phase: "failed", error: summaryLine(res.stderr, res.stdout) || `exit ${res.exitCode}` });
    diag.warn(SOURCE, "a saved terraform plan was not read", { exit: res.exitCode }, { sid: sessionId });
    return false;
  }
  putPlan(sessionId, { ...cur, phase: "ready", plan, error: null });
  const { create, update, replace, delete: destroy } = plan.counts;
  diag.info(SOURCE, "terraform plan read", { create, update, replace, destroy }, { sid: sessionId });
  return false;
}

/** The saved plan was typed into the terminal to apply: it is spent. */
export function planApplied(sessionId: string): void {
  const p = plans[sessionId];
  if (p) putPlan(sessionId, { ...p, phase: "applied" });
}

// ── A new project ─────────────────────────────────────────────────────────────

/**
 * Write a new Ansible project into `parent/name` through the connection (SFTP
 * of the session, or this computer): the folder must not exist yet — making it
 * is the first step, and it fails on one that does. Its path.
 */
export async function scaffoldAnsibleProject(sessionId: string, local: boolean, parent: string, name: string, inventory: string): Promise<string> {
  const root = joinPath(parent, name.trim());
  const mkdir = (p: string) => (local ? localMkdir(p) : sftpMkdir(sessionId, p));
  await mkdir(root);
  for (const d of SCAFFOLD_DIRS) await mkdir(joinPath(root, d));
  for (const f of scaffoldFiles(inventory)) {
    const path = f.path.split("/").reduce((acc, part) => joinPath(acc, part), root);
    if (local) await writeLocalText(path, f.text, "lf", null);
    else await sftpWriteText(sessionId, path, f.text, "lf", null, {});
  }
  diag.info(SOURCE, "a new Ansible project was written", { files: scaffoldFiles(inventory).length }, { sid: sessionId });
  return root;
}

// ── The end of a session ──────────────────────────────────────────────────────

/**
 * A tab closes (`closeTabFully`): its watched run and its plan go, and their
 * temporary folders are removed while the session can still be reached — the
 * events may hold values of the servers, a plan the secrets of the
 * infrastructure.
 */
export function forgetScenarios(sessionId: string): void {
  const w = watches[sessionId];
  const p = plans[sessionId];
  if (w) {
    putWatch(sessionId, null);
    if (!w.cleaned) void iacCleanup(sessionId, w.tempDir).catch(swallow(SOURCE, "the folder of a playbook run was not removed", "warn"));
  }
  if (p) {
    putPlan(sessionId, null);
    void iacCleanup(sessionId, p.tempDir).catch(swallow(SOURCE, "the folder of a plan was not removed", "warn"));
  }
}

/** The project kind and folder a file belongs to, for the editor's run buttons: its folder. */
export const projectRootOf = (path: string): string => parentOf(path);

export type { ProjectKind };
