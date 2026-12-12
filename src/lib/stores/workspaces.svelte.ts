// Per-connection workspace store (Svelte 5 runes): the files a session has open
// in the editor, and how the connection's area is divided between them and the
// terminal. Pure bookkeeping; reading the file content and saving it stay in
// the page / api layer.
//
// A file is shown inside its connection (v1.11, ADR 0024): the connection's
// area is one zone with the terminal and the files as views, or it is split —
// the terminal beside a file, files side by side. That layout lives here, next
// to the documents, and is only ever replaced with a result of the pure model
// (`../sessionviews.ts`, over the same tree as the centre's panes); a document
// and its view come and go in one step, so a document with no view
// (unreachable) or a view with no document (an empty zone) cannot exist.

import type { EditorLang } from "../editor/editorlang";
import type { DbKind, SudoRoute, TextFile, WriteResult } from "../types";
import {
  closeView,
  loadViews,
  moveViewNext,
  openView,
  showView,
  splitView,
  terminalOnly,
  type ViewLayout,
} from "../layout/sessionviews";
import {
  applyDrop,
  focusPane,
  joinPanes,
  setRatio,
  type Edge,
  type TabDrop,
} from "../layout/splitlayout";

/** An open editor document inside a workspace. */
export interface EditorDoc {
  id: string;
  /** Where the file lives — a remote SFTP session, or the local filesystem. */
  source: "sftp" | "local";
  /** Absolute path (remote for sftp, local for local). */
  path: string;
  /** Basename, shown on the sub-tab. */
  name: string;
  lang: EditorLang;
  /** Current editor content (LF newlines). */
  content: string;
  /** Content as last opened/saved — `content !== baseContent` ⇒ dirty. */
  baseContent: string;
  /** SHA-256 the file was opened/saved with (conflict detection on save). */
  baseSha256: string;
  /** Original line-ending style, re-applied on save. */
  eol: "lf" | "crlf";
  /**
   * Encoding the file was decoded from (`utf-8`, `utf-16le-bom`, `windows-1251`…),
   * re-applied on save so a Windows UTF-16/ANSI config isn't converted to UTF-8
   * behind the owning program's back. New scratch buffers start as UTF-8.
   */
  encoding: string;
  /** Unix permission bits, if known. */
  mode: number | null;
  readOnly: boolean;
  /** Advisory access to the parent directory used by an ordinary SFTP save. */
  writeAccess: "checking" | "writable" | "restricted" | "unknown";
  /** Last failed save; the buffer remains editable and can be exported.
   *  `sudo` — sudo would not: the reason is in `sudoRoute` (ADR 0073). */
  saveIssue: "none" | "permission" | "sudo" | "other";
  /** True while the initial content is being fetched. */
  loading: boolean;
  /**
   * A file of the previous launch (v1.36, ADR 0057): it stands in its zone and
   * is read once its connection is open — until then it says so, rather than
   * showing a load that is not happening.
   */
  awaiting?: boolean;
  /**
   * A file carried here from another tab of the same server, logged in as
   * someone else ("Open as admin", ADR 0074): its edits and the version they
   * were made on. Filled once the connection is open — not read again, so a
   * save still checks against the version the edits started from.
   */
  carried?: Pick<EditorDoc, "content" | "baseContent" | "baseSha256" | "eol" | "encoding" | "mode">;
  /** Load error message, or null. */
  loadError: string | null;
  /** Opened/saved with sudo (root-owned file); save reuses it. The password is
   *  the session's, in the backend — the window never holds one (ADR 0073). */
  sudo: boolean;
  /** What is known of sudo for a file the login user cannot write: what saving
   *  it will take, or why sudo will not (`sudo_route`). Null — not asked yet. */
  sudoRoute: SudoRoute | null;
  /** 1-based line to scroll to on open (e.g. from a grep hit), or null. */
  gotoLine: number | null;
  /** 1-based column on that line (`x.c:42:5` in terminal output), or null: the line's start. */
  gotoColumn?: number | null;
  /** Bumped by `gotoEditorLine`: a jump to `gotoLine` asked for after the
   *  file was open (the same line twice is two jumps). */
  gotoSeq?: number;
  /**
   * Bumped by `replaceEditorContent` (ADR 0089): the buffer changed outside
   * the view — typed in the save diff — and the editor follows it, as one
   * undo step.
   */
  extSeq?: number;
  /**
   * Git HEAD version of the file, set when opened from the git panel. Its
   * presence turns the editor into an **editable inline diff** (CodeMirror
   * `unifiedMergeView`) against this base — undefined for ordinary file opens.
   */
  gitBase?: string;
  /**
   * The view a pipeline file shows (ADR 0068): opened from "Pipeline schema",
   * it starts on the schema; `viewSeq` bumps when it is asked for again on a
   * file already open.
   */
  startView?: "schema";
  viewSeq?: number;
  /**
   * Not a file but the pipelines of these files and folders (ADR 0068): the
   * map of a group. It has no text, is never saved, and is not reopened at
   * launch — it is read anew from its files.
   */
  pipelines?: { targets: PipelineTarget[] };
  /**
   * Not a file but an Ansible or Terraform project in this folder (ADR 0071):
   * its overview, the playbook run being watched, the plan. No text, never
   * saved, not reopened at launch. `ask` — what to open on (a run dialog, a
   * check, a plan), bumped with `askSeq` when asked again on an open view.
   * `library` — not a folder but a playbook of the library (ADR 0072): `root`
   * is its file on this computer, whichever host the run goes to.
   */
  project?: { kind: "ansible" | "terraform"; root: string; ask?: ProjectAsk; askSeq?: number; library?: boolean };
  /**
   * Not a file but a database of the connection (ADR 0080): its SQL console
   * (the text is the console's, never saved anywhere), its activity view, or
   * one of its tables (ADR 0081). `place` — the server whose profile holds it,
   * null — this computer. Not reopened at launch: its connection is the
   * backend's and ends with the session.
   */
  db?: {
    place: string | null;
    dbId: string;
    kind: DbKind;
    view: "console" | "activity" | "table" | "key";
    table?: { schema: string; name: string };
    /** A key document (ADR 0099): the key and its logical database. */
    key?: { db: number; name: string };
  };
}

/** What a project view is opened for, beyond its overview. */
export interface ProjectAsk {
  action: "run" | "check" | "plan";
  /** The playbook to start from (a file opened in the editor). */
  playbook?: string;
}

/** A file or folder a pipelines view was opened on. */
export interface PipelineTarget {
  path: string;
  isDir: boolean;
}

/** Options passed when opening an editor (sudo / line jump / git diff base). */
export interface OpenEditorOpts {
  /** Open beside the terminal while no file is shown (`openView`, v1.35). */
  beside?: boolean;
  sudo?: boolean;
  gotoLine?: number;
  gotoColumn?: number;
  gitBase?: string;
  /** Open a pipeline file on its schema (ADR 0068). */
  view?: "schema";
}

export interface Workspace {
  editors: EditorDoc[];
  /** The connection's zones: where the terminal and each file stand, and what each zone shows. */
  layout: ViewLayout;
}

// ── Pure helpers (tested without runes/DOM) ───────────────────────────────────

/** A document is dirty when its content diverges from the opened/saved base. */
export function isDirty(doc: EditorDoc): boolean {
  return !doc.loading && doc.content !== doc.baseContent;
}

/** Any editor in the workspace has unsaved changes. */
export function hasUnsaved(ws: Workspace): boolean {
  return ws.editors.some(isDirty);
}

// ── Runes state ───────────────────────────────────────────────────────────────

export const workspacesState = $state<{ map: Record<string, Workspace> }>({
  map: {},
});

const EMPTY: Workspace = { editors: [], layout: terminalOnly() };

/** The workspace for a session, or a shared empty default (never null). */
export function getWorkspace(sessionId: string | null): Workspace {
  return (sessionId && workspacesState.map[sessionId]) || EMPTY;
}

/** The session's workspace as stored, or null when it never opened an editor. */
export function peekWorkspace(sessionId: string): Workspace | null {
  return workspacesState.map[sessionId] ?? null;
}

/** A file of the previous launch to put back into a connection (v1.36). */
export interface RestoredDoc {
  id: string;
  source: "sftp" | "local";
  path: string;
  name: string;
  lang: EditorLang;
}

/**
 * Put back the files a connection had open at the end of the previous launch
 * (v1.36, ADR 0057), in the zones they stood in: each stands in its zone and
 * waits for the connection (`awaiting`); `fillEditor` / `failEditor` end the
 * wait. The documents and their views come in one step, as `addEditor` adds
 * one; the zones were read from storage, so they are rebuilt, not taken.
 */
export function restoreWorkspace(sessionId: string, docs: readonly RestoredDoc[], saved: unknown): void {
  if (docs.length === 0 || workspacesState.map[sessionId]) return;
  const editors = docs.map(
    (d): EditorDoc => ({
      id: d.id,
      source: d.source,
      path: d.path,
      name: d.name,
      lang: d.lang,
      content: "",
      baseContent: "",
      baseSha256: "",
      eol: "lf",
      encoding: "utf-8",
      mode: null,
      readOnly: false,
      writeAccess: d.source === "sftp" ? "checking" : "unknown",
      saveIssue: "none",
      loading: false,
      awaiting: true,
      loadError: null,
      sudo: false,
      sudoRoute: null,
      gotoLine: null,
    }),
  );
  workspacesState.map = {
    ...workspacesState.map,
    [sessionId]: { editors, layout: loadViews(saved, editors.map((e) => e.id)) },
  };
}

/**
 * Carry a file, edits and all, into a new connection to the same server under
 * another login (ADR 0074): it waits there like a file of the previous launch,
 * and is filled from what it carries once the connection is open.
 */
export function carryEditor(sessionId: string, doc: EditorDoc): void {
  restoreWorkspace(sessionId, [{ id: doc.id, source: doc.source, path: doc.path, name: doc.name, lang: doc.lang }], null);
  updateDoc(sessionId, doc.id, {
    carried: {
      content: doc.content,
      baseContent: doc.baseContent,
      baseSha256: doc.baseSha256,
      eol: doc.eol,
      encoding: doc.encoding,
      mode: doc.mode,
    },
  });
}

/** The files of a connection still waiting for it to open (v1.36). */
export function awaitingDocs(sessionId: string): EditorDoc[] {
  return (workspacesState.map[sessionId]?.editors ?? []).filter((e) => e.awaiting);
}

/** A waiting file is being read now. */
export function startLoading(sessionId: string, id: string): void {
  updateDoc(sessionId, id, { awaiting: false, loading: true });
}

/**
 * Take over the workspace of a tab moved here from another window (ADR 0017):
 * its open editors with their text and unsaved edits, standing in the zones
 * they stood in. The layout came through a packet, so it is rebuilt against the
 * editors that came with it rather than taken as it is.
 */
export function adoptWorkspace(sessionId: string, ws: Workspace): void {
  const editors = Array.isArray(ws.editors) ? ws.editors : [];
  const layout = loadViews(ws.layout, editors.map((e) => e.id));
  workspacesState.map = { ...workspacesState.map, [sessionId]: { editors, layout } };
}

function ensure(sessionId: string): Workspace {
  let ws = workspacesState.map[sessionId];
  if (!ws) {
    ws = { editors: [], layout: terminalOnly() };
    workspacesState.map = { ...workspacesState.map, [sessionId]: ws };
  }
  return ws;
}

function patch(sessionId: string, next: Partial<Workspace>): void {
  const ws = ensure(sessionId);
  workspacesState.map = {
    ...workspacesState.map,
    [sessionId]: { ...ws, ...next },
  };
}

/** Find an already-open editor for a path (so a second open just refocuses). */
export function findEditorByPath(sessionId: string, path: string): EditorDoc | null {
  return ensure(sessionId).editors.find((e) => e.path === path && !e.pipelines && !e.project) ?? null;
}

/** Add a placeholder (loading) editor — shown, in the connection's file zone — and return its id. */
export function addEditor(
  sessionId: string,
  path: string,
  name: string,
  lang: EditorLang,
  source: "sftp" | "local" = "sftp",
  opts: OpenEditorOpts = {},
): string {
  const id = crypto.randomUUID();
  const doc: EditorDoc = {
    id,
    source,
    path,
    name,
    lang,
    content: "",
    baseContent: "",
    baseSha256: "",
    eol: "lf",
    encoding: "utf-8",
    mode: null,
    readOnly: false,
    writeAccess: source === "sftp" ? "checking" : "unknown",
    saveIssue: "none",
    loading: true,
    loadError: null,
    sudo: opts.sudo ?? false,
    sudoRoute: null,
    gotoLine: opts.gotoLine ?? null,
    gotoColumn: opts.gotoLine ? (opts.gotoColumn ?? null) : null,
    gitBase: opts.gitBase,
    ...(opts.view ? { startView: opts.view } : {}),
  };
  const ws = ensure(sessionId);
  patch(sessionId, { editors: [...ws.editors, doc], layout: openView(ws.layout, id, opts.beside ?? false) });
  return id;
}

/**
 * Add an already-filled scratch editor (e.g. an AI-generated script) and return
 * its id. Unlike {@link addEditor}, there is no file to fetch: the content is
 * supplied directly and `baseContent` stays empty so the doc is dirty (unsaved) —
 * `baseSha256: ""` marks it as new, and the server linter still lints the buffer.
 */
export function addScratchEditor(
  sessionId: string,
  name: string,
  lang: EditorLang,
  content: string,
  source: "sftp" | "local" = "sftp",
  opts: { readOnly?: boolean } = {},
): string {
  const id = crypto.randomUUID();
  const doc: EditorDoc = {
    id,
    source,
    path: name,
    name,
    lang,
    content,
    // Something only to read (a CI job's log, ADR 0069) is not a draft: nothing to save.
    baseContent: opts.readOnly ? content : "",
    baseSha256: "",
    eol: "lf",
    encoding: "utf-8",
    mode: null,
    readOnly: opts.readOnly ?? false,
    writeAccess: "unknown",
    saveIssue: "none",
    loading: false,
    loadError: null,
    sudo: false,
    sudoRoute: null,
    gotoLine: null,
  };
  const ws = ensure(sessionId);
  patch(sessionId, { editors: [...ws.editors, doc], layout: openView(ws.layout, id) });
  return id;
}

function updateDoc(sessionId: string, id: string, next: Partial<EditorDoc>): void {
  const ws = ensure(sessionId);
  patch(sessionId, {
    editors: ws.editors.map((e) => (e.id === id ? { ...e, ...next } : e)),
  });
}

/** Fill a loading editor with fetched file content; `lang` — what the content says it is. */
export function fillEditor(sessionId: string, id: string, file: TextFile, lang?: EditorLang): void {
  const source = ensure(sessionId).editors.find((e) => e.id === id)?.source;
  updateDoc(sessionId, id, {
    ...(lang ? { lang } : {}),
    awaiting: false,
    carried: undefined,
    content: file.content,
    baseContent: file.content,
    baseSha256: file.sha256,
    eol: file.eol,
    encoding: file.encoding,
    mode: file.mode,
    // Remote saves replace a temp sibling, so the file's write bits alone do
    // not decide whether this user can save; keep the buffer editable.
    readOnly: file.readOnly && source === "local",
    loading: false,
    loadError: null,
  });
}

/** Mark a loading editor as failed (keeps the sub-tab so the error is visible). */
export function failEditor(sessionId: string, id: string, message: string): void {
  updateDoc(sessionId, id, { loading: false, awaiting: false, loadError: message });
}

/** Live edit from the editor component. */
export function setEditorContent(sessionId: string, id: string, content: string): void {
  updateDoc(sessionId, id, { content });
}

/**
 * The buffer replaced from outside its editor (ADR 0089: typed in the save
 * diff, merged in a conflict). The document takes the text at once and bumps
 * `extSeq`: its view follows as one undo step — an editor still holding the
 * old text would write it back over the new on the next keystroke.
 */
export function replaceEditorContent(sessionId: string, id: string, content: string): void {
  const doc = peekWorkspace(sessionId)?.editors.find((e) => e.id === id);
  if (!doc) return;
  updateDoc(sessionId, id, { content, extSeq: (doc.extSeq ?? 0) + 1 });
}

/**
 * The buffer already is what the server holds (ADR 0089): a conflict merged
 * to the server's version is no unsaved change. The read's text and hash
 * become the base, and the next save is checked against them.
 */
export function adoptEditorBase(sessionId: string, id: string, file: Pick<TextFile, "content" | "sha256">): void {
  updateDoc(sessionId, id, { content: file.content, baseContent: file.content, baseSha256: file.sha256, saveIssue: "none" });
}

/** A database console's text (ADR 0080): it is the console's own, never "unsaved". */
export function setConsoleText(sessionId: string, id: string, text: string): void {
  updateDoc(sessionId, id, { content: text, baseContent: text });
}

/**
 * The language of an open file, set by hand in the status bar or by the
 * remembered choice for its path (ADR 0076) — highlighting, lint and format follow.
 */
export function setEditorLang(sessionId: string, id: string, lang: EditorLang): void {
  updateDoc(sessionId, id, { lang });
}

/**
 * Move an open editor to a line (v1.24): a click on `file:line` in terminal
 * output, or a search hit, on a file that is already open — opening it again
 * would only show it where it was.
 */
export function gotoEditorLine(sessionId: string, id: string, line: number, column?: number): void {
  const doc = workspacesState.map[sessionId]?.editors.find((e) => e.id === id);
  if (!doc || line < 1) return;
  updateDoc(sessionId, id, { gotoLine: line, gotoColumn: column ?? null, gotoSeq: (doc.gotoSeq ?? 0) + 1 });
}

/** Show an open pipeline file on its schema (ADR 0068): asked again from the file panel. */
export function showEditorSchema(sessionId: string, id: string): void {
  const doc = workspacesState.map[sessionId]?.editors.find((e) => e.id === id);
  if (!doc) return;
  updateDoc(sessionId, id, { startView: "schema", viewSeq: (doc.viewSeq ?? 0) + 1 });
}

const sameTargets = (a: readonly PipelineTarget[], b: readonly PipelineTarget[]): boolean =>
  a.length === b.length && a.every((t, i) => t.path === b[i].path && t.isDir === b[i].isDir);

/**
 * Show the pipelines of files and folders (ADR 0068) in the connection's file
 * zone: a document with no text, standing where files stand. The same set asked
 * for again is shown, not opened twice.
 */
export function addPipelinesView(
  sessionId: string,
  source: "sftp" | "local",
  targets: readonly PipelineTarget[],
  name: string,
): string {
  const ws = ensure(sessionId);
  const known = ws.editors.find((e) => e.pipelines && sameTargets(e.pipelines.targets, targets));
  if (known) {
    patch(sessionId, { layout: showView(ws.layout, known.id) });
    return known.id;
  }
  const id = crypto.randomUUID();
  const doc: EditorDoc = {
    id,
    source,
    path: targets[0]?.path ?? "",
    name,
    lang: { kind: "plain", label: "Pipelines" },
    content: "",
    baseContent: "",
    baseSha256: "",
    eol: "lf",
    encoding: "utf-8",
    mode: null,
    readOnly: true,
    writeAccess: "unknown",
    saveIssue: "none",
    loading: false,
    loadError: null,
    sudo: false,
    sudoRoute: null,
    gotoLine: null,
    pipelines: { targets: targets.map((t) => ({ ...t })) },
  };
  patch(sessionId, { editors: [...ws.editors, doc], layout: openView(ws.layout, id) });
  return id;
}

/**
 * Show a project's overview (ADR 0071) in the connection's file zone: a
 * document with no text, standing where files stand. The same folder asked for
 * again is shown — with what it was asked for this time. `library` — a playbook
 * of the library (ADR 0072), `root` its file on this computer.
 */
export function addProjectView(
  sessionId: string,
  source: "sftp" | "local",
  kind: "ansible" | "terraform",
  root: string,
  name: string,
  ask?: ProjectAsk,
  beside = false,
  library = false,
): string {
  const ws = ensure(sessionId);
  const known = ws.editors.find((e) => e.project && e.project.root === root && !!e.project.library === library);
  if (known) {
    if (ask) updateDoc(sessionId, known.id, { project: { kind, root, ask, askSeq: (known.project?.askSeq ?? 0) + 1, library } });
    patch(sessionId, { layout: showView(ensure(sessionId).layout, known.id) });
    return known.id;
  }
  const id = crypto.randomUUID();
  const doc: EditorDoc = {
    id,
    source,
    path: root,
    name,
    lang: { kind: "plain", label: kind === "ansible" ? "Ansible" : "Terraform" },
    content: "",
    baseContent: "",
    baseSha256: "",
    eol: "lf",
    encoding: "utf-8",
    mode: null,
    readOnly: true,
    writeAccess: "unknown",
    saveIssue: "none",
    loading: false,
    loadError: null,
    sudo: false,
    sudoRoute: null,
    gotoLine: null,
    project: { kind, root, ask, askSeq: ask ? 1 : 0, library },
  };
  patch(sessionId, { editors: [...ws.editors, doc], layout: openView(ws.layout, id, beside) });
  return id;
}

/**
 * A database's console, activity or table (ADR 0080, 0081) in the connection's
 * file zone: a document with no file. The activity of a database, or a table,
 * asked for again is shown, not opened twice; a console opens anew each time —
 * two consoles of one database are two connections, like two `psql` sessions.
 * `sql` — text to start with.
 */
export function addDbView(
  sessionId: string,
  source: "sftp" | "local",
  db: NonNullable<EditorDoc["db"]>,
  name: string,
  sql = "",
): string {
  const ws = ensure(sessionId);
  if (db.view !== "console") {
    const same = (e: EditorDoc) =>
      e.db &&
      e.db.view === db.view &&
      e.db.dbId === db.dbId &&
      e.db.place === db.place &&
      (db.view !== "table" || (e.db.table?.schema === db.table?.schema && e.db.table?.name === db.table?.name)) &&
      (db.view !== "key" || (e.db.key?.db === db.key?.db && e.db.key?.name === db.key?.name));
    const known = ws.editors.find(same);
    if (known) {
      patch(sessionId, { layout: showView(ws.layout, known.id) });
      return known.id;
    }
  }
  const id = crypto.randomUUID();
  const doc: EditorDoc = {
    id,
    source,
    path: "",
    name,
    lang: { kind: "sql", label: "SQL" },
    content: sql,
    baseContent: sql,
    baseSha256: "",
    eol: "lf",
    encoding: "utf-8",
    mode: null,
    readOnly: db.view !== "console",
    writeAccess: "unknown",
    saveIssue: "none",
    loading: false,
    loadError: null,
    sudo: false,
    sudoRoute: null,
    gotoLine: null,
    db: { ...db, ...(db.table ? { table: { ...db.table } } : {}), ...(db.key ? { key: { ...db.key } } : {}) },
  };
  patch(sessionId, { editors: [...ws.editors, doc], layout: openView(ws.layout, id) });
  return id;
}

/** Mark an editor as elevated: read and saved as root, with the session's sudo. */
export function setEditorSudo(sessionId: string, id: string): void {
  updateDoc(sessionId, id, { sudo: true, saveIssue: "none" });
}

/** A key document's key was renamed (ADR 0099): the strip's title and the
 *  document's own idea of its key follow the new name. */
export function renameDbKeyDoc(sessionId: string, id: string, title: string, key: { db: number; name: string }): void {
  const doc = ensure(sessionId).editors.find((e) => e.id === id);
  if (!doc?.db?.key) return;
  updateDoc(sessionId, id, { name: title, db: { ...doc.db, key: { ...key } } });
}

/** What is known of sudo for an editor's file (ADR 0073). */
export function setEditorSudoRoute(sessionId: string, id: string, route: SudoRoute | null): void {
  updateDoc(sessionId, id, { sudoRoute: route });
}

export function setEditorWriteAccess(
  sessionId: string,
  id: string,
  access: EditorDoc["writeAccess"],
): void {
  updateDoc(sessionId, id, { writeAccess: access });
}

export function setEditorSaveIssue(
  sessionId: string,
  id: string,
  issue: EditorDoc["saveIssue"],
): void {
  updateDoc(sessionId, id, { saveIssue: issue });
}

/** Adopt fresh metadata after a successful save (clears the dirty state). */
export function markSaved(sessionId: string, id: string, result: WriteResult): void {
  const doc = ensure(sessionId).editors.find((e) => e.id === id);
  if (!doc) return;
  updateDoc(sessionId, id, {
    baseContent: doc.content,
    baseSha256: result.sha256,
    saveIssue: "none",
    mode: doc.mode,
  });
}

/** Close a document: its view goes with it, and its zone shows the neighbour. */
export function closeEditor(sessionId: string, id: string): void {
  const ws = ensure(sessionId);
  patch(sessionId, {
    editors: ws.editors.filter((e) => e.id !== id),
    layout: closeView(ws.layout, id),
  });
}

// ── The connection's zones (v1.11) ───────────────────────────────────────────

/**
 * Replace a connection's layout with what the model makes of it. A connection
 * that never opened a file has one zone and nothing to rearrange — it gets no
 * workspace for the asking.
 */
function relayout(sessionId: string, next: (layout: ViewLayout) => ViewLayout): void {
  const ws = workspacesState.map[sessionId];
  if (!ws) return;
  const layout = next(ws.layout);
  if (layout !== ws.layout) patch(sessionId, { layout });
}

/** Show a view (the terminal or a file) in its zone; the zone takes the focus. */
export function showSessionView(sessionId: string, view: string): void {
  relayout(sessionId, (layout) => showView(layout, view));
}

/** Give a view a zone of its own at `edge` of the zone it is in. */
export function splitSessionView(sessionId: string, view: string, edge: Edge): void {
  relayout(sessionId, (layout) => splitView(layout, view, edge));
}

/** Move a view to the next zone. */
export function moveSessionViewNext(sessionId: string, view: string): void {
  relayout(sessionId, (layout) => moveViewNext(layout, view));
}

/** Drop a dragged view where the pointer left it (`viewdrag.svelte.ts`). */
export function dropSessionView(sessionId: string, view: string, drop: TabDrop): void {
  relayout(sessionId, (layout) => applyDrop(layout, view, drop));
}

/** The zone the user is working in. */
export function focusSessionZone(sessionId: string, zone: string): void {
  relayout(sessionId, (layout) => focusPane(layout, zone));
}

/** Undo the splits: one zone with every view, showing the one in focus. */
export function joinSessionZones(sessionId: string): void {
  relayout(sessionId, (layout) => joinPanes(layout));
}

/** Resize the two halves of a split between zones. */
export function setSessionZoneRatio(sessionId: string, split: string, ratio: number): void {
  relayout(sessionId, (layout) => setRatio(layout, split, ratio));
}

/** Drop a whole workspace (its connection tab closed): its files and its zones. */
export function removeWorkspace(sessionId: string): void {
  if (!workspacesState.map[sessionId]) return;
  const next = { ...workspacesState.map };
  delete next[sessionId];
  workspacesState.map = next;
}
