// Server profiles, folder tree, and config backup export/import.
import { call } from "./call";
import { open, save } from "@tauri-apps/plugin-dialog";
import type { DbProfile, NewServerProfile, ServerProfile } from "../types";

// ── Server profiles ───────────────────────────────────────────────────────────

export function listServers(): Promise<ServerProfile[]> {
  return call<ServerProfile[]>("list_servers");
}

export function addServer(profile: NewServerProfile): Promise<ServerProfile> {
  return call<ServerProfile>("add_server", { profile });
}

export function updateServer(
  id: string,
  profile: NewServerProfile,
): Promise<ServerProfile> {
  return call<ServerProfile>("update_server", { id, profile });
}

export function deleteServer(id: string): Promise<void> {
  return call<void>("delete_server", { id });
}

/** Save a server's free-form notes (Markdown). Dedicated to the notes window so it
 *  never clobbers a concurrent profile edit; returns the updated profile. */
export function setServerNotes(id: string, notes: string): Promise<ServerProfile> {
  return call<ServerProfile>("set_server_notes", { id, notes });
}

/** Save how path sync starts on a server (`storedPathSync`, null = ask). Its own
 *  command, like the notes, so the path-sync question never writes back a stale
 *  copy of the profile; returns the updated profile. */
export function setServerPathSync(id: string, mode: string | null): Promise<ServerProfile> {
  return call<ServerProfile>("set_server_path_sync", { id, mode });
}

/** Forget any stored password/passphrase for a server (its sudo password and its proxy's too). */
export function forgetSecrets(id: string): Promise<void> {
  return call<void>("forget_secrets", { id });
}

/** Forget only the login secret a server turned down — of that login (`""` — the
 *  first; ADR 0074) — not its sudo password, not its proxy's. */
export function forgetLoginSecret(id: string, login = ""): Promise<void> {
  return call<void>("forget_login_secret", { id, login });
}

/** Store a server's own secret (password or key passphrase) in the OS keychain;
 *  the kind follows the server's auth method. Returns the updated profile — the
 *  saved-secret hint it carries is the one the backend just wrote. */
export function saveServerSecret(serverId: string, secret: string, login?: string): Promise<ServerProfile> {
  return call<ServerProfile>("save_server_secret", { serverId, secret, login: login ?? null });
}

/**
 * Keep a user typed for one connection as a login of the server ("Add to the
 * profile", ADR 0074): it logs in with a password. Returns the server as it is
 * now and the new login's id.
 */
export function addServerLogin(serverId: string, username: string): Promise<{ server: ServerProfile; loginId: string }> {
  return call("add_server_login", { serverId, username });
}

/** Store a server's proxy/jump host secret (password or passphrase) in the OS
 *  keychain. The secret kind follows the proxy's own auth method. */
export function saveProxySecret(serverId: string, secret: string): Promise<void> {
  return call<void>("save_proxy_secret", { serverId, secret });
}

// ── Folders ─────────────────────────────────────────────────────────────────

/** All folder paths ("/"-separated, e.g. "Production/EU"). */
export function listFolders(): Promise<string[]> {
  return call<string[]>("list_folders");
}

/** Create a folder (and any missing ancestors); returns the full folder list. */
export function addFolder(path: string): Promise<string[]> {
  return call<string[]>("add_folder", { path });
}

/** Delete a folder and its descendants; servers inside move to the root. */
export function deleteFolder(path: string): Promise<void> {
  return call<void>("delete_folder", { path });
}

/** Delete a folder and its descendants **together with every server inside**
 *  (their saved secrets and live sessions are dropped too). */
export function deleteFolderWithServers(path: string): Promise<void> {
  return call<void>("delete_folder_with_servers", { path });
}

/** Move a folder (with its subtree) under newParent (null/empty = root). */
export function moveFolder(
  path: string,
  newParent: string | null,
): Promise<void> {
  return call<void>("move_folder", { path, newParent });
}

/** Rename a folder in place (keeps its parent), renaming its whole subtree. */
export function renameFolder(path: string, newName: string): Promise<void> {
  return call<void>("rename_folder", { path, newName });
}

/** Move a server into a folder (null/empty = root). */
export function setServerGroup(
  id: string,
  group: string | null,
): Promise<ServerProfile> {
  return call<ServerProfile>("set_server_group", { id, group });
}

// ── Backup (export / import) ───────────────────────────────────────────────────

/** Which data sections a backup carries — also the export preset the user picks. */
export type BackupKind = "servers" | "settings" | "recordings" | "all";

/**
 * What a backup file holds, read without restoring anything (v1.20) — the
 * import preview. A section the backup does not carry is `null` (`settings`:
 * whether it carries a settings snapshot).
 */
export interface BackupContents {
  kind: BackupKind;
  servers: ServerProfile[] | null;
  folders: string[] | null;
  settings: boolean;
  recordings: number | null;
  /** How many recipes of the library it carries (ADR 0071); absent in an older backup. */
  scripts?: number | null;
  /** How many project files of the library it carries (ADR 0095); absent in an older backup. */
  projects?: number | null;
  /** The databases of this computer (ADR 0080) — with the servers; `null` without them. */
  localDatabases?: DbProfile[] | null;
}

/** The server catalog an import writes: assembled by `backupimport.ts`. */
export interface ImportCatalog {
  servers: ServerProfile[];
  folders: string[];
}

/**
 * Result of importing a backup. `servers`/`folders` count the catalog written
 * and `recordings` the recordings extracted — `null` when nothing of the kind
 * was written. `kind` echoes the backup's declared kind; `settings` is its UI
 * snapshot, applied by the caller only if it was chosen.
 */
export interface ImportResult {
  kind: BackupKind;
  servers: number | null;
  folders: number | null;
  recordings: number | null;
  /** Recipes written into the library; `null` — none asked for or none carried. */
  scripts?: number | null;
  /** Project files written into the library's projects folder; `null` — none asked for or none carried. */
  projects?: number | null;
  /** Databases of this computer added; `null` — none asked for. */
  localDatabases?: number | null;
  settings: unknown | null;
}

/**
 * What an export wrote beyond the servers: the databases of this computer and
 * the recipes (`null` — not in this kind of backup), and how many files of the
 * recipes folder were left out — the library reads them neither (larger than
 * 64 KB, not text, past the 300 it reads).
 */
export interface ExportResult {
  localDatabases: number | null;
  scripts: number | null;
  scriptsSkipped: number;
  /** Project files of the library written; `null` — not in this kind of backup. */
  projects: number | null;
  projectsSkipped: number;
}

/**
 * Write a backup `.zip` archive to `path`. `kind` chooses which sections go in
 * (servers + folders, UI settings, recordings, or all). Secrets are never
 * exported — they stay in the OS keychain.
 */
export function exportBackup(path: string, kind: BackupKind, settings: unknown): Promise<ExportResult> {
  return call<ExportResult>("export_backup", { path, kind, settings });
}

/** What the backup at `path` holds (`.zip` archive or legacy `.json`); nothing is written. */
export function readBackup(path: string): Promise<BackupContents> {
  return call<BackupContents>("read_backup", { path });
}

/**
 * Restore a backup from `path`: write `catalog` (null — leave the servers as
 * they are), add `localDatabases` to the databases of this computer (null —
 * none; one already here stays as it is), extract the recordings when
 * `recordings` is set, the recipes of the library when `scripts` is (a recipe
 * whose name is taken stays as it is), and its projects when `projects` is (a
 * project of a taken name lands under a suffixed one). The backup's own server
 * list is never written as is.
 */
export function importBackup(
  path: string,
  catalog: ImportCatalog | null,
  recordings: boolean,
  scripts = false,
  projects = false,
  localDatabases: DbProfile[] | null = null,
): Promise<ImportResult> {
  return call<ImportResult>("import_backup", { path, catalog, recordings, scripts, projects, localDatabases });
}

/** Native "save as" dialog for a backup archive; returns the chosen path or null. */
export function pickBackupSavePath(defaultName: string): Promise<string | null> {
  return save({
    defaultPath: defaultName,
    filters: [{ name: "vterm backup", extensions: ["zip"] }],
  });
}

/** Native open dialog for a backup file; returns the chosen path or null. */
export async function pickBackupFile(): Promise<string | null> {
  const res = await open({
    multiple: false,
    directory: false,
    title: "Import backup",
    // Accept the current .zip archives and legacy .json backups.
    filters: [{ name: "vterm backup", extensions: ["zip", "json"] }],
  });
  return typeof res === "string" ? res : null;
}

/** Open a native file picker for a private key; returns the chosen path or null. */
export async function pickKeyFile(): Promise<string | null> {
  const res = await open({
    multiple: false,
    directory: false,
    title: "Select private key",
  });
  return typeof res === "string" ? res : null;
}
