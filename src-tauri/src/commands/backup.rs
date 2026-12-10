// Backup commands of the bridge layer: export and import of the catalog and
// recordings (`backup.rs` holds the archive format).

use crate::error::{AppError, AppResult};
use crate::locks::Locked;
use crate::model::{DbProfile, ServerProfile};
use crate::{backup, now_secs, recording, scenarios, store, AppState};
use serde::{Deserialize, Serialize};
use tauri::State;

/// What an export wrote, beyond the servers: the databases of this computer and
/// the recipes (`None` — their section is not in this kind of backup), and the
/// files of the recipes folder left out — the library cannot read them either
/// (larger than 64 KB, not text, past the 300 it reads), and the user is told.
/// The projects of the library (ADR 0095) count their files and what was left
/// out of them the same way.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportResult {
    local_databases: Option<usize>,
    scripts: Option<usize>,
    scripts_skipped: usize,
    projects: Option<usize>,
    projects_skipped: usize,
}

/// Write a backup `.zip` archive to `path`. `kind` chooses which sections go in
/// ("servers" / "settings" / "recordings" / "all"); the archive always carries a
/// `manifest.json` identifying its contents. Secrets are never included (they
/// live in the keychain). `settings` is the frontend's opaque settings snapshot.
#[tauri::command]
pub fn export_backup(
    path: String,
    kind: String,
    settings: Option<serde_json::Value>,
    state: State<AppState>,
) -> AppResult<ExportResult> {
    use std::io::Write;
    let exported_at = now_secs();
    let manifest = backup::build_manifest(&kind, exported_at);

    let file = std::fs::File::create(&path)
        .map_err(|e| AppError::Message(format!("create {path}: {e}")))?;
    let mut zip = zip::ZipWriter::new(file);
    let opts: zip::write::SimpleFileOptions = zip::write::SimpleFileOptions::default()
        .compression_method(zip::CompressionMethod::Deflated);
    let zip_err =
        |e: zip::result::ZipError| AppError::Message(format!("write backup archive: {e}"));

    // Identification document first.
    zip.start_file(backup::MANIFEST_NAME, opts)
        .map_err(zip_err)?;
    zip.write_all(backup::encode_manifest(&manifest)?.as_bytes())
        .map_err(|e| AppError::Message(format!("write manifest: {e}")))?;

    let mut result = ExportResult {
        local_databases: None,
        scripts: None,
        scripts_skipped: 0,
        projects: None,
        projects_skipped: 0,
    };

    // servers/folders/the databases of this computer + settings travel in an
    // inner backup.json (only the selected sections are populated — a
    // settings-only backup carries no servers).
    if manifest.has(backup::SECTION_SERVERS) || manifest.has(backup::SECTION_SETTINGS) {
        let servers = if manifest.has(backup::SECTION_SERVERS) {
            state.servers.locked().clone()
        } else {
            Vec::new()
        };
        let folders = if manifest.has(backup::SECTION_SERVERS) {
            backup::normalize_folders(state.folders.locked().clone())
        } else {
            Vec::new()
        };
        let local_databases = if manifest.has(backup::SECTION_SERVERS) {
            let dbs = store::load_local_databases();
            result.local_databases = Some(dbs.len());
            dbs
        } else {
            Vec::new()
        };
        let settings = if manifest.has(backup::SECTION_SETTINGS) {
            settings
        } else {
            None
        };
        let doc = backup::build(servers, folders, local_databases, settings, exported_at);
        zip.start_file(backup::BACKUP_NAME, opts).map_err(zip_err)?;
        zip.write_all(backup::encode(&doc)?.as_bytes())
            .map_err(|e| AppError::Message(format!("write backup.json: {e}")))?;
    }

    // Recordings are copied verbatim under recordings/.
    if manifest.has(backup::SECTION_RECORDINGS) {
        if let Some(dir) = recording::recordings_dir() {
            if let Ok(entries) = std::fs::read_dir(&dir) {
                for entry in entries.flatten() {
                    let p = entry.path();
                    if p.extension().is_none_or(|e| e != "cast") {
                        continue;
                    }
                    let Some(name) = p.file_name().and_then(|n| n.to_str()) else {
                        continue;
                    };
                    let data = std::fs::read(&p)
                        .map_err(|e| AppError::Message(format!("read recording: {e}")))?;
                    zip.start_file(format!("{}{}", backup::RECORDINGS_PREFIX, name), opts)
                        .map_err(zip_err)?;
                    zip.write_all(&data)
                        .map_err(|e| AppError::Message(format!("write recording: {e}")))?;
                }
            }
        }
    }

    // The recipes of the app's own folder (ADR 0071) under scripts/; a source
    // folder the user added is theirs, and not copied.
    // The library's own limits hold here too — an import writes no more than it
    // reads — so a file it leaves out is counted and named, never dropped quietly.
    if manifest.has(backup::SECTION_SCRIPTS) {
        let mut written = 0usize;
        if let Some(dir) = scenarios::recipes_dir() {
            let scan = scenarios::scan(&dir, &[]);
            result.scripts_skipped = scan.skipped;
            for f in scan.files {
                zip.start_file(format!("{}{}", backup::SCRIPTS_PREFIX, f.name), opts)
                    .map_err(zip_err)?;
                zip.write_all(f.text.as_bytes())
                    .map_err(|e| AppError::Message(format!("write recipe: {e}")))?;
                written += 1;
            }
        }
        result.scripts = Some(written);
    }

    // The projects of the library's folder (ADR 0095) under projects/, the same
    // exclusions an import keeps out — the library never holds them either. A
    // folder the walker cannot read is named in a warn, and the section then
    // carries what was read; a file left out by the limits is counted, not
    // dropped quietly.
    if manifest.has(backup::SECTION_PROJECTS) {
        let mut written = 0usize;
        if let Some(dir) = scenarios::projects_dir() {
            match scenarios::walk_project(&dir) {
                Ok((files, skipped_files, _skipped_dirs)) => {
                    // How many files the library's own limits let the backup
                    // take, counted before anything is read.
                    let mut end = files.len();
                    let mut bytes = 0u64;
                    for (i, f) in files.iter().enumerate() {
                        if i == scenarios::MAX_PROJECT_FILES
                            || bytes + f.size > scenarios::MAX_PROJECT_BYTES
                        {
                            end = i;
                            break;
                        }
                        bytes += f.size;
                    }
                    for f in &files[..end] {
                        let data = std::fs::read(&f.path)
                            .map_err(|e| AppError::Message(format!("read a project file: {e}")))?;
                        zip.start_file(format!("{}{}", backup::PROJECTS_PREFIX, f.rel), opts)
                            .map_err(zip_err)?;
                        zip.write_all(&data)
                            .map_err(|e| AppError::Message(format!("write a project file: {e}")))?;
                        written += 1;
                    }
                    result.projects_skipped = skipped_files + (files.len() - end);
                }
                Err(e) => {
                    tracing::warn!(
                        source = "storage",
                        "the projects folder of the library was not read for the backup: {e}"
                    );
                }
            }
        }
        result.projects = Some(written);
    }

    zip.finish().map_err(zip_err)?;
    if result.scripts_skipped > 0 {
        tracing::warn!(
            source = "storage",
            skipped = result.scripts_skipped,
            "files of the recipes folder were left out of the backup: larger than 64 KB, not text, or past the 300 the library reads"
        );
    }
    if result.projects_skipped > 0 {
        tracing::warn!(
            source = "storage",
            skipped = result.projects_skipped,
            "files of the library's projects were left out of the backup: past the limits an import holds the library to"
        );
    }
    tracing::info!(
        source = "storage",
        kind = %manifest.kind,
        local_databases = result.local_databases.unwrap_or(0),
        scripts = result.scripts.unwrap_or(0),
        projects = result.projects.unwrap_or(0),
        "a backup was exported"
    );
    Ok(result)
}

/// Result of importing a backup. `servers`/`folders` count the catalog written
/// (`None` when none was), `recordings` the recordings extracted (`None` when
/// they were not asked for or the backup has none). `settings` is the backup's
/// UI snapshot — the frontend applies it only if it was chosen.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportResult {
    /// The backup's declared kind ("servers" / "settings" / "recordings" / "all").
    kind: String,
    servers: Option<usize>,
    folders: Option<usize>,
    recordings: Option<usize>,
    /// Recipes written into the app's folder (`None` when not asked for or absent).
    scripts: Option<usize>,
    /// Project files written into the library's projects folder (`None` when
    /// not asked for or absent).
    projects: Option<usize>,
    /// Databases of this computer added (`None` when none were asked for).
    local_databases: Option<usize>,
    settings: Option<serde_json::Value>,
}

/// The server catalog an import writes (v1.20): the backup's profiles with
/// logins and key paths changed as the user asked, on their own or added to
/// the current ones — assembled by the frontend (`backupimport.ts`) from what
/// `read_backup` showed.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportCatalog {
    servers: Vec<ServerProfile>,
    folders: Vec<String>,
}

/// Restore a backup from `path` (a `.zip` archive or a legacy JSON document):
/// write `catalog` when given — the archive's own server list is not written
/// as is — add `local_databases` (the backup's databases of this computer the
/// preview chose, `backupimport.ts`) to the ones here, and extract the
/// recordings when `recordings` is set. Settings are returned, not applied.
/// Nothing is written before the catalog and the databases are checked.
#[tauri::command]
pub fn import_backup(
    path: String,
    catalog: Option<ImportCatalog>,
    recordings: bool,
    scripts: Option<bool>,
    projects: Option<bool>,
    local_databases: Option<Vec<DbProfile>>,
    state: State<AppState>,
) -> AppResult<ImportResult> {
    let bytes = std::fs::read(&path).map_err(|e| AppError::Message(format!("read {path}: {e}")))?;
    if let Some(c) = &catalog {
        backup::check_catalog(&c.servers)?;
    }
    let local = match local_databases {
        Some(dbs) => Some(backup::local_additions(
            &store::load_local_databases(),
            dbs,
        )?),
        None => None,
    };
    let (kind, settings, mut archive, take) = if bytes.starts_with(b"PK") {
        let (zip, manifest, doc) = backup::open_archive(bytes)?;
        let settings = if manifest.has(backup::SECTION_SETTINGS) {
            doc.and_then(|d| d.settings)
        } else {
            None
        };
        let take = (
            recordings && manifest.has(backup::SECTION_RECORDINGS),
            scripts == Some(true) && manifest.has(backup::SECTION_SCRIPTS),
            projects == Some(true) && manifest.has(backup::SECTION_PROJECTS),
        );
        let zip = (take.0 || take.1 || take.2).then_some(zip);
        (manifest.kind, settings, zip, take)
    } else {
        (
            backup::KIND_ALL.to_string(),
            backup::decode(&bytes)?.settings,
            None,
            (false, false, false),
        )
    };

    let mut result = ImportResult {
        kind,
        servers: None,
        folders: None,
        recordings: None,
        scripts: None,
        projects: None,
        local_databases: None,
        settings,
    };

    if let Some(mut c) = catalog {
        // "Password saved" for a database is this computer's word, not the archive's.
        crate::db::keep_password_flags(&state.servers.locked(), &mut c.servers);
        let folders = backup::normalize_folders(c.folders);
        store::save_servers(&c.servers)?;
        store::save_folders(&folders)?;
        result.servers = Some(c.servers.len());
        result.folders = Some(folders.len());
        *state.servers.locked() = c.servers;
        *state.folders.locked() = folders;
    }

    if let Some((next, added)) = local {
        if added > 0 {
            store::save_local_databases(&next)?;
        }
        result.local_databases = Some(added);
    }

    // Recordings: each recordings/*.cast goes into the recordings directory
    // under a collision-safe name (never overwrites an existing recording).
    if let Some(zip) = archive.as_mut() {
        if take.0 {
            result.recordings = Some(import_recordings(zip)?);
        }
        if take.1 {
            result.scripts = Some(import_scripts(zip)?);
        }
        if take.2 {
            result.projects = Some(import_projects(zip)?);
        }
    }
    Ok(result)
}

/// Write an archive's projects into the library's projects folder (ADR 0095):
/// each under its own top folder, a taken name getting `-2` — one already in
/// the library stays as it is. The number of files written.
fn import_projects(zip: &mut backup::Archive) -> AppResult<usize> {
    use std::io::Read;
    let Some(dir) = scenarios::projects_dir() else {
        return Ok(0);
    };
    std::fs::create_dir_all(&dir)
        .map_err(|e| AppError::Message(format!("create the projects folder: {e}")))?;
    let mut count = 0usize;
    // The archive's top folder → the one it lands in here.
    let mut placed: std::collections::HashMap<String, String> = std::collections::HashMap::new();
    for (index, rel) in backup::project_entries(zip)? {
        let (top, rest) = rel.split_once('/').unwrap_or((rel.as_str(), ""));
        let dest_top = match placed.get(top) {
            Some(p) => p.clone(),
            None => {
                let taken = |n: &str| dir.join(n).exists() || placed.values().any(|v| v == n);
                let mut name = top.to_string();
                for n in 2..100 {
                    if !taken(&name) {
                        break;
                    }
                    name = format!("{top}-{n}");
                }
                // Ninety-eight suffixes taken: the time names the folder.
                if taken(&name) {
                    name = format!("{top}-{}", crate::now_secs());
                }
                placed.insert(top.to_string(), name.clone());
                name
            }
        };
        let dest = rest
            .split('/')
            .fold(dir.join(&dest_top), |p, part| p.join(part));
        if let Some(parent) = dest.parent() {
            std::fs::create_dir_all(parent)
                .map_err(|e| AppError::Message(format!("create a project folder: {e}")))?;
        }
        let mut f = zip
            .by_index(index)
            .map_err(|e| AppError::Message(format!("read archive entry: {e}")))?;
        let mut buf = Vec::new();
        f.read_to_end(&mut buf)
            .map_err(|e| AppError::Message(format!("read a project file: {e}")))?;
        std::fs::write(&dest, &buf)
            .map_err(|e| AppError::Message(format!("write a project file: {e}")))?;
        count += 1;
    }
    Ok(count)
}

/// Write an archive's recipes into the app's recipes folder — a recipe whose
/// name is taken there stays as it is (the one on this computer wins); the
/// number written.
fn import_scripts(zip: &mut backup::Archive) -> AppResult<usize> {
    use std::io::Read;
    let Some(dir) = scenarios::recipes_dir() else {
        return Ok(0);
    };
    let mut count = 0usize;
    for (index, name) in backup::script_entries(zip)? {
        let mut f = zip
            .by_index(index)
            .map_err(|e| AppError::Message(format!("read archive entry: {e}")))?;
        let mut text = String::new();
        if f.read_to_string(&mut text).is_err() {
            tracing::debug!(source = "storage", name = %name, "a recipe of the backup is not text and was skipped");
            continue;
        }
        match scenarios::save_in(&dir, &name, &text, false) {
            Ok(_) => count += 1,
            Err(AppError::DestinationExists) => {}
            Err(e) => return Err(e),
        }
    }
    Ok(count)
}

/// Extract an archive's recordings; the number extracted.
fn import_recordings(zip: &mut backup::Archive) -> AppResult<usize> {
    use std::io::Read;
    let Some(dir) = recording::recordings_dir() else {
        return Ok(0);
    };
    std::fs::create_dir_all(&dir)
        .map_err(|e| AppError::Message(format!("create recordings dir: {e}")))?;
    let mut count = 0usize;
    for (index, safe) in backup::recording_entries(zip)? {
        let mut f = zip
            .by_index(index)
            .map_err(|e| AppError::Message(format!("read archive entry: {e}")))?;
        let mut buf = Vec::new();
        f.read_to_end(&mut buf)
            .map_err(|e| AppError::Message(format!("read recording: {e}")))?;
        let dest = super::recording::unique_recording_path(&dir, &safe);
        std::fs::write(&dest, &buf)
            .map_err(|e| AppError::Message(format!("write recording: {e}")))?;
        count += 1;
    }
    Ok(count)
}
