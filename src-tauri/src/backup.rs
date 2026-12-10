//! Backup export/import.
//!
//! A backup is a portable **`.zip` archive** holding any combination of four
//! data sections — server profiles + folder structure + the databases of this
//! computer (`servers`), the UI settings snapshot (`settings`), session
//! recordings (`recordings`) and the recipes of the app's own folder
//! (`scripts`, a full backup only). The
//! user picks what to export via a preset *kind* (`servers` / `settings` /
//! `recordings` / `all`).
//!
//! Every archive carries a `manifest.json` at its root identifying the app, the
//! kind, and the sections present; import reads it to auto-detect what to restore
//! (and which sections to leave untouched). `servers`/`settings` live in an inner
//! `backup.json`; recordings are stored as `recordings/*.cast`.
//!
//! Secrets are intentionally **never** included — passwords/passphrases live in
//! the OS keychain (see secrets.rs) and are not portable. An import is shown
//! first (`read_backup`): the frontend changes logins and key paths, resets
//! `hasSavedPassword` where this keychain has no secret, and replaces the
//! catalog or adds to it (`backupimport.ts`); `import_backup` in lib.rs writes
//! that catalog, never the archive's own list as is.
//!
//! The pure functions here (build/encode/decode, manifest and archive helpers)
//! are unit-tested; `import_backup` in lib.rs wraps them with state.

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::error::{AppError, AppResult};
use crate::model::{DbProfile, ServerProfile};

/// Current backup schema version. Bump on breaking changes; `decode` rejects
/// versions newer than this.
pub const BACKUP_VERSION: u32 = 1;

/// Data-section identifiers (also used as the manifest's `sections` entries).
pub const SECTION_SERVERS: &str = "servers";
pub const SECTION_SETTINGS: &str = "settings";
pub const SECTION_RECORDINGS: &str = "recordings";
/// The recipes of the app's own folder (ADR 0071) — in a full backup only.
pub const SECTION_SCRIPTS: &str = "scripts";
/// The projects of the library's folder (ADR 0095) — in a full backup only.
pub const SECTION_PROJECTS: &str = "projects";

/// Backup preset kinds the user can choose to export.
pub const KIND_SERVERS: &str = "servers";
pub const KIND_SETTINGS: &str = "settings";
pub const KIND_RECORDINGS: &str = "recordings";
pub const KIND_ALL: &str = "all";

/// Archive member names.
pub const MANIFEST_NAME: &str = "manifest.json";
pub const BACKUP_NAME: &str = "backup.json";
pub const RECORDINGS_PREFIX: &str = "recordings/";
pub const SCRIPTS_PREFIX: &str = "scripts/";
pub const PROJECTS_PREFIX: &str = "projects/";

/// Which data sections a chosen backup `kind` includes. The `servers` section
/// carries the folder structure too; an unknown kind falls back to a full backup.
pub fn sections_for_kind(kind: &str) -> Vec<String> {
    match kind {
        KIND_SERVERS => vec![SECTION_SERVERS.into()],
        KIND_SETTINGS => vec![SECTION_SETTINGS.into()],
        KIND_RECORDINGS => vec![SECTION_RECORDINGS.into()],
        _ => vec![
            SECTION_SERVERS.into(),
            SECTION_SETTINGS.into(),
            SECTION_RECORDINGS.into(),
            SECTION_SCRIPTS.into(),
            SECTION_PROJECTS.into(),
        ],
    }
}

/// Identification document at the root of every backup archive (`manifest.json`).
/// Import reads it to learn what the archive holds and restore only those sections.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Manifest {
    /// App marker ("vterm").
    pub app: String,
    pub version: u32,
    /// The user-chosen preset: "servers" | "settings" | "recordings" | "all".
    pub kind: String,
    /// Export time (epoch seconds); informational.
    #[serde(default)]
    pub exported_at: u64,
    /// Data sections present in the archive — drives a section-aware restore.
    #[serde(default)]
    pub sections: Vec<String>,
}

impl Manifest {
    /// Is `section` (one of the `SECTION_*` ids) present in this archive?
    pub fn has(&self, section: &str) -> bool {
        self.sections.iter().any(|s| s == section)
    }
}

/// Assemble the manifest for a chosen `kind`.
pub fn build_manifest(kind: &str, exported_at: u64) -> Manifest {
    Manifest {
        app: "vterm".to_string(),
        version: BACKUP_VERSION,
        kind: kind.to_string(),
        exported_at,
        sections: sections_for_kind(kind),
    }
}

/// Serialize the manifest to pretty JSON.
pub fn encode_manifest(m: &Manifest) -> AppResult<String> {
    serde_json::to_string_pretty(m)
        .map_err(|e| AppError::Message(format!("serialize manifest: {e}")))
}

/// Parse and validate a manifest. Rejects malformed JSON and future schema versions.
pub fn decode_manifest(bytes: &[u8]) -> AppResult<Manifest> {
    let m: Manifest = serde_json::from_slice(bytes)
        .map_err(|e| AppError::Message(format!("not a valid vterm backup manifest: {e}")))?;
    if m.version == 0 || m.version > BACKUP_VERSION {
        return Err(AppError::Message(format!(
            "unsupported backup version {} (this build understands up to {})",
            m.version, BACKUP_VERSION
        )));
    }
    Ok(m)
}

/// Reduce an archive's `recordings/<name>` entry to a safe `*.cast` file name,
/// defending against zip-slip / nested paths. `None` for directory entries,
/// non-`.cast` files, or anything with traversal segments.
pub fn safe_recording_name(entry: &str) -> Option<String> {
    let base = entry.rsplit(['/', '\\']).next().unwrap_or(entry);
    if base.is_empty() || base == ".." || base == "." || !base.ends_with(".cast") {
        return None;
    }
    Some(base.to_string())
}

/// Reduce an archive's `scripts/<name>` entry to a safe file name of the
/// library, like [`safe_recording_name`]: `None` for anything but one `*.sh`,
/// `*.yml` or `*.yaml` component.
pub fn safe_script_name(entry: &str) -> Option<String> {
    let rest = entry.strip_prefix(SCRIPTS_PREFIX)?;
    crate::scenarios::library_file_name(rest).ok()
}

/// The recipes and playbooks an archive carries: (entry index, safe name).
pub fn script_entries(zip: &mut Archive) -> AppResult<Vec<(usize, String)>> {
    let mut out = Vec::new();
    for i in 0..zip.len() {
        let f = zip
            .by_index(i)
            .map_err(|e| AppError::Message(format!("read archive entry: {e}")))?;
        let Ok(name) = f.name() else {
            continue;
        };
        if let Some(safe) = safe_script_name(&name) {
            out.push((i, safe));
        }
    }
    Ok(out)
}

/// Reduce an archive's `projects/<rel>` entry to a safe relative path, against
/// zip-slip like [`safe_script_name`]]: every segment a safe component. A
/// project of the library is a folder, so one segment alone — a directory
/// entry, or the prefix itself — is `None`.
pub fn safe_project_path(entry: &str) -> Option<String> {
    let rest = entry.strip_prefix(PROJECTS_PREFIX)?;
    if !crate::localfile::safe_rel(rest) || !rest.contains('/') {
        return None;
    }
    Some(rest.to_string())
}

/// The projects of the library an archive carries: (entry index, safe relative
/// path, at least `name/file`).
pub fn project_entries(zip: &mut Archive) -> AppResult<Vec<(usize, String)>> {
    let mut out = Vec::new();
    for i in 0..zip.len() {
        let f = zip
            .by_index(i)
            .map_err(|e| AppError::Message(format!("read archive entry: {e}")))?;
        let Ok(name) = f.name() else {
            continue;
        };
        if let Some(safe) = safe_project_path(&name) {
            out.push((i, safe));
        }
    }
    Ok(out)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Backup {
    pub version: u32,
    /// Export time (epoch seconds); informational.
    #[serde(default)]
    pub exported_at: u64,
    /// App marker ("vterm"); informational.
    #[serde(default)]
    pub app: String,
    #[serde(default)]
    pub servers: Vec<ServerProfile>,
    #[serde(default)]
    pub folders: Vec<String>,
    /// The databases this computer reaches itself (ADR 0080) — part of the
    /// catalog, so of the `servers` section. Older backups carry none.
    #[serde(default)]
    pub local_databases: Vec<DbProfile>,
    /// Opaque UI settings (frontend localStorage snapshot); backend doesn't
    /// interpret it.
    #[serde(default)]
    pub settings: Option<Value>,
}

/// Assemble a backup document from current state.
pub fn build(
    servers: Vec<ServerProfile>,
    folders: Vec<String>,
    local_databases: Vec<DbProfile>,
    settings: Option<Value>,
    exported_at: u64,
) -> Backup {
    Backup {
        version: BACKUP_VERSION,
        exported_at,
        app: "vterm".to_string(),
        servers,
        folders,
        local_databases,
        settings,
    }
}

/// Serialize a backup to pretty JSON.
pub fn encode(backup: &Backup) -> AppResult<String> {
    serde_json::to_string_pretty(backup)
        .map_err(|e| AppError::Message(format!("serialize backup: {e}")))
}

/// Parse and validate a backup document. Rejects malformed JSON and unsupported
/// (future) schema versions.
pub fn decode(bytes: &[u8]) -> AppResult<Backup> {
    let backup: Backup = serde_json::from_slice(bytes)
        .map_err(|e| AppError::Message(format!("not a valid vterm backup: {e}")))?;
    if backup.version == 0 || backup.version > BACKUP_VERSION {
        return Err(AppError::Message(format!(
            "unsupported backup version {} (this build understands up to {})",
            backup.version, BACKUP_VERSION
        )));
    }
    Ok(backup)
}

/// Normalize the folder list restored from a backup: sorted and de-duplicated.
pub fn normalize_folders(mut folders: Vec<String>) -> Vec<String> {
    folders.sort();
    folders.dedup();
    folders
}

/// A backup archive held in memory.
pub type Archive = zip::ZipArchive<std::io::Cursor<Vec<u8>>>;

/// Open a `.zip` backup: the archive, its manifest and — when the manifest
/// declares servers or settings — the inner `backup.json`.
pub fn open_archive(bytes: Vec<u8>) -> AppResult<(Archive, Manifest, Option<Backup>)> {
    use std::io::Read;
    let mut zip = zip::ZipArchive::new(std::io::Cursor::new(bytes))
        .map_err(|e| AppError::Message(format!("open backup archive: {e}")))?;
    let mut read = |name: &str, missing: &str| -> AppResult<Vec<u8>> {
        let mut f = zip
            .by_name(name)
            .map_err(|_| AppError::Message(missing.into()))?;
        let mut buf = Vec::new();
        f.read_to_end(&mut buf)
            .map_err(|e| AppError::Message(format!("read {name}: {e}")))?;
        Ok(buf)
    };
    let manifest = decode_manifest(&read(MANIFEST_NAME, "not a vterm backup (no manifest)")?)?;
    let doc = if manifest.has(SECTION_SERVERS) || manifest.has(SECTION_SETTINGS) {
        Some(decode(&read(
            BACKUP_NAME,
            "backup archive missing backup.json",
        )?)?)
    } else {
        None
    };
    Ok((zip, manifest, doc))
}

/// The recordings an archive carries: (entry index, safe `*.cast` name).
pub fn recording_entries(zip: &mut Archive) -> AppResult<Vec<(usize, String)>> {
    let mut out = Vec::new();
    for i in 0..zip.len() {
        let f = zip
            .by_index(i)
            .map_err(|e| AppError::Message(format!("read archive entry: {e}")))?;
        // An entry whose name cannot be read is no safe recording name either:
        // skipped, like one that would leave the recordings directory.
        let Ok(name) = f.name() else {
            continue;
        };
        if !name.starts_with(RECORDINGS_PREFIX) {
            continue;
        }
        if let Some(safe) = safe_recording_name(&name) {
            out.push((i, safe));
        }
    }
    Ok(out)
}

/// What a backup holds, read without restoring anything (v1.20). The import
/// preview shows it; what is written — and how the servers are changed on the
/// way — the frontend decides (`backupimport.ts`).
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupContents {
    /// The backup's declared kind; "all" for a legacy JSON backup.
    pub kind: String,
    /// Server profiles; None when the backup has no servers section.
    pub servers: Option<Vec<ServerProfile>>,
    pub folders: Option<Vec<String>>,
    /// The databases of this computer; None when the backup has no servers section.
    pub local_databases: Option<Vec<DbProfile>>,
    /// The backup carries a settings snapshot.
    pub settings: bool,
    /// How many recordings it carries; None when it has no recordings section.
    pub recordings: Option<usize>,
    /// How many recipes it carries; None when it has no scripts section.
    pub scripts: Option<usize>,
    /// How many project files it carries; None when it has no projects section.
    pub projects: Option<usize>,
}

/// Read what a backup file (`.zip` archive or legacy JSON) holds.
pub fn read_contents(bytes: Vec<u8>) -> AppResult<BackupContents> {
    // Zip files start with the "PK" local-file-header magic.
    if !bytes.starts_with(b"PK") {
        let doc = decode(&bytes)?;
        return Ok(BackupContents {
            kind: KIND_ALL.to_string(),
            settings: doc.settings.is_some(),
            servers: Some(doc.servers),
            folders: Some(normalize_folders(doc.folders)),
            local_databases: Some(doc.local_databases),
            recordings: None,
            scripts: None,
            projects: None,
        });
    }
    let (mut zip, manifest, doc) = open_archive(bytes)?;
    let recordings = if manifest.has(SECTION_RECORDINGS) {
        Some(recording_entries(&mut zip)?.len())
    } else {
        None
    };
    let scripts = if manifest.has(SECTION_SCRIPTS) {
        Some(script_entries(&mut zip)?.len())
    } else {
        None
    };
    let projects = if manifest.has(SECTION_PROJECTS) {
        Some(project_entries(&mut zip)?.len())
    } else {
        None
    };
    let settings =
        manifest.has(SECTION_SETTINGS) && doc.as_ref().is_some_and(|d| d.settings.is_some());
    let (servers, folders, local_databases) = match doc {
        Some(d) if manifest.has(SECTION_SERVERS) => (
            Some(d.servers),
            Some(normalize_folders(d.folders)),
            Some(d.local_databases),
        ),
        _ => (None, None, None),
    };
    Ok(BackupContents {
        kind: manifest.kind,
        servers,
        folders,
        local_databases,
        settings,
        recordings,
        scripts,
        projects,
    })
}

/// What a backup at `path` holds — the import preview; nothing is written.
#[tauri::command]
pub fn read_backup(path: String) -> AppResult<BackupContents> {
    let bytes = std::fs::read(&path).map_err(|e| AppError::Message(format!("read {path}: {e}")))?;
    read_contents(bytes)
}

/// A server catalog to be written by an import: every profile has an id, and
/// no two share one — the keychain keeps secrets by id, so a repeated id would
/// hand one server's password to another.
pub fn check_catalog(servers: &[ServerProfile]) -> AppResult<()> {
    let mut seen = std::collections::HashSet::new();
    for s in servers {
        if s.id.trim().is_empty() {
            return Err(AppError::Message(
                "backup import: a server without an id".into(),
            ));
        }
        if !seen.insert(s.id.as_str()) {
            return Err(AppError::Message(format!(
                "backup import: server id {} appears twice",
                s.id
            )));
        }
        // Each login's id names its keychain scope (ADR 0074): plain and once.
        let mut logins = std::collections::HashSet::new();
        for l in &s.logins {
            if !crate::model::valid_login_id(&l.id) || !logins.insert(l.id.as_str()) {
                return Err(AppError::Message(format!(
                    "backup import: server {} has a login id that cannot be used: {}",
                    s.id, l.id
                )));
            }
        }
        // So does each database's, and its fields reach a login and the argv of
        // the user's client (ADR 0080).
        let mut databases = std::collections::HashSet::new();
        for d in &s.databases {
            if crate::db::check_profile(d).is_err() || !databases.insert(d.id.as_str()) {
                return Err(AppError::Message(format!(
                    "backup import: server {} has a database that cannot be used: {}",
                    s.id, d.id
                )));
            }
        }
    }
    Ok(())
}

/// The databases of this computer after an import adds `incoming` to
/// `current` (ADR 0080): an import only adds — one whose id is here already
/// stays as it is, none is removed or changed. Each added one is checked like
/// a profile the form saves, and has no saved password: the keychain holds
/// passwords by id, and this id is new here. Nothing is written by this.
pub fn local_additions(
    current: &[DbProfile],
    incoming: Vec<DbProfile>,
) -> AppResult<(Vec<DbProfile>, usize)> {
    let mut seen = std::collections::HashSet::new();
    let mut next = current.to_vec();
    let mut added = 0usize;
    for mut d in incoming {
        let usable = crate::db::check_profile(&d).is_ok()
            && crate::db::net::Addr::of(d.kind, &d.host, d.port)
                .on_this_computer()
                .is_ok();
        if !usable || !seen.insert(d.id.clone()) {
            return Err(AppError::Message(format!(
                "backup import: a database of this computer that cannot be used: {}",
                d.id
            )));
        }
        if current.iter().any(|c| c.id == d.id) {
            continue;
        }
        d.has_saved_password = false;
        next.push(d);
        added += 1;
    }
    Ok((next, added))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::AuthMethod;

    fn sample_server() -> ServerProfile {
        ServerProfile {
            id: "srv-1".into(),
            alias: "Web".into(),
            host: "10.0.0.1".into(),
            port: 22,
            username: "root".into(),
            auth_method: AuthMethod::Key,
            key_path: Some("/home/u/.ssh/id_ed25519".into()),
            has_saved_password: false,
            has_saved_sudo: false,
            group: Some("Prod".into()),
            tags: vec!["web".into()],
            prod: None,
            auto_record: true,
            no_ai: false,
            chat_prompt_id: None,
            exec_mode: None,
            proxy: None,
            path_sync: None,
            notes: String::new(),
            icon: String::new(),
            icon_color: String::new(),
            logins: Vec::new(),
            default_login: String::new(),
            ask_login: false,
            databases: Vec::new(),
            forwards: Vec::new(),
        }
    }

    fn local_db(id: &str) -> DbProfile {
        DbProfile {
            id: id.into(),
            name: "Local".into(),
            kind: crate::model::DbKind::Postgres,
            host: "127.0.0.1".into(),
            port: 5432,
            database: "app".into(),
            user: "postgres".into(),
            has_saved_password: true,
            read_only: false,
            container: None,
        }
    }

    #[test]
    fn round_trip_preserves_servers_and_folders() {
        let backup = build(
            vec![sample_server()],
            vec!["Prod".into(), "Prod/EU".into()],
            vec![local_db("pg")],
            Some(serde_json::json!({ "theme": "dracula", "fontSize": 14 })),
            1_700_000_000,
        );
        let json = encode(&backup).unwrap();
        // camelCase contract for the frontend.
        assert!(json.contains("\"exportedAt\""));
        assert!(json.contains("\"hasSavedPassword\""));

        let back = decode(json.as_bytes()).unwrap();
        assert_eq!(back.version, BACKUP_VERSION);
        assert_eq!(back.servers.len(), 1);
        assert_eq!(back.servers[0].alias, "Web");
        assert_eq!(back.folders, vec!["Prod", "Prod/EU"]);
        assert_eq!(back.local_databases[0].id, "pg");
        assert!(json.contains("\"localDatabases\""));
        assert_eq!(back.settings.unwrap()["theme"], "dracula");
    }

    #[test]
    fn backup_never_contains_secret_fields() {
        // ServerProfile has no password/passphrase field, so a backup can't leak
        // one. Guard against that invariant regressing.
        let json = encode(&build(
            vec![sample_server()],
            vec![],
            vec![local_db("pg")],
            None,
            0,
        ))
        .unwrap();
        let lower = json.to_lowercase();
        assert!(!lower.contains("\"password\""));
        assert!(!lower.contains("passphrase"));
    }

    fn archive(manifest_kind: &str, doc: Option<&Backup>, casts: &[&str]) -> Vec<u8> {
        use std::io::Write;
        let mut zip = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
        let opts = zip::write::SimpleFileOptions::default();
        zip.start_file(MANIFEST_NAME, opts).unwrap();
        zip.write_all(
            encode_manifest(&build_manifest(manifest_kind, 0))
                .unwrap()
                .as_bytes(),
        )
        .unwrap();
        if let Some(doc) = doc {
            zip.start_file(BACKUP_NAME, opts).unwrap();
            zip.write_all(encode(doc).unwrap().as_bytes()).unwrap();
        }
        for name in casts {
            zip.start_file(*name, opts).unwrap();
            zip.write_all(b"{}\n").unwrap();
        }
        zip.finish().unwrap().into_inner()
    }

    #[test]
    fn contents_of_a_full_archive_are_read_without_restoring() {
        let doc = build(
            vec![sample_server()],
            vec!["Prod".into(), "Dev".into(), "Prod".into()],
            vec![local_db("pg")],
            Some(serde_json::json!({ "theme": "nord" })),
            0,
        );
        let bytes = archive(
            KIND_ALL,
            Some(&doc),
            &[
                "recordings/a.cast",
                "recordings/../evil.cast",
                "recordings/notes.txt",
            ],
        );
        let c = read_contents(bytes).unwrap();
        assert_eq!(c.kind, KIND_ALL);
        assert_eq!(c.servers.unwrap()[0].id, "srv-1");
        assert_eq!(c.folders.unwrap(), vec!["Dev", "Prod"]);
        assert_eq!(c.local_databases.unwrap()[0].id, "pg");
        assert!(c.settings);
        // Only entries that would be restored are counted.
        assert_eq!(c.recordings, Some(2));
    }

    #[test]
    fn contents_name_only_the_sections_an_archive_declares() {
        let doc = build(
            vec![sample_server()],
            vec![],
            vec![local_db("pg")],
            Some(serde_json::json!({})),
            0,
        );
        let c = read_contents(archive(KIND_SETTINGS, Some(&doc), &[])).unwrap();
        assert!(c.servers.is_none() && c.folders.is_none() && c.recordings.is_none());
        // The databases of this computer travel with the servers, not the settings.
        assert!(c.local_databases.is_none());
        assert!(c.settings);
        let c = read_contents(archive(KIND_RECORDINGS, None, &["recordings/x.cast"])).unwrap();
        assert!(c.servers.is_none() && !c.settings);
        assert_eq!(c.recordings, Some(1));
    }

    #[test]
    fn contents_of_a_legacy_json_backup_are_everything_but_recordings() {
        let json = encode(&build(
            vec![sample_server()],
            vec!["A".into()],
            vec![],
            None,
            0,
        ))
        .unwrap();
        let c = read_contents(json.into_bytes()).unwrap();
        assert_eq!(c.kind, KIND_ALL);
        assert_eq!(c.servers.unwrap().len(), 1);
        assert!(!c.settings);
        assert!(c.recordings.is_none());
    }

    #[test]
    fn an_archive_without_its_document_is_refused() {
        assert!(read_contents(archive(KIND_ALL, None, &[])).is_err());
        assert!(read_contents(b"PK not a zip".to_vec()).is_err());
    }

    #[test]
    fn a_catalog_with_a_missing_or_repeated_id_is_refused() {
        let a = sample_server();
        let mut b = sample_server();
        b.id = "srv-2".into();
        assert!(check_catalog(&[a.clone(), b.clone()]).is_ok());
        assert!(check_catalog(&[a.clone(), a.clone()]).is_err());
        b.id = " ".into();
        assert!(check_catalog(&[a, b]).is_err());
        let mut c = sample_server();
        c.databases = vec![crate::model::DbProfile {
            id: "d".into(),
            name: String::new(),
            kind: crate::model::DbKind::Mysql,
            host: "--defaults-file=/tmp/x".into(),
            port: 3306,
            database: String::new(),
            user: "root".into(),
            has_saved_password: false,
            read_only: false,
            container: None,
        }];
        assert!(check_catalog(&[c]).is_err());
    }

    #[test]
    fn an_import_only_adds_databases_of_this_computer() {
        let mut mine = local_db("pg");
        mine.name = "Mine".into();
        let mut same_id = local_db("pg");
        same_id.port = 6543;
        let mut new = local_db("my");
        new.kind = crate::model::DbKind::Mysql;
        new.port = 3306;
        let (next, added) =
            local_additions(std::slice::from_ref(&mine), vec![same_id, new]).unwrap();
        assert_eq!(added, 1);
        // The one already here is not changed, the added one has no saved password.
        assert_eq!(next[0], mine);
        assert_eq!(next[1].id, "my");
        assert!(!next[1].has_saved_password);
        // Nothing here is removed by a backup that does not name it.
        let (next, added) = local_additions(std::slice::from_ref(&mine), vec![]).unwrap();
        assert_eq!((next.len(), added), (1, 0));
    }

    #[test]
    fn an_import_refuses_a_database_this_computer_cannot_use() {
        let mut far = local_db("far");
        far.host = "10.0.0.5".into();
        assert!(local_additions(&[], vec![far]).is_err());
        let mut option = local_db("opt");
        option.host = "--defaults-file=/tmp/x".into();
        assert!(local_additions(&[], vec![option]).is_err());
        assert!(local_additions(&[], vec![local_db("a"), local_db("a")]).is_err());
        let mut socket = local_db("sock");
        socket.host = "/var/run/postgresql".into();
        assert_eq!(local_additions(&[], vec![socket]).unwrap().1, 1);
    }

    #[test]
    fn decode_rejects_garbage() {
        assert!(decode(b"{ not json").is_err());
        assert!(decode(b"[]").is_err()); // not an object
    }

    #[test]
    fn decode_rejects_future_version() {
        let raw = serde_json::json!({ "version": 999, "servers": [], "folders": [] });
        let err = decode(raw.to_string().as_bytes()).unwrap_err();
        assert!(err.to_string().contains("unsupported backup version"));
    }

    #[test]
    fn decode_accepts_minimal_document() {
        // Only version + servers; folders/settings default.
        let raw = serde_json::json!({ "version": 1, "servers": [] });
        let b = decode(raw.to_string().as_bytes()).unwrap();
        assert!(b.servers.is_empty());
        assert!(b.folders.is_empty());
        // A backup from before the databases of this computer carries none.
        assert!(b.local_databases.is_empty());
        assert!(b.settings.is_none());
    }

    #[test]
    fn a_recipe_of_a_backup_is_one_safe_shell_file_name() {
        assert_eq!(
            safe_script_name("scripts/install-docker.sh").as_deref(),
            Some("install-docker.sh")
        );
        assert_eq!(
            safe_script_name("scripts/install-docker.yml").as_deref(),
            Some("install-docker.yml")
        );
        for bad in [
            "scripts/../x.sh",
            "scripts/a/b.sh",
            "scripts/x.txt",
            "recordings/x.sh",
            "x.sh",
        ] {
            assert_eq!(safe_script_name(bad), None, "{bad}");
        }
    }

    #[test]
    fn normalize_folders_sorts_and_dedups() {
        let f = normalize_folders(vec!["B".into(), "A".into(), "B".into()]);
        assert_eq!(f, vec!["A", "B"]);
    }

    #[test]
    fn kind_maps_to_expected_sections() {
        assert_eq!(sections_for_kind(KIND_SERVERS), vec![SECTION_SERVERS]);
        assert_eq!(sections_for_kind(KIND_SETTINGS), vec![SECTION_SETTINGS]);
        assert_eq!(sections_for_kind(KIND_RECORDINGS), vec![SECTION_RECORDINGS]);
        assert_eq!(
            sections_for_kind(KIND_ALL),
            vec![
                SECTION_SERVERS,
                SECTION_SETTINGS,
                SECTION_RECORDINGS,
                SECTION_SCRIPTS,
                SECTION_PROJECTS
            ]
        );
        // Unknown kind → full backup.
        assert_eq!(
            sections_for_kind("???"),
            vec![
                SECTION_SERVERS,
                SECTION_SETTINGS,
                SECTION_RECORDINGS,
                SECTION_SCRIPTS,
                SECTION_PROJECTS
            ]
        );
    }

    #[test]
    fn manifest_round_trips_and_reports_sections() {
        let m = build_manifest(KIND_SERVERS, 1_700_000_000);
        let json = encode_manifest(&m).unwrap();
        assert!(json.contains("\"exportedAt\""));
        let back = decode_manifest(json.as_bytes()).unwrap();
        assert_eq!(back.app, "vterm");
        assert_eq!(back.kind, KIND_SERVERS);
        assert!(back.has(SECTION_SERVERS));
        assert!(!back.has(SECTION_SETTINGS));
        assert!(!back.has(SECTION_RECORDINGS));
    }

    #[test]
    fn decode_manifest_rejects_future_version() {
        let raw = serde_json::json!({ "app": "vterm", "version": 999, "kind": "all" });
        let err = decode_manifest(raw.to_string().as_bytes()).unwrap_err();
        assert!(err.to_string().contains("unsupported backup version"));
    }

    #[test]
    fn safe_recording_name_guards_against_zip_slip() {
        assert_eq!(
            safe_recording_name("recordings/web.cast").as_deref(),
            Some("web.cast")
        );
        assert_eq!(safe_recording_name("a/b/c.cast").as_deref(), Some("c.cast"));
        // Traversal, absolute paths, and non-cast entries are rejected.
        assert_eq!(safe_recording_name("../../etc/passwd"), None);
        assert_eq!(safe_recording_name("recordings/notes.txt"), None);
        assert_eq!(safe_recording_name("recordings/"), None);
        assert_eq!(
            safe_recording_name("..\\evil.cast").as_deref(),
            Some("evil.cast")
        );
    }

    #[test]
    fn a_projects_entry_reduces_to_a_safe_relative_path() {
        assert_eq!(
            safe_project_path("projects/web/site.yml").as_deref(),
            Some("web/site.yml")
        );
        assert_eq!(
            safe_project_path("projects/web/roles/common/tasks/main.yml").as_deref(),
            Some("web/roles/common/tasks/main.yml")
        );
        // A project is a folder: one segment alone is a directory entry or the
        // prefix itself; traversal and other sections are refused.
        for bad in [
            "projects/site.yml",
            "projects/",
            "projects",
            "projects/../x/site.yml",
            "projects/web/../../etc/passwd",
            "projects/web/",
            "scripts/web/site.yml",
        ] {
            assert_eq!(safe_project_path(bad), None, "{bad}");
        }
    }
}
