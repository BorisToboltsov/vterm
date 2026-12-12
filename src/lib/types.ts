// Shared types mirroring the Rust backend models (src-tauri/src/model.rs).

import type { AiExecMode } from "./ai/ai";

export type AuthMethod = "password" | "key";

/** Kind of proxy a server connects through. Only "jump" (an SSH bastion) is
 *  implemented; "socks5"/"http" are reserved — selecting them errors at connect
 *  time until those transports land (mirrors ProxyKind in model.rs). */
export type ProxyKind = "jump" | "socks5" | "http";

/** A proxy/jump host a server tunnels through (mirrors ServerProxy in model.rs).
 *  Secrets are never stored here — the jump host's password/passphrase live in
 *  the keychain under a proxy-scoped id; `hasSavedPassword` is a UI hint. */
export interface ServerProxy {
  kind: ProxyKind;
  host: string;
  port: number;
  /** Login on the jump host (SSH jump kind). */
  username: string;
  /** Auth method for the jump host (SSH jump kind). */
  authMethod: AuthMethod;
  /** Path to the jump host's private key (used when authMethod === "key"). */
  keyPath: string | null;
  /** Whether a proxy secret is stored in the OS keychain. */
  hasSavedPassword: boolean;
}

export interface ServerProfile {
  id: string;
  alias: string;
  host: string;
  port: number;
  username: string;
  authMethod: AuthMethod;
  /** Path to a private key file (used when authMethod === "key"). */
  keyPath: string | null;
  /** Whether a password is stored for this profile in the OS keychain. */
  hasSavedPassword: boolean;
  /** Whether a sudo password is stored for this server in the keychain (ADR 0073). */
  hasSavedSudo: boolean;
  /** Optional group/folder for organizing the server list. */
  group: string | null;
  /** Free-form tags for filtering/search. */
  tags: string[];
  /** Production server (confirmations, no autonomous AI). `null` = saved before
   *  the flag existed — `isProdServer` then falls back to the old prod tag. */
  prod: boolean | null;
  /** Auto-start recording whenever a session to this server connects. */
  autoRecord: boolean;
  /** Mark off-limits to the AI assistant (blocks context/execution/auto). */
  noAi: boolean;
  /** Chat prompt id used on this server (from settings.ai.prompts.chat), or null. */
  chatPromptId: string | null;
  /** Per-server command-execution mode override, or null to use the global one. */
  execMode: AiExecMode | null;
  /** Proxy/jump host this server connects through, or null for a direct connection. */
  proxy: ServerProxy | null;
  /** How path sync starts here, as stored (`auto`/`manual`, null = ask). Read it
   *  through `pathSyncMode` (pathsync.ts): an unknown value means "ask". Saved by
   *  the server form and, from the path-sync question, by `setServerPathSync`. */
  pathSync?: string | null;
  /** Free-form user notes (Markdown) about this server. Edited in the notes
   *  window (not the server form); saved via the dedicated `setServerNotes`. */
  notes: string;
  /** Pictogram key shown before the alias (see servericons.ts); "" = generic. */
  icon: string;
  /** Colour key tinting the pictogram (see servericons.ts); "" = muted. */
  iconColor: string;
  /** The server's other logins (ADR 0074); the profile's own `username`/
   *  `authMethod`/`keyPath` are its first login, id `""`. */
  logins: ServerLogin[];
  /** The login a plain "Connect" uses: `""` — the first; an id of `logins`. */
  defaultLogin: string;
  /** Ask which login on every connect. */
  askLogin: boolean;
  /** The databases this server reaches (ADR 0080; mirrors model.rs `DbProfile`). */
  databases: DbProfile[];
  /** The port-forwarding rules of this server (ADR 0088; mirrors model.rs
   *  `ForwardRule`). They run on its sessions and die with them. A profile
   *  saved before the feature reads as none. */
  forwards?: ForwardRule[];
}

/** Which way a forwarding rule's tunnel runs (ADR 0088; mirrors model.rs `ForwardKind`). */
export type ForwardKind = "local" | "remote" | "dynamic";

/** How a rule stands on its session (mirrors fwd/mod.rs `RuleState`). */
export type ForwardRuleState = "active" | "stopped" | "failed";

/**
 * A rule as the panel sees it (mirrors fwd/mod.rs `ForwardState`): what it is,
 * how it stands right now, and why if it failed.
 */
export interface ForwardState {
  id: string;
  kind: ForwardKind;
  enabled: boolean;
  listenPort: number;
  remoteBind: string | null;
  destHost: string;
  destPort: number;
  state: ForwardRuleState;
  /** `port-in-use`, `listen-failed`, `server-refused` — worded by `whyKey`. */
  why: string | null;
  /** Connections carried right now. */
  connections: number;
}

/**
 * A port-forwarding rule of a server (ADR 0088; mirrors model.rs `ForwardRule`).
 * `listenPort` is the port the rule opens: on this machine for `local`/
 * `dynamic` (always 127.0.0.1), on the server for `remote` (bound to
 * `remoteBind`, defaulting to its loopback). The destination is as the far
 * side sees it — the server for `local`, this machine for `remote`, unused for
 * `dynamic` (the application picks it per connection).
 */
export interface ForwardRule {
  id: string;
  kind: ForwardKind;
  /** Raised with every session of this server, not by hand. */
  enabled: boolean;
  listenPort: number;
  /** Where the server binds a `remote` port: `127.0.0.1` (default) or `0.0.0.0`. */
  remoteBind: string | null;
  destHost: string;
  destPort: number;
}

/** Which database server a profile speaks to (mirrors model.rs `DbKind`). */
export type DbKind = "postgres" | "mysql" | "redis";

/**
 * A database a server — or this computer — reaches (ADR 0080; mirrors model.rs
 * `DbProfile`). `host` as the server sees it, or a unix socket starting with `/`.
 */
export interface DbProfile {
  id: string;
  name: string;
  kind: DbKind;
  host: string;
  port: number;
  database: string;
  user: string;
  hasSavedPassword: boolean;
  /** Opened read-only; a prod server's databases are read-only whatever this says. */
  readOnly: boolean;
  /** The container it was found in: the console runs its client there. */
  container: string | null;
}

/** A column of a database's answer (mirrors db/mod.rs `Column`). */
export interface DbColumn {
  name: string;
  typeName: string;
  numeric: boolean;
  /** PostgreSQL: the table's oid; MySQL: `schema.table`. Null — computed. */
  table: string | null;
  /** PostgreSQL: the column's number; MySQL: its name. */
  column: string | null;
  /** Part of the primary key, when the database says (MySQL). */
  key: boolean;
}

/** What the database said was wrong (mirrors db/mod.rs `SqlError`). */
export interface DbSqlError {
  message: string;
  detail: string | null;
  hint: string | null;
  code: string;
  /** 1-based character in the statement. */
  position: number | null;
}

/** The answer to one statement (mirrors db/mod.rs `Outcome`). */
export interface DbOutcome {
  columns: DbColumn[];
  rows: (string | null)[][];
  /** Cells cut at 64 KiB: `[row, column]`. */
  cut: [number, number][];
  truncated: boolean;
  affected: number | null;
  elapsedMs: number;
  notices: string[];
  error: DbSqlError | null;
  /** The backend took it for a read: its rows may be edited, and it run again. */
  read: boolean;
  /** The transaction, as it stands after it. */
  tx: DbTx;
  /** `\` escapes inside a string on that server now. */
  backslashEscapes: boolean;
}

/** Where a database connection stands in a transaction (mirrors db/mod.rs `Tx`). */
export type DbTx = "none" | "open" | "aborted";

/** Why edits were not applied (mirrors db/mod.rs `ApplyFailure`). */
export interface DbApplyFailure {
  /** The 1-based statement; null — the transaction itself. */
  statement: number | null;
  /** It changed this many rows instead of one. */
  changed: number | null;
  error: DbSqlError | null;
}

/** What applying edits came to (mirrors db/mod.rs `Applied`). */
export interface DbApplied {
  changed: number[];
  failure: DbApplyFailure | null;
}

/** A database connection opened (mirrors commands/db.rs `DbOpened`). */
export interface DbOpened {
  connId: string;
  version: string;
  readOnly: boolean;
  prod: boolean;
  kind: DbKind;
  rememberFailed: boolean;
}

/**
 * What connecting came to (mirrors commands/db.rs `DbConnect`): a connection, or
 * the database's refusal — an answer, for the screen, never a refused command:
 * `call()` writes those to the diagnostics.
 */
export interface DbConnect {
  opened: DbOpened | null;
  refused: DbSqlError | null;
}

/** A logical database of a Redis keyspace (mirrors commands/db.rs, ADR 0099). */
export interface RedisDb {
  db: number;
  keys: number;
  expires: number;
}

/** The logical databases, or the server's refusal inside the answer. */
export interface RedisDbs {
  dbs: RedisDb[];
  error: DbSqlError | null;
}

/** One step of `SCAN` (mirrors commands/db.rs, ADR 0099). */
export interface RedisScan {
  cursor: number;
  keys: string[];
  error: DbSqlError | null;
}

/** What the tree shows of a key (mirrors commands/db.rs, ADR 0099). */
export interface RedisKeyInfo {
  name: string;
  /** `string`, `hash`, `list`, `set`, `zset`, `stream` — or `none`: gone. */
  kind: string;
  ttlMs: number | null;
}

/** A key's value and what is known of it, one page (mirrors commands/db.rs, ADR 0099). */
export interface RedisKey {
  name: string;
  kind: string;
  error: DbSqlError | null;
  encoding: string | null;
  memory: number | null;
  total: number | null;
  ttlMs: number | null;
  idleS: number | null;
  /** A string's page: the first 64 KiB. */
  text: string | null;
  /** The value was read whole. */
  whole: boolean;
  columns: string[];
  rows: (string | null)[][];
  /** Where the next page reads on (a cursor, an offset or an id); null — none. */
  next: string | null;
}

/** One entry of the slow log (mirrors commands/db.rs, ADR 0100): the verb and the first key alone. */
export interface RedisSlow {
  id: number;
  /** When it ran, unix seconds. */
  at: number;
  /** How long it took, microseconds. */
  us: number;
  command: string;
}

/** One client of `CLIENT LIST` (mirrors commands/db.rs, ADR 0100). */
export interface RedisClient {
  id: string;
  addr: string;
  name: string;
  ageS: number;
  idleS: number;
  db: number;
  cmd: string;
}

/** The overview of a Redis server (mirrors commands/db.rs, ADR 0100): what the
 *  server refused to tell is null — «unavailable», not zero. */
export interface RedisOverview {
  error: DbSqlError | null;
  memory: number | null;
  /** 0 — no limit. */
  maxMemory: number | null;
  policy: string | null;
  maxConns: number | null;
  keys: number | null;
  ops: number | null;
  hits: number | null;
  misses: number | null;
  conns: number | null;
  slow: RedisSlow[];
  clients: RedisClient[];
}

/** Another login of a server (mirrors model.rs `ServerLogin`). */
export interface ServerLogin {
  id: string;
  username: string;
  authMethod: AuthMethod;
  keyPath: string | null;
  hasSavedPassword: boolean;
  hasSavedSudo: boolean;
}

/** Which login a tab connects with (model.rs `LoginChoice`): a saved one
 *  (`""` — the profile's own), or a user typed for this connection only. */
export type TabLogin = { id: string } | { once: string };

/** Why sudo will not, whatever the password (mirrors sudo.rs `Refusal`). */
export type SudoRefusal =
  | "not-allowed"
  | "command-refused"
  | "no-sudo"
  | "needs-tty"
  | "account-locked"
  | "password-expired"
  | "no-answer"
  | "other";

/** Which saved password sudo already turned down this session (sudo.rs `Tried`). */
export type SudoTried = "nothing" | "saved" | "login";

/** Where the password sudo took came from (sudo.rs `Via`). */
export type SudoVia = "none" | "typed" | "saved" | "login";

/** What is known of sudo on a session before a password is tried (sudo.rs `Route`). */
export type SudoRoute =
  | { kind: "ready"; via: SudoVia }
  | { kind: "saved"; from: "saved" | "login" }
  | { kind: "password"; tried: SudoTried }
  | { kind: "refused"; why: SudoRefusal; said: string };

/** A check that got sudo going (commands/sudo.rs `SudoChecked`). */
export interface SudoChecked {
  via: SudoVia;
  /** The typed password was not saved in the keychain: it will be asked again. */
  rememberFailed: boolean;
}

/** A remote file/directory entry from SFTP (mirrors sftp.rs FileEntry). */
export interface FileEntry {
  name: string;
  path: string;
  isDir: boolean;
  isSymlink: boolean;
  size: number;
  /** Modification time, epoch seconds. */
  modified: number | null;
  /** Unix permission bits (the entry's own), if reported. */
  mode: number | null;
  /**
   * Windows DOS attributes as an `attrib`-style flag string (`-ar--`, slots
   * d/a/r/h/s). Filled only by the local panel on Windows, where `mode` does not
   * exist; always null over SFTP, which is POSIX.
   */
  attrs?: string | null;
  /** Owner user/group ids. */
  uid: number | null;
  gid: number | null;
  /** Resolved owner names (or null → frontend shows the numeric id). */
  user: string | null;
  group: string | null;
  /**
   * Set only on the synthetic drive rows of the Windows "This PC" level
   * (Phase 39.1, `drives.rs` → `drives.ts`). Null for real filesystem entries and
   * over SFTP, which is POSIX and has no such level.
   */
  drive?: import("./files/drives").DriveInfo | null;
}

/** A remote text file opened in the editor (mirrors sftp.rs TextFile). */
export interface TextFile {
  content: string;
  /** Original line-ending style, re-applied on save. */
  eol: "lf" | "crlf";
  size: number;
  /** Unix permission bits, if reported. */
  mode: number | null;
  /** Modification time, epoch seconds. */
  mtime: number | null;
  /** SHA-256 of the on-server bytes when opened (passed back for conflict check). */
  sha256: string;
  /** Best-effort hint that the file has no write bit set. */
  readOnly: boolean;
  /**
   * Encoding the file was decoded from (`utf-8`, `utf-16le-bom`, `windows-1251`…),
   * detected by the backend (textenc.rs). Passed back on save so the file is
   * rewritten in the same encoding rather than silently converted to UTF-8 —
   * Windows configs are commonly UTF-16 or a legacy codepage.
   */
  encoding: string;
}

/** Fresh metadata returned after a successful save (mirrors sftp.rs WriteResult). */
export interface WriteResult {
  sha256: string;
  size: number;
  mtime: number | null;
}

/** Payload for creating/updating a server profile. Backend assigns the id. */
export interface NewServerProfile {
  alias: string;
  host: string;
  port: number;
  username: string;
  authMethod: AuthMethod;
  keyPath: string | null;
  group: string | null;
  tags: string[];
  /** Always explicit from the form — saving retires the legacy tag fallback. */
  prod: boolean;
  autoRecord: boolean;
  noAi: boolean;
  chatPromptId: string | null;
  execMode: AiExecMode | null;
  proxy: ServerProxy | null;
  /** `storedPathSync(mode)` — null for "ask". */
  pathSync: string | null;
  icon: string;
  iconColor: string;
  /** The other logins (ADR 0074); a new one's id is named by the form. */
  logins: Pick<ServerLogin, "id" | "username" | "authMethod" | "keyPath">[];
  defaultLogin: string;
  askLogin: boolean;
  /** The port-forwarding rules (ADR 0088), in full — no secrets ride on them. */
  forwards?: ForwardRule[];
}

/** Metadata about a stored session recording (from its asciicast header). */
export interface RecordingMeta {
  path: string;
  title: string;
  /** Free-form description set by the user when saving the recording. */
  description: string;
  /** Server/host the session was recorded on (preserved across title renames). */
  server: string;
  width: number;
  height: number;
  /** Recording start time, epoch seconds. */
  timestamp: number;
  /** File size in bytes. */
  size: number;
  /** Broadcast batch id — set only for group (synchronous-input) recordings; groups
   *  recordings made from one broadcast session into a bundle in the library. */
  batchId?: string;
  /** User-given name of the broadcast bundle (set when naming the group on stop). */
  batchLabel?: string;
}

/** One round of the server's keyboard-interactive login questions that vterm
 *  couldn't answer itself (mirrors kbdauth.rs `AuthRequest`). All text comes from
 *  the server — show it as plain text. */
export interface AuthPromptRequest {
  /** "server" — the target; "proxy" — the jump host. */
  stage: "server" | "proxy";
  host: string;
  username: string;
  name: string;
  instructions: string;
  /** `echo` false → a secret field. */
  prompts: { prompt: string; echo: boolean }[];
}

/**
 * Captured result of one driver command — git, docker, kubectl, a network
 * probe, the access check (mirror of `exec::ExecOutput`). A timeout and a
 * program that cannot start arrive as a non-zero `exitCode` with a note in
 * `stderr`, so every panel reads one shape.
 */
export interface ExecOutput {
  stdout: string;
  stderr: string;
  exitCode: number;
}

/** The tone of a message — of its toast, and of its entry in the journal. */
export type JournalKind = "error" | "success" | "info";

/**
 * One entry of the journal of notifications (mirror of `journal::Entry`, ADR
 * 0062): a message the app showed, and the times it was said. `source` is an id
 * of `notifications/journal.ts`; `server` is the server's name at the time.
 */
export interface JournalEntry {
  id: string;
  kind: JournalKind;
  text: string;
  source: string | null;
  serverId: string | null;
  server: string | null;
  /** The window it was last said in: `main`, `win-2`. */
  window: string | null;
  /** Unix ms: the first and the last time it was said. */
  first: number;
  last: number;
  count: number;
  read: boolean;
}

/** What every window hears after the journal changed (mirror of `journal::Summary`). */
export interface JournalSummary {
  rev: number;
  total: number;
  unreadErrors: boolean;
}

/** How much a diagnostics event matters (mirror of `diag::Level`, ADR 0063). */
export type DiagLevel = "error" | "warn" | "info" | "debug" | "trace";

/**
 * One diagnostics event as the file keeps it (mirror of `diag::Event`): what the
 * app did, in technical English — data, not interface text. Absent fields were
 * not said.
 */
export interface DiagEvent {
  /** Unix ms. */
  at: number;
  level: DiagLevel;
  source?: string;
  text: string;
  /** What kind of event it is: the list titles it (`diag.code.<code>`). */
  code?: string;
  fields?: Record<string, string | number | boolean>;
  sid?: string;
  serverId?: string;
  server?: string;
  /** The window it happened in. */
  win?: string;
  /** How many times: a repeat line counts its series. */
  count?: number;
  /** It was a message the user saw. */
  shown?: boolean;
}

/** A page of diagnostics (mirror of `diag::query::Page`). */
export interface DiagPage {
  events: DiagEvent[];
  more: boolean;
  /** Per facet (`level`, `source`, `server`): each value and how many the filter would show. */
  counts: Record<string, Record<string, number>>;
  total: number;
  unreadable: number;
}

/** The diagnostics as Settings → Journal shows them (mirror of `diag::State`). */
export interface DiagState {
  level: DiagLevel;
  /** The most the files take, in MB. */
  sizeMb: number;
  panics: number;
  bytes: number;
  /** Why the last write failed; null — it did not. */
  error: string | null;
  folder: string | null;
}

/** What every window hears when the threshold changed or a panic was written (`diag::News`). */
export interface DiagNews {
  level: DiagLevel;
  sizeMb: number;
  panics: number;
}

/** A run of a formatter (mirror of `format::FormatRun`, ADR 0076). */
export interface FormatRun {
  /** False: the program is not installed where the file lives. */
  found: boolean;
  stdout: string;
  stderr: string;
  code: number;
}
