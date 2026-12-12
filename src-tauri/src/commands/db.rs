//! Databases (ADR 0080): the commands over the shared state — a tab's SSH
//! connection or local shell, the server's profile, the keychain.
//!
//! The window names a tab and a database id. Which address that is, which
//! password, and whether the connection may write are decided here: a prod
//! server's databases open read-only, and `writable` lifts that for one
//! statement the user agreed to. A statement's text and rows never reach the
//! diagnostics; its recording line is built by the backend (`db::sql`).

use crate::db::net::{Addr, Target, Via};
use crate::db::{self, Applied, Canceller, Conn, Dbs, Driver, NotOpened, Outcome, SqlError};
use crate::diag::Logged;
use crate::error::{AppError, AppResult};
use crate::locks::Locked;
use crate::model::{DbKind, DbProfile, ServerProfile};
use crate::{exec, secrets, session_arc, store, AppState};
use serde::Serialize;
use std::sync::Arc;
use std::time::Instant;
use tauri::{Manager, State};
use zeroize::Zeroizing;

/// A database connection opened.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DbOpened {
    pub conn_id: String,
    pub version: String,
    pub read_only: bool,
    pub prod: bool,
    pub kind: DbKind,
    /// "Remember the password" was asked and the keychain did not take it: the
    /// connection stands, the next one asks again.
    pub remember_failed: bool,
}

/// What connecting came to: a connection, or the database's refusal in its
/// own words — an answer, for the screen. A refused command is written to the
/// diagnostics; this is not one.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DbConnect {
    pub opened: Option<DbOpened>,
    pub refused: Option<SqlError>,
}

fn kind_name(k: DbKind) -> &'static str {
    match k {
        DbKind::Postgres => "postgres",
        DbKind::Mysql => "mysql",
        DbKind::Redis => "redis",
    }
}

/// The databases of this computer (ADR 0080).
#[tauri::command]
pub fn db_local_list() -> Vec<DbProfile> {
    store::load_local_databases()
}

/// Keep the databases of this computer as the window lists them. A database
/// that left takes its saved password with it.
#[tauri::command]
pub fn db_save_local(databases: Vec<DbProfile>) -> AppResult<Vec<DbProfile>> {
    let old = store::load_local_databases();
    for d in &databases {
        Addr::of(d.kind, &d.host, d.port).on_this_computer()?;
    }
    let (kept, gone) = db::merge_profiles(&old, databases)?;
    store::save_local_databases(&kept)?;
    for id in gone {
        secrets::delete_db_password(&secrets::db_scope(None, &id)).log_warn(
            "db",
            "the saved password of a database that left or moved stayed in the keychain",
        );
    }
    Ok(kept)
}

/// Keep a server's databases as the window lists them (ADR 0080). As with the
/// path-sync mode, memory changes only after the file does.
#[tauri::command]
pub fn set_server_databases(
    id: String,
    databases: Vec<DbProfile>,
    state: State<AppState>,
) -> AppResult<ServerProfile> {
    let (updated, gone) = {
        let mut servers = state.servers.locked();
        let mut next = servers.clone();
        let server = next
            .iter_mut()
            .find(|s| s.id == id)
            .ok_or(AppError::UnknownServer)?;
        let (kept, gone) = db::merge_profiles(&server.databases, databases)?;
        server.databases = kept;
        let updated = server.clone();
        store::save_servers(&next)?;
        *servers = next;
        (updated, gone)
    };
    for db_id in gone {
        secrets::delete_db_password(&secrets::db_scope(Some(&id), &db_id)).log_warn(
            "db",
            "the saved password of a database that left or moved stayed in the keychain",
        );
    }
    Ok(updated)
}

/// Forget a database's saved password (the form's "Forget").
#[tauri::command]
pub fn db_forget_password(
    place: Option<String>,
    db_id: String,
    state: State<AppState>,
) -> AppResult<()> {
    secrets::delete_db_password(&secrets::db_scope(place.as_deref(), &db_id))?;
    mark_saved(&state, place.as_deref(), &db_id, false)
}

/// Write "password saved" for a database, where its profile lives.
fn mark_saved(
    state: &State<AppState>,
    place: Option<&str>,
    db_id: &str,
    saved: bool,
) -> AppResult<()> {
    let set = |d: &mut DbProfile| d.has_saved_password = saved;
    edit_profile(state, place, db_id, set)
}

fn edit_profile(
    state: &State<AppState>,
    place: Option<&str>,
    db_id: &str,
    set: impl FnOnce(&mut DbProfile),
) -> AppResult<()> {
    match place {
        Some(server_id) => {
            let mut servers = state.servers.locked();
            let mut next = servers.clone();
            if let Some(d) = next
                .iter_mut()
                .find(|s| s.id == server_id)
                .and_then(|s| s.databases.iter_mut().find(|d| d.id == db_id))
            {
                set(d);
            }
            store::save_servers(&next)?;
            *servers = next;
            Ok(())
        }
        None => {
            let mut dbs = store::load_local_databases();
            if let Some(d) = dbs.iter_mut().find(|d| d.id == db_id) {
                set(d);
            }
            store::save_local_databases(&dbs)
        }
    }
}

/// Connect to a database of the tab's server (an SSH tab) or of this computer
/// (a local tab). `password` — typed now; none — the saved one, if any.
#[tauri::command]
pub async fn db_connect(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    session_id: String,
    db_id: String,
    password: Option<String>,
    remember: bool,
) -> AppResult<DbConnect> {
    let password = password.filter(|p| !p.is_empty()).map(Zeroizing::new);
    let (profile, place, prod, via) = if let Ok(session) = session_arc(&state, &session_id).await {
        let server = state
            .session_server(&session_id)
            .ok_or(AppError::UnknownServer)?;
        let profile = server
            .databases
            .iter()
            .find(|d| d.id == db_id)
            .cloned()
            .ok_or(AppError::UnknownDatabase)?;
        (
            profile,
            Some(server.id.clone()),
            server.is_prod(),
            Via::Ssh(session as Arc<dyn crate::db::net::Tunnel>),
        )
    } else if state.local_pty(&session_id).is_some() {
        let profile = store::load_local_databases()
            .into_iter()
            .find(|d| d.id == db_id)
            .ok_or(AppError::UnknownDatabase)?;
        (profile, None, false, Via::Here)
    } else {
        return Err(AppError::NoSession);
    };
    let scope = secrets::db_scope(place.as_deref(), &db_id);
    let typed = password.is_some();
    let secret = password.or_else(|| {
        profile
            .has_saved_password
            .then(|| secrets::get_db_password(&scope))
            .flatten()
    });
    db::check_profile(&profile)?;
    let addr = Addr::of(profile.kind, &profile.host, profile.port);
    let addr = match via {
        Via::Here => addr.on_this_computer()?,
        Via::Ssh(_) => addr,
    };
    let target = Target { via, addr };
    let read_only = db::opens_read_only(prod, profile.read_only);
    let started = Instant::now();
    let opened = open(&target, &profile, secret.clone(), read_only).await;
    let (driver, canceller, version) = match opened {
        Ok(parts) => parts,
        Err(not) => {
            let auth = matches!(not, NotOpened::App(AppError::DbAuthRejected));
            if auth && !typed && secret.is_some() {
                // The saved password was turned down: forget it, ask next time.
                secrets::delete_db_password(&scope).log_warn(
                    "db",
                    "a database's rejected password stayed in the keychain",
                );
                mark_saved(&state, place.as_deref(), &db_id, false).log_warn(
                    "db",
                    "\"password saved\" stayed on a database whose password was rejected",
                );
            }
            return not_opened(&session_id, &profile, &target, not);
        }
    };
    let mut remember_failed = false;
    if remember && typed {
        // Only for the place and the user it was typed for: the profile may
        // have been edited while this connected.
        let still = profile_now(&state, place.as_deref(), &db_id)
            .is_some_and(|now| db::same_endpoint(&now, &profile));
        if let (true, Some(pw)) = (still, secret.as_ref()) {
            let saved = secrets::set_db_password(&scope, pw)
                .and_then(|_| mark_saved(&state, place.as_deref(), &db_id, true));
            let kept = saved.log_warn("db", "a database's password was not saved");
            remember_failed = kept.is_none();
        }
    }
    let conn = Conn::open(session_id.clone(), read_only, prod, driver, canceller).await;
    let conn_id = format!("db-{}", crate::uuid_like().trim_start_matches("srv-"));
    let dbs = app.state::<Dbs>();
    dbs.insert(conn_id.clone(), Arc::new(conn));
    // Its tab closed while it connected: nothing else would close it.
    if session_arc(&state, &session_id).await.is_err() && state.local_pty(&session_id).is_none() {
        dbs.remove(&conn_id);
        return Err(AppError::NoSession);
    }
    tracing::info!(
        source = "db",
        sid = %session_id,
        conn = %conn_id,
        kind = kind_name(profile.kind),
        addr = %target.addr.label(),
        database = %profile.database,
        read_only,
        ms = started.elapsed().as_millis() as u64,
        "database connected"
    );
    Ok(DbConnect {
        opened: Some(DbOpened {
            conn_id,
            version,
            read_only,
            prod,
            kind: profile.kind,
            remember_failed,
        }),
        refused: None,
    })
}

/// A connection that was not made: the event, and the window's answer.
fn not_opened(
    session_id: &str,
    profile: &DbProfile,
    target: &Target,
    not: NotOpened,
) -> AppResult<DbConnect> {
    match &not {
        // The question, not a failure: the first connection has none yet.
        NotOpened::App(AppError::DbAuthRejected) => tracing::info!(
            source = "db",
            sid = %session_id,
            kind = kind_name(profile.kind),
            addr = %target.addr.label(),
            "the database asked for a password"
        ),
        NotOpened::App(refused) => tracing::warn!(
            source = "db",
            code = "db-connect-failed",
            sid = %session_id,
            kind = kind_name(profile.kind),
            addr = %target.addr.label(),
            database = %profile.database,
            refused = %marker(refused),
            "database connection failed"
        ),
        NotOpened::Refused(refused) => tracing::warn!(
            source = "db",
            code = "db-connect-failed",
            sid = %session_id,
            kind = kind_name(profile.kind),
            addr = %target.addr.label(),
            database = %profile.database,
            server_code = %refused.code,
            "the database refused the connection"
        ),
    }
    match not {
        NotOpened::App(refused) => Err(refused),
        NotOpened::Refused(refused) => Ok(DbConnect {
            opened: None,
            refused: Some(refused),
        }),
    }
}

fn profile_now(state: &State<AppState>, place: Option<&str>, db_id: &str) -> Option<DbProfile> {
    let of = |list: &[DbProfile]| list.iter().find(|d| d.id == db_id).cloned();
    match place {
        Some(id) => state
            .servers
            .locked()
            .iter()
            .find(|s| s.id == id)
            .and_then(|s| of(&s.databases)),
        None => of(&store::load_local_databases()),
    }
}

async fn open(
    target: &Target,
    profile: &DbProfile,
    secret: Option<Zeroizing<String>>,
    read_only: bool,
) -> Result<(Driver, Canceller, String), NotOpened> {
    match profile.kind {
        DbKind::Postgres => {
            let stream = target.open().await?;
            let o = db::pg::connect(
                stream,
                profile,
                secret.as_ref().map(|s| s.as_str()),
                read_only,
            )
            .await?;
            Ok((
                Driver::Pg(o.pg),
                Canceller::Pg(o.cancel, target.clone()),
                o.version,
            ))
        }
        DbKind::Mysql => {
            let o = db::my::connect(target, profile, secret, read_only).await?;
            Ok((Driver::My(o.my), Canceller::My(o.killer), o.version))
        }
        // Redis has no server-side read-only to ask for (ADR 0098): the list
        // of commands holds it, and there is nothing to stop.
        DbKind::Redis => {
            let o =
                db::redis::connect(target, profile, secret.as_ref().map(|s| s.as_str())).await?;
            Ok((Driver::Redis(o.redis), Canceller::Redis, o.version))
        }
    }
}

/// Put a block into the tab's recording (an SSH session or a local shell).
async fn record(state: &State<'_, AppState>, session_id: &str, block: &str) {
    if let Ok(session) = session_arc(state, session_id).await {
        session.record_output(block.as_bytes());
    } else if let Some(pty) = state.local_pty(session_id) {
        pty.record_output(block.as_bytes());
    }
}

/// The recording's block for a statement: what it was, what came of it — its
/// row count or the error's code, never its values. The tag names the kind
/// (`sql`, `redis`).
fn audit_block(kind: DbKind, said: &str, result: &Result<String, String>) -> String {
    let (stdout, code) = match result {
        Ok(summary) => (summary.clone(), 0),
        Err(failed) => (failed.clone(), 1),
    };
    exec::mirror(
        kind_name(kind),
        &db::audit_line(said),
        &exec::ExecOutput {
            stdout,
            stderr: String::new(),
            exit_code: code,
        },
    )
}

/// A refusal's marker: all of it that the diagnostics and the recording keep.
/// One without a marker keeps nothing.
fn marker(refused: &AppError) -> String {
    let full = refused.to_string();
    let head = full.split(':').next().unwrap_or_default();
    if head.starts_with("db-") && head.chars().all(|c| c.is_ascii_lowercase() || c == '-') {
        head.to_string()
    } else {
        "refused".to_string()
    }
}

/// The code a statement failed with; empty — it did not.
fn failed_code(o: &Outcome) -> &str {
    o.error
        .as_ref()
        .map(|f| f.code.as_str())
        .unwrap_or_default()
}

/// Why edits were not applied, as the diagnostics and the recording keep it.
fn apply_outcome(out: &AppResult<Applied>) -> String {
    match out {
        Ok(Applied { failure: None, .. }) => "applied".to_string(),
        Ok(Applied {
            failure: Some(f), ..
        }) => match &f.error {
            Some(failed) => format!("nothing applied: error {}", failed.code),
            None => "nothing applied: not one row".to_string(),
        },
        Err(refused) => marker(refused),
    }
}

/// The connection of an id; a closed one leaves the registry.
fn conn_of(app: &tauri::AppHandle, conn_id: &str) -> AppResult<Arc<Conn>> {
    app.state::<Dbs>().get(conn_id)
}

fn forget_if_closed<T>(app: &tauri::AppHandle, conn_id: &str, r: &AppResult<T>) {
    if matches!(r, Err(AppError::DbClosed)) {
        app.state::<Dbs>().remove(conn_id);
        tracing::info!(source = "db", conn = %conn_id, "a database connection was found closed");
    }
}

/// Run one statement. `rows` — the most to bring back; `writable` — read-only
/// lifted for this statement (the user agreed). A changing statement goes into
/// the recording by its verb and the table after it.
#[tauri::command]
pub async fn db_query(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    conn_id: String,
    sql: String,
    rows: u32,
    writable: bool,
) -> AppResult<Outcome> {
    let conn = conn_of(&app, &conn_id)?;
    let (said, out) = conn.run(&sql, db::row_cap(rows), writable).await;
    forget_if_closed(&app, &conn_id, &out);
    if writable && conn.read_only && said.is_some() {
        tracing::info!(
            source = "db",
            conn = %conn_id,
            prod = conn.prod,
            "read-only lifted for one statement"
        );
    }
    match &out {
        Ok(o) => tracing::debug!(
            source = "db",
            conn = %conn_id,
            ms = o.elapsed_ms,
            rows = o.rows.len(),
            affected = o.affected.unwrap_or(0),
            truncated = o.truncated,
            failed = %failed_code(o),
            "statement finished"
        ),
        Err(AppError::DbReadOnly) => tracing::info!(
            source = "db",
            conn = %conn_id,
            "a changing statement waits for consent to lift read-only"
        ),
        Err(refused) => tracing::warn!(
            source = "db",
            conn = %conn_id,
            refused = %marker(refused),
            "statement did not run"
        ),
    }
    if let Some(said) = said {
        let summary = match &out {
            Ok(o) => match &o.error {
                Some(f) => Err(format!("error {}", f.code)),
                None => Ok(match o.affected {
                    Some(n) => format!("{n} rows changed"),
                    None if o.truncated => format!("more than {} rows", o.rows.len()),
                    None => format!("{} rows", o.rows.len()),
                }),
            },
            Err(refused) => Err(marker(refused)),
        };
        record(
            &state,
            &conn.session,
            &audit_block(conn.kind(), &said, &summary),
        )
        .await;
    }
    out
}

/// Apply edits of a table in one transaction: each statement must change one
/// row, or none is applied. Why none was is in the answer, not a refusal.
#[tauri::command]
pub async fn db_apply(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    conn_id: String,
    statements: Vec<String>,
    writable: bool,
) -> AppResult<Applied> {
    let conn = conn_of(&app, &conn_id)?;
    let started = Instant::now();
    let (said, out) = conn.apply(&statements, writable).await;
    forget_if_closed(&app, &conn_id, &out);
    let summary = match &out {
        Ok(Applied {
            failure: None,
            changed,
        }) => Ok(format!("{} rows changed", changed.len())),
        _ => Err(apply_outcome(&out)),
    };
    match &summary {
        Ok(_) => tracing::info!(
            source = "db",
            conn = %conn_id,
            count = statements.len(),
            lifted = conn.read_only,
            ms = started.elapsed().as_millis() as u64,
            "edits applied"
        ),
        Err(_) => tracing::warn!(
            source = "db",
            conn = %conn_id,
            count = statements.len(),
            outcome = %apply_outcome(&out),
            "edits were not applied"
        ),
    }
    if let Some(said) = said {
        record(
            &state,
            &conn.session,
            &audit_block(conn.kind(), &said, &summary),
        )
        .await;
    }
    out
}

/// Stop the statement running on a connection.
#[tauri::command]
pub async fn db_cancel(app: tauri::AppHandle, conn_id: String) -> AppResult<()> {
    let conn = conn_of(&app, &conn_id)?;
    let busy = conn.is_busy();
    conn.cancel().await?;
    if busy {
        tracing::info!(source = "db", conn = %conn_id, "statement stopped by the user");
    }
    Ok(())
}

/// Close a connection (its console closed).
#[tauri::command]
pub fn db_close(app: tauri::AppHandle, conn_id: String) {
    if let Some(conn) = app.state::<Dbs>().remove(&conn_id) {
        db::let_go(conn);
        tracing::info!(source = "db", conn = %conn_id, "database connection closed");
    }
}

// ── Redis typed reads (ADR 0099) ──────────────────────────────────────────────
// The window never writes SQL of its own for Redis: keys and their values are
// read by these commands, keys as their own words, errors of the server inside
// the answer. A second round on a busy connection is refused (`DbBusy`).

/// A logical database of the keyspace (`INFO keyspace`).
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RedisDb {
    pub db: u8,
    pub keys: u64,
    pub expires: u64,
}

/// The answer of `INFO keyspace`: the databases, or the server's refusal.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RedisDbs {
    pub dbs: Vec<RedisDb>,
    pub error: Option<SqlError>,
}

/// One step of `SCAN`.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RedisScan {
    pub cursor: u64,
    pub keys: Vec<String>,
    pub error: Option<SqlError>,
}

/// What the tree shows of a key.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RedisKeyInfo {
    pub name: String,
    /// `string`, `hash`, `list`, `set`, `zset`, `stream` — or `none`: gone.
    pub kind: String,
    /// Milliseconds, null — no expiry. The server's -2 (gone) reads as `none`.
    pub ttl_ms: Option<i64>,
}

/// A key's value and what is known of it, one page (ADR 0099).
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RedisKey {
    pub name: String,
    pub kind: String,
    pub error: Option<SqlError>,
    /// `OBJECT ENCODING`; null — not read or none.
    pub encoding: Option<String>,
    /// `MEMORY USAGE`, bytes; null — not read.
    pub memory: Option<u64>,
    /// The collection's whole size (`HLEN`, `LLEN`…); null — not read.
    pub total: Option<u64>,
    /// Milliseconds, null — no expiry.
    pub ttl_ms: Option<i64>,
    /// `OBJECT IDLETIME`, seconds; null — not read.
    pub idle_s: Option<u64>,
    /// A string's page: the first 64 KiB.
    pub text: Option<String>,
    /// The value was read whole (a string that fits, a collection's only page).
    pub whole: bool,
    /// A collection's columns (`field`, `value`; `member`, `score`; …).
    pub columns: Vec<String>,
    /// A collection's page of rows.
    pub rows: Vec<Vec<Option<String>>>,
    /// Where the next page reads on (a cursor, an offset or an id); null — none.
    pub next: Option<String>,
}

/// One entry of the slow log: what ran and how long it took — the command's
/// name and its first key alone, never the values it held (ADR 0100).
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RedisSlow {
    pub id: u64,
    /// When it ran, unix seconds.
    pub at: i64,
    /// How long it took, microseconds.
    pub us: u64,
    /// `GET key` — the verb and the first key.
    pub command: String,
}

/// One client of `CLIENT LIST`: who stands on the server and what it last asked.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RedisClient {
    pub id: String,
    pub addr: String,
    pub name: String,
    /// Seconds since it connected.
    pub age_s: u64,
    /// Seconds since it last asked.
    pub idle_s: u64,
    pub db: u8,
    /// The command it last asked, the name alone.
    pub cmd: String,
}

/// What the overview of a Redis server holds (ADR 0100): one round, the parts
/// the server refuses simply not read — «unavailable», not zero.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RedisOverview {
    pub error: Option<SqlError>,
    /// `used_memory`, bytes.
    pub memory: Option<u64>,
    /// `maxmemory`; Some(0) — no limit, None — not read.
    pub max_memory: Option<u64>,
    /// `maxmemory-policy`.
    pub policy: Option<String>,
    /// The limit of connections (`maxclients`); Some(0) — no limit.
    pub max_conns: Option<u64>,
    /// Keys over every logical database.
    pub keys: Option<u64>,
    /// `instantaneous_ops_per_sec`.
    pub ops: Option<u64>,
    /// `keyspace_hits` / `keyspace_misses`.
    pub hits: Option<u64>,
    pub misses: Option<u64>,
    /// `connected_clients`.
    pub conns: Option<u64>,
    pub slow: Vec<RedisSlow>,
    pub clients: Vec<RedisClient>,
}

/// A value as one Option cell.
fn cell_of(v: &db::redis::Value) -> Option<String> {
    match v {
        db::redis::Value::Bulk(b) => Some(db::text_of(b).into_owned()),
        db::redis::Value::Int(n) => Some(n.to_string()),
        db::redis::Value::Simple(s) => Some(s.clone()),
        _ => None,
    }
}

/// A value as a plain string (a cursor, a count).
fn word_of(v: &db::redis::Value) -> Option<String> {
    cell_of(v)
}

/// Stand the connection on `db` for one typed visit, and back where it was
/// (ADR 0099): the visit holds the busy flag, so no statement of the window
/// ever sees the other logical database. False — it already stood there.
async fn visit(r: &mut db::redis::Redis, db: u8) -> Result<bool, AppError> {
    if db == r.db {
        return Ok(false);
    }
    r.typed(&["SELECT".to_string(), db.to_string()]).await?;
    Ok(true)
}

async fn restore(r: &mut db::redis::Redis, home: u8, visited: bool) {
    if !visited {
        return;
    }
    // A failure here leaves the connection standing elsewhere: said, and the
    // next visit selects again anyway.
    if r.typed(&["SELECT".to_string(), home.to_string()])
        .await
        .is_err()
    {
        tracing::debug!(
            source = "db",
            "a redis connection was not put back on its logical database"
        );
    }
}

/// One round on a logical database, its refusal inside the answer. The
/// messages are literals: an event's words are read in the code (ADR 0063).
async fn round(
    conn: &Conn,
    conn_id: &str,
    db: u8,
    argv: &[String],
) -> Result<db::redis::Value, Option<SqlError>> {
    let argv = argv.to_vec();
    conn.redis_round(|r| {
        Box::pin(async move {
            let home = r.db;
            let visited = visit(r, db).await?;
            let out = r.typed(&argv).await;
            restore(r, home, visited).await;
            out
        })
    })
    .await
    .map_err(|e| {
        let refused = &e;
        tracing::warn!(
            source = "db",
            conn = %conn_id,
            refused = %marker(refused),
            "a redis read was not made"
        );
        None
    })
    .and_then(|v| match v {
        db::redis::Value::Error(text) => {
            let refused = db::redis::refused(&text);
            tracing::warn!(
                source = "db",
                conn = %conn_id,
                server_code = %refused.code,
                "a redis read was refused"
            );
            Err(Some(refused))
        }
        other => Ok(other),
    })
}

/// One round inside a visit already made (the message of `round`, none of its
/// locking): for the many commands one key reads take.
async fn ask(
    r: &mut db::redis::Redis,
    conn_id: &str,
    argv: &[String],
) -> Result<db::redis::Value, Option<SqlError>> {
    match r.typed(argv).await {
        Err(_) => {
            tracing::warn!(
                source = "db",
                conn = %conn_id,
                "a redis read was not made"
            );
            Err(None)
        }
        Ok(db::redis::Value::Error(text)) => {
            let refused = db::redis::refused(&text);
            tracing::warn!(
                source = "db",
                conn = %conn_id,
                server_code = %refused.code,
                "a redis read was refused"
            );
            Err(Some(refused))
        }
        Ok(other) => Ok(other),
    }
}

/// The logical databases with keys in them (`INFO keyspace`).
#[tauri::command]
pub async fn db_redis_dbs(app: tauri::AppHandle, conn_id: String) -> AppResult<RedisDbs> {
    let conn = conn_of(&app, &conn_id)?;
    let out = conn
        .redis_round(|r| {
            Box::pin(async move {
                match r.typed(&["INFO".into(), "keyspace".into()]).await? {
                    db::redis::Value::Bulk(bytes) => {
                        let mut dbs = Vec::new();
                        for line in String::from_utf8_lossy(&bytes).lines() {
                            let Some(rest) = line.trim().strip_prefix("db") else {
                                continue;
                            };
                            let Some((db, tail)) = rest.split_once(':') else {
                                continue;
                            };
                            let Ok(db) = db.parse::<u8>() else {
                                continue;
                            };
                            let mut keys = 0;
                            let mut expires = 0;
                            for part in tail.split(',') {
                                if let Some(v) = part.strip_prefix("keys=") {
                                    keys = v.parse().unwrap_or(0);
                                } else if let Some(v) = part.strip_prefix("expires=") {
                                    expires = v.parse().unwrap_or(0);
                                }
                            }
                            dbs.push(RedisDb { db, keys, expires });
                        }
                        dbs.sort_by_key(|d| d.db);
                        Ok(RedisDbs { dbs, error: None })
                    }
                    db::redis::Value::Error(text) => Ok(RedisDbs {
                        dbs: Vec::new(),
                        error: Some(db::redis::refused(&text)),
                    }),
                    _ => Ok(RedisDbs {
                        dbs: Vec::new(),
                        error: None,
                    }),
                }
            })
        })
        .await;
    forget_if_closed(&app, &conn_id, &out);
    if let Ok(got) = &out {
        if let Some(refused) = &got.error {
            tracing::warn!(
                source = "db",
                conn = %conn_id,
                server_code = %refused.code,
                "redis keys were not read"
            );
        }
    }
    out
}

/// One step of `SCAN` over a logical database.
#[tauri::command]
pub async fn db_redis_scan(
    app: tauri::AppHandle,
    conn_id: String,
    db: u8,
    cursor: u64,
    pattern: Option<String>,
    count: u32,
) -> AppResult<RedisScan> {
    let conn = conn_of(&app, &conn_id)?;
    let count = (count as usize).clamp(100, 10_000);
    let mut argv = vec!["SCAN".to_string(), cursor.to_string()];
    if let Some(p) = pattern.as_deref().filter(|p| !p.is_empty()) {
        argv.push("MATCH".into());
        argv.push(p.to_string());
    }
    argv.push("COUNT".into());
    argv.push(count.to_string());
    let got = match round(&conn, &conn_id, db, &argv).await {
        Ok(db::redis::Value::Array(items)) if items.len() == 2 => {
            let next = word_of(&items[0])
                .and_then(|w| w.parse::<u64>().ok())
                .unwrap_or(0);
            let keys = match &items[1] {
                db::redis::Value::Array(names) => {
                    names.iter().filter_map(cell_of).collect::<Vec<_>>()
                }
                _ => Vec::new(),
            };
            RedisScan {
                cursor: next,
                keys,
                error: None,
            }
        }
        Ok(_) => RedisScan {
            cursor: 0,
            keys: Vec::new(),
            error: None,
        },
        Err(e) => RedisScan {
            cursor: 0,
            keys: Vec::new(),
            error: e,
        },
    };
    Ok(got)
}

/// What the tree shows of up to 500 keys: their types and TTLs.
#[tauri::command]
pub async fn db_redis_key_info(
    app: tauri::AppHandle,
    conn_id: String,
    db: u8,
    keys: Vec<String>,
) -> AppResult<Vec<RedisKeyInfo>> {
    let conn = conn_of(&app, &conn_id)?;
    let keys = keys.into_iter().take(500).collect::<Vec<_>>();
    let held = conn_id.clone();
    let out = conn
        .redis_round(move |r| {
            let conn_id = conn_id;
            Box::pin(async move {
                let home = r.db;
                let visited = visit(r, db).await?;
                let mut out = Vec::with_capacity(keys.len());
                for name in &keys {
                    let kind = match ask(r, &conn_id, &["TYPE".to_string(), name.clone()]).await {
                        Ok(db::redis::Value::Simple(s)) => s.to_ascii_lowercase(),
                        _ => "none".into(),
                    };
                    let ttl = match r.typed(&["PTTL".to_string(), name.clone()]).await? {
                        db::redis::Value::Int(n) if n >= 0 => Some(n),
                        _ => None,
                    };
                    out.push(RedisKeyInfo {
                        name: name.clone(),
                        kind,
                        ttl_ms: ttl,
                    });
                }
                restore(r, home, visited).await;
                Ok(out)
            })
        })
        .await;
    forget_if_closed(&app, &held, &out);
    out
}

/// How much a page of a collection holds.
const KEY_PAGE: u64 = 500;

/// A key's value by its type, one page; `from` — cursor, offset or id.
#[tauri::command]
pub async fn db_redis_key(
    app: tauri::AppHandle,
    conn_id: String,
    db: u8,
    key: String,
    from: Option<String>,
) -> AppResult<RedisKey> {
    let conn = conn_of(&app, &conn_id)?;
    let out = conn
        .redis_round(move |r| {
            let conn_id = conn_id;
            Box::pin(async move { read_key(r, &conn_id, db, key, from).await })
        })
        .await;
    out
}

/// The overview of a Redis server (ADR 0100): one round, everything the server
/// answers — a part it refuses is simply not read.
#[tauri::command]
pub async fn db_redis_overview(app: tauri::AppHandle, conn_id: String) -> AppResult<RedisOverview> {
    let conn = conn_of(&app, &conn_id)?;
    let out = conn
        .redis_round(move |r| {
            let conn_id = conn_id;
            Box::pin(async move { read_overview(r, &conn_id).await })
        })
        .await;
    out
}

/// One key, read under one visit: the type says what the rest of the commands
/// are, and everything the server refuses is inside the answer.
pub(crate) async fn read_key(
    r: &mut db::redis::Redis,
    conn_id: &str,
    db: u8,
    key: String,
    from: Option<String>,
) -> Result<RedisKey, AppError> {
    let mut k = RedisKey {
        name: key.clone(),
        kind: "none".into(),
        error: None,
        encoding: None,
        memory: None,
        total: None,
        ttl_ms: None,
        idle_s: None,
        text: None,
        whole: true,
        columns: Vec::new(),
        rows: Vec::new(),
        next: None,
    };
    let home = r.db;
    let visited = visit(r, db).await?;
    let read = key_pages(r, conn_id, &mut k, from).await;
    restore(r, home, visited).await;
    read?;
    Ok(k)
}

async fn key_pages(
    r: &mut db::redis::Redis,
    conn_id: &str,
    k: &mut RedisKey,
    from: Option<String>,
) -> Result<(), AppError> {
    let key = k.name.clone();
    let kind = match ask(r, conn_id, &["TYPE".to_string(), key.clone()]).await {
        Ok(db::redis::Value::Simple(s)) => s.to_ascii_lowercase(),
        Ok(_) => "none".into(),
        Err(e) => {
            k.error = e;
            return Ok(());
        }
    };
    k.kind = kind.clone();
    fill_known(r, conn_id, k).await;
    let count_cmd = match kind.as_str() {
        "hash" => Some("HLEN"),
        "set" => Some("SCARD"),
        "list" => Some("LLEN"),
        "zset" => Some("ZCARD"),
        "stream" => Some("XLEN"),
        "string" => Some("STRLEN"),
        _ => None,
    };
    if let Some(cmd) = count_cmd {
        if let Ok(db::redis::Value::Int(n)) = ask(r, conn_id, &[cmd.to_string(), key.clone()]).await
        {
            k.total = Some(n as u64);
        }
    }
    let from_num = from
        .as_deref()
        .and_then(|f| f.parse::<u64>().ok())
        .unwrap_or(0);
    let page: Option<String> = match kind.as_str() {
        "string" => {
            let len = k.total.unwrap_or(0);
            match ask(
                r,
                conn_id,
                &[
                    "GETRANGE".to_string(),
                    key.clone(),
                    "0".to_string(),
                    format!("{}", db::MAX_CELL - 1),
                ],
            )
            .await
            {
                Ok(db::redis::Value::Bulk(b)) => k.text = Some(db::text_of(&b).into_owned()),
                Ok(_) => {}
                Err(e) => k.error = e,
            }
            k.whole = len <= db::MAX_CELL as u64;
            return Ok(());
        }
        "hash" => {
            k.columns = vec!["field".into(), "value".into()];
            scan_page(r, conn_id, k, &["HSCAN".to_string(), key.clone()], from_num).await
        }
        "set" => {
            k.columns = vec!["member".into()];
            scan_page(r, conn_id, k, &["SSCAN".to_string(), key.clone()], from_num).await
        }
        "list" => {
            k.columns = vec!["index".into(), "value".into()];
            let to = from_num + KEY_PAGE - 1;
            match ask(
                r,
                conn_id,
                &[
                    "LRANGE".to_string(),
                    key.clone(),
                    from_num.to_string(),
                    to.to_string(),
                ],
            )
            .await
            {
                Ok(db::redis::Value::Array(f)) => {
                    k.rows = f
                        .iter()
                        .enumerate()
                        .map(|(i, v)| vec![Some((from_num + i as u64).to_string()), cell_of(v)])
                        .collect();
                    Some((from_num + f.len() as u64).to_string())
                }
                _ => None,
            }
        }
        "zset" => {
            k.columns = vec!["member".into(), "score".into()];
            let to = from_num + KEY_PAGE - 1;
            match ask(
                r,
                conn_id,
                &[
                    "ZRANGE".to_string(),
                    key.clone(),
                    from_num.to_string(),
                    to.to_string(),
                    "WITHSCORES".to_string(),
                ],
            )
            .await
            {
                Ok(db::redis::Value::Array(f)) => {
                    let flat = f.iter().filter_map(cell_of).collect::<Vec<_>>();
                    k.rows = flat
                        .chunks(2)
                        .map(|p| vec![Some(p[0].clone()), p.get(1).cloned()])
                        .collect();
                    Some((from_num + (flat.len() / 2) as u64).to_string())
                }
                _ => None,
            }
        }
        "stream" => {
            k.columns = vec!["id".into(), "fields".into()];
            let start = from.unwrap_or_else(|| "-".into());
            match ask(
                r,
                conn_id,
                &[
                    "XRANGE".to_string(),
                    key.clone(),
                    start,
                    "+".to_string(),
                    "COUNT".to_string(),
                    KEY_PAGE.to_string(),
                ],
            )
            .await
            {
                Ok(db::redis::Value::Array(entries)) => {
                    let mut last: Option<String> = None;
                    for entry in &entries {
                        let db::redis::Value::Array(parts) = entry else {
                            continue;
                        };
                        let id = word_of(&parts[0]).unwrap_or_default();
                        let fields = match parts.get(1) {
                            Some(db::redis::Value::Array(f)) => f
                                .iter()
                                .filter_map(cell_of)
                                .collect::<Vec<_>>()
                                .chunks(2)
                                .map(|p| {
                                    if p.len() == 2 {
                                        format!("{}={}", p[0], p[1])
                                    } else {
                                        p[0].clone()
                                    }
                                })
                                .collect::<Vec<_>>()
                                .join(", "),
                            _ => String::new(),
                        };
                        k.rows.push(vec![Some(id.clone()), Some(fields)]);
                        last = Some(id);
                    }
                    last.map(|id| format!("({id}"))
                }
                _ => None,
            }
        }
        _ => None,
    };
    match (page, kind.as_str()) {
        (Some(next), "hash" | "set") => {
            // SCAN-style cursors: 0 is the end.
            let more = next != "0";
            k.whole = !more;
            k.next = more.then_some(next);
        }
        (Some(next), _) => {
            // Offsets and ids: a short page is the last one.
            let more = k.rows.len() == KEY_PAGE as usize;
            k.whole = !more;
            k.next = more.then_some(next);
        }
        (None, _) => {
            k.whole = true;
        }
    }
    Ok(())
}

/// One `HSCAN`/`SSCAN` page into `k.rows` (`k.columns` set by the caller);
/// where the next page reads on.
async fn scan_page(
    r: &mut db::redis::Redis,
    conn_id: &str,
    k: &mut RedisKey,
    head: &[String],
    cursor: u64,
) -> Option<String> {
    let pairs = k.columns.len() == 2;
    let mut argv = head.to_vec();
    argv.push(cursor.to_string());
    argv.push("COUNT".to_string());
    argv.push(KEY_PAGE.to_string());
    match ask(r, conn_id, &argv).await {
        Ok(db::redis::Value::Array(items)) if items.len() == 2 => {
            let next = word_of(&items[0])
                .and_then(|w| w.parse::<u64>().ok())
                .unwrap_or(0);
            if let db::redis::Value::Array(f) = &items[1] {
                if pairs {
                    let flat = f.iter().filter_map(cell_of).collect::<Vec<_>>();
                    k.rows = flat
                        .chunks(2)
                        .map(|p| vec![Some(p[0].clone()), p.get(1).cloned()])
                        .collect();
                } else {
                    k.rows = f.iter().map(|v| vec![cell_of(v)]).collect();
                }
            }
            Some(next.to_string())
        }
        _ => None,
    }
}

/// What is known of a key whatever its type: TTL, encoding, memory, idle. A
/// part the server refuses is simply not read («not available», not a failure).
async fn fill_known(r: &mut db::redis::Redis, conn_id: &str, k: &mut RedisKey) {
    let key = k.name.clone();
    if let Ok(db::redis::Value::Int(n)) = ask(r, conn_id, &["PTTL".to_string(), key.clone()]).await
    {
        k.ttl_ms = (n >= 0).then_some(n);
    }
    if let Ok(v) = ask(
        r,
        conn_id,
        &["OBJECT".to_string(), "ENCODING".to_string(), key.clone()],
    )
    .await
    {
        k.encoding = word_of(&v);
    }
    if let Ok(db::redis::Value::Int(n)) = ask(
        r,
        conn_id,
        &["MEMORY".to_string(), "USAGE".to_string(), key.clone()],
    )
    .await
    {
        k.memory = Some(n as u64);
    }
    if let Ok(db::redis::Value::Int(n)) = ask(
        r,
        conn_id,
        &["OBJECT".to_string(), "IDLETIME".to_string(), key],
    )
    .await
    {
        k.idle_s = Some(n as u64);
    }
}

/// The overview's one round (ADR 0100): `INFO` whole, `CONFIG GET` for the
/// limits, `CLIENT LIST` and `SLOWLOG GET 20`. Of a slow command only its
/// name and its first key come back — never the values it carried.
pub(crate) async fn read_overview(
    r: &mut db::redis::Redis,
    conn_id: &str,
) -> Result<RedisOverview, AppError> {
    let mut o = RedisOverview {
        error: None,
        memory: None,
        max_memory: None,
        policy: None,
        max_conns: None,
        keys: None,
        ops: None,
        hits: None,
        misses: None,
        conns: None,
        slow: Vec::new(),
        clients: Vec::new(),
    };
    match ask(r, conn_id, &["INFO".to_string()]).await {
        Ok(db::redis::Value::Bulk(b)) => {
            let mut keys = 0u64;
            for line in db::text_of(&b).lines() {
                let Some((name, value)) = line.split_once(':') else {
                    continue;
                };
                let number = || value.parse::<u64>().ok();
                match name {
                    "used_memory" => o.memory = number(),
                    "instantaneous_ops_per_sec" => o.ops = number(),
                    "keyspace_hits" => o.hits = number(),
                    "keyspace_misses" => o.misses = number(),
                    "connected_clients" => o.conns = number(),
                    _ if name.starts_with("db")
                        && name[2..].parse::<u8>().is_ok()
                        && !value.is_empty() =>
                    {
                        // `db0:keys=12,expires=2,avg_ttl=…` — the keys of one
                        // logical database of the keyspace.
                        for part in value.split(',') {
                            if let Some(n) = part.strip_prefix("keys=") {
                                keys += n.parse::<u64>().unwrap_or(0);
                            }
                        }
                    }
                    _ => {}
                }
            }
            o.keys = Some(keys);
        }
        Ok(db::redis::Value::Error(text)) => {
            o.error = Some(db::redis::refused(&text));
            return Ok(o);
        }
        Err(e) => {
            o.error = e;
            return Ok(o);
        }
        _ => {}
    }
    // The limits: `maxmemory` of 0 is no limit, not zero — Some(0) says so.
    if let Ok(db::redis::Value::Array(pairs)) = ask(
        r,
        conn_id,
        &[
            "CONFIG".to_string(),
            "GET".to_string(),
            "maxmemory".to_string(),
            "maxmemory-policy".to_string(),
            "maxclients".to_string(),
        ],
    )
    .await
    {
        for pair in pairs.chunks(2) {
            let Some((Some(name), value)) = pair
                .split_first()
                .map(|(n, r)| (cell_of(n), r.first().and_then(cell_of)))
            else {
                continue;
            };
            match name.as_str() {
                "maxmemory" => o.max_memory = value.and_then(|v| v.parse::<u64>().ok()),
                "maxmemory-policy" => o.policy = value,
                "maxclients" => o.max_conns = value.and_then(|v| v.parse::<u64>().ok()),
                _ => {}
            }
        }
    }
    if let Ok(db::redis::Value::Bulk(b)) =
        ask(r, conn_id, &["CLIENT".to_string(), "LIST".to_string()]).await
    {
        for line in db::text_of(&b).lines() {
            let mut c = RedisClient {
                id: String::new(),
                addr: String::new(),
                name: String::new(),
                age_s: 0,
                idle_s: 0,
                db: 0,
                cmd: String::new(),
            };
            for field in line.split(' ') {
                let Some((name, value)) = field.split_once('=') else {
                    continue;
                };
                match name {
                    "id" => c.id = value.to_string(),
                    "addr" => c.addr = value.to_string(),
                    "name" => c.name = value.to_string(),
                    "age" => c.age_s = value.parse().unwrap_or(0),
                    "idle" => c.idle_s = value.parse().unwrap_or(0),
                    "db" => c.db = value.parse().unwrap_or(0),
                    "cmd" => c.cmd = value.to_string(),
                    _ => {}
                }
            }
            if !c.id.is_empty() {
                o.clients.push(c);
            }
        }
    }
    if let Ok(db::redis::Value::Array(entries)) = ask(
        r,
        conn_id,
        &["SLOWLOG".to_string(), "GET".to_string(), "20".to_string()],
    )
    .await
    {
        for entry in &entries {
            let db::redis::Value::Array(parts) = entry else {
                continue;
            };
            let int_at = |i: usize| -> Option<i64> {
                match parts.get(i) {
                    Some(db::redis::Value::Int(n)) => Some(*n),
                    _ => None,
                }
            };
            // `[id, at, us, [argv], client addr, client name]`: of the argv the
            // verb and the first key alone.
            let command = match parts.get(3) {
                Some(db::redis::Value::Array(argv)) => argv
                    .iter()
                    .take(2)
                    .filter_map(cell_of)
                    .collect::<Vec<_>>()
                    .join(" "),
                _ => String::new(),
            };
            o.slow.push(RedisSlow {
                id: int_at(0).unwrap_or(0) as u64,
                at: int_at(1).unwrap_or(0),
                us: int_at(2).unwrap_or(0) as u64,
                command,
            });
        }
    }
    Ok(o)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A refused command is written by the window's `call()`, whatever it says:
    /// the database's words come back as an answer, and the event has the code.
    #[test]
    fn a_database_that_refuses_puts_none_of_its_words_into_a_refusal() {
        for (kind, sent, code) in [
            (DbKind::Postgres, "3D000", "3D000"),
            (DbKind::Postgres, "LEAKMARK", "?"),
            (DbKind::Mysql, "", "1130"),
        ] {
            let (answer, events) = crate::diag::capture(|| {
                db::fake::block_on(async {
                    let (target, profile) = db::fake::refusing(kind, sent);
                    match open(&target, &profile, None, false).await {
                        Ok(_) => panic!("connected to a server that refuses"),
                        Err(not) => not_opened("sid", &profile, &target, not),
                    }
                })
            });
            let answer = match answer {
                Ok(answer) => answer,
                Err(refusal) => panic!("a refused command, which call() writes: {refusal}"),
            };
            let refused = answer.refused.expect("the database's refusal");
            assert!(
                refused.message.contains("LEAKMARK"),
                "the screen has the words"
            );
            assert_eq!(refused.code, code);
            let written = format!("{events:?}");
            assert!(!written.contains("LEAKMARK"), "{written}");
            assert!(
                written.contains("db-connect-failed") && written.contains(code),
                "{written}"
            );
        }
    }

    #[test]
    fn a_refusal_without_a_marker_keeps_none_of_its_text() {
        assert_eq!(marker(&AppError::DbClosed), "db-closed");
        assert_eq!(
            marker(&AppError::Message("db-x LEAKMARK".into())),
            "refused"
        );
        assert_eq!(marker(&AppError::Message("LEAKMARK: no".into())), "refused");
    }

    // ── The typed reads of a key document (ADR 0099) ──────────────────────────

    use std::sync::{Arc, Mutex};

    /// RESP2 builders for the fake server's answers.
    fn word(text: &str) -> Vec<u8> {
        format!("${}\r\n{}\r\n", text.len(), text).into_bytes()
    }
    fn num(n: i64) -> Vec<u8> {
        format!(":{}\r\n", n).into_bytes()
    }
    fn plain(text: &str) -> Vec<u8> {
        format!("+{}\r\n", text).into_bytes()
    }
    fn array(items: Vec<Vec<u8>>) -> Vec<u8> {
        let mut out = format!("*{}\r\n", items.len()).into_bytes();
        for item in items {
            out.extend_from_slice(&item);
        }
        out
    }

    /// A Redis of the typed reads on the fake server: what the key document
    /// asks is what the server hears, one word per argument. Connect and the
    /// read share one runtime turn — the fake server is a task of it.
    fn typed_read<T>(
        reply: impl Fn(&[String]) -> Vec<u8> + Send + Sync + 'static,
        work: impl FnOnce(
            &mut db::redis::Redis,
        ) -> futures_util::future::BoxFuture<'_, Result<T, AppError>>,
    ) -> (T, Arc<Mutex<Vec<String>>>) {
        let (target, profile, asked) = db::fake::redis(db::fake::redis_reply(reply));
        let out = db::fake::block_on(async {
            let mut opened = match db::redis::connect(&target, &profile, None).await {
                Ok(opened) => opened,
                Err(_) => panic!("the fake server did not connect"),
            };
            work(&mut opened.redis).await.expect("the read")
        });
        (out, asked)
    }
    fn heard(asked: &Arc<Mutex<Vec<String>>>) -> Vec<String> {
        asked.lock().expect("asked").clone()
    }

    #[test]
    fn a_hash_is_read_as_fields_and_values_with_what_is_known_of_the_key() {
        let (k, asked) = typed_read(
            |argv: &[String]| match (
                argv.first().map(String::as_str),
                argv.get(1).map(String::as_str),
            ) {
                (Some("TYPE"), _) => plain("hash"),
                (Some("PTTL"), _) => num(49_500),
                (Some("HLEN"), _) => num(2),
                (Some("HSCAN"), _) => array(vec![
                    word("0"),
                    array(vec![word("user"), word("amy"), word("role"), word("ops")]),
                ]),
                (Some("OBJECT"), Some("ENCODING")) => word("listpack"),
                (Some("MEMORY"), _) => num(128),
                _ => num(0),
            },
            |r| Box::pin(read_key(r, "c", 0, "session:1".into(), None)),
        );
        assert_eq!(k.kind, "hash");
        assert_eq!(k.total, Some(2));
        assert_eq!(k.ttl_ms, Some(49_500));
        assert_eq!(k.encoding.as_deref(), Some("listpack"));
        assert_eq!(k.memory, Some(128));
        assert_eq!(k.idle_s, Some(0));
        assert_eq!(k.columns, vec!["field".to_string(), "value".to_string()]);
        assert_eq!(
            k.rows,
            vec![
                vec![Some("user".into()), Some("amy".into())],
                vec![Some("role".into()), Some("ops".into())]
            ]
        );
        assert!(k.whole && k.next.is_none());
        // The key went as its own word, and the page asked for its size by name.
        assert!(heard(&asked).contains(&"HSCAN session:1 0 COUNT 500".to_string()));
    }

    #[test]
    fn a_key_of_another_logical_database_is_visited_and_the_connection_put_back() {
        let (k, asked) = typed_read(
            |argv: &[String]| match argv.first().map(String::as_str) {
                Some("TYPE") => plain("string"),
                Some("STRLEN") => num(2),
                Some("GETRANGE") => word("hi"),
                _ => num(0),
            },
            |r| Box::pin(read_key(r, "c", 2, "cfg:port".into(), None)),
        );
        assert_eq!(k.kind, "string");
        assert_eq!(k.text.as_deref(), Some("hi"));
        let all = heard(&asked);
        let at = all
            .iter()
            .position(|a| a == "SELECT 2")
            .expect("the visit selects the logical database");
        assert!(
            all[..at].iter().all(|a| a != "TYPE cfg:port"),
            "the visit comes first"
        );
        assert_eq!(
            all.last().map(String::as_str),
            Some("SELECT 0"),
            "the connection goes home"
        );
    }

    #[test]
    fn a_servers_refusal_is_inside_the_answer_not_a_refused_command() {
        let (k, _) = typed_read(
            |argv: &[String]| match argv.first().map(String::as_str) {
                Some("TYPE") => {
                    "-WRONGTYPE Operation against a key holding the wrong kind of value\r\n".into()
                }
                _ => num(0),
            },
            |r| Box::pin(read_key(r, "c", 0, "k".into(), None)),
        );
        assert_eq!(k.kind, "none");
        assert_eq!(k.error.expect("the server's words").code, "WRONGTYPE");
    }

    #[test]
    fn a_full_page_of_a_list_says_where_the_next_one_reads() {
        let page: Vec<Vec<u8>> = (0..KEY_PAGE).map(|i| word(&format!("v{i}"))).collect();
        let (k, _) = typed_read(
            move |argv: &[String]| match argv.first().map(String::as_str) {
                Some("TYPE") => plain("list"),
                Some("LLEN") => num(2 * KEY_PAGE as i64),
                Some("LRANGE") => array(page.clone()),
                _ => num(0),
            },
            |r| Box::pin(read_key(r, "c", 0, "jobs".into(), None)),
        );
        assert_eq!(k.rows.len(), KEY_PAGE as usize);
        assert_eq!(k.rows[0], vec![Some("0".into()), Some("v0".into())]);
        assert!(!k.whole);
        assert_eq!(k.next.as_deref(), Some("500"));
    }

    #[test]
    fn a_stream_page_reads_on_from_the_last_id() {
        let entry = |id: &str, field: &str, value: &str| {
            array(vec![word(id), array(vec![word(field), word(value)])])
        };
        let (k, _) = typed_read(
            move |argv: &[String]| {
                if argv.first().map(String::as_str) == Some("XRANGE") {
                    array(vec![
                        entry("1-0", "done", "yes"),
                        entry("2-0", "done", "no"),
                    ])
                } else if argv.first().map(String::as_str) == Some("TYPE") {
                    plain("stream")
                } else {
                    num(0)
                }
            },
            |r| Box::pin(read_key(r, "c", 0, "wl".into(), None)),
        );
        assert_eq!(k.columns, vec!["id".to_string(), "fields".to_string()]);
        assert_eq!(k.rows[1], vec![Some("2-0".into()), Some("done=no".into())]);
        // A short page is the last one: whole, nowhere to read on.
        assert!(k.whole && k.next.is_none());
    }

    #[test]
    fn the_overview_reads_info_config_clients_and_the_slow_log() {
        let info = "# Server\r\nredis_version:7.4.0\r\n# Clients\r\nconnected_clients:12\r\n# Memory\r\nused_memory:1048576\r\n# Stats\r\nkeyspace_hits:75\r\nkeyspace_misses:25\r\ninstantaneous_ops_per_sec:43\r\n# Keyspace\r\ndb0:keys=12000,expires=2,avg_ttl=0\r\ndb1:keys=480,expires=0\r\n";
        let clients = "id=3 addr=127.0.0.1:53718 name= age=120 idle=1 db=0 cmd=client|list\r\nid=4 addr=10.0.0.5:39012 name=app age=900 idle=0 db=1 cmd=get\r\n";
        // SLOWLOG answers integers for the id, the time and the duration.
        let slow_entry = |id: i64, at: i64, us: i64, argv: Vec<Vec<u8>>| {
            array(vec![num(id), num(at), num(us), array(argv)])
        };
        let slow = array(vec![
            slow_entry(7, 1_700_000_000, 24_000, vec![word("KEYS"), word("*")]),
            // A command with values: only the verb and the first key come back.
            slow_entry(
                8,
                1_700_000_060,
                31_000,
                vec![word("SET"), word("session:9f3a"), word("secret")],
            ),
        ]);
        // The handshake's INFO and CLIENT are told apart from the overview's by
        // their arguments: `INFO server` and `CLIENT SETNAME` against bare
        // `INFO` and `CLIENT LIST`.
        let handshake = db::fake::redis_reply(|_| plain("OK"));
        let reply = Arc::new(move |argv: &[String]| {
            match (
                argv.first().map(String::as_str),
                argv.get(1).map(String::as_str),
            ) {
                (Some("INFO"), None) => word(info),
                (Some("CLIENT"), Some("LIST")) => word(clients),
                (Some("CONFIG"), _) => array(vec![
                    word("maxmemory"),
                    word("8388608"),
                    word("maxmemory-policy"),
                    word("noeviction"),
                    word("maxclients"),
                    word("10000"),
                ]),
                (Some("SLOWLOG"), _) => slow.clone(),
                _ => handshake(argv),
            }
        });
        let (target, profile, asked) = db::fake::redis(reply);
        let o = db::fake::block_on(async {
            let mut opened = match db::redis::connect(&target, &profile, None).await {
                Ok(opened) => opened,
                Err(_) => panic!("the fake server did not connect"),
            };
            read_overview(&mut opened.redis, "c").await
        })
        .expect("the overview");
        assert_eq!(o.memory, Some(1_048_576));
        assert_eq!(o.max_memory, Some(8_388_608));
        assert_eq!(o.policy.as_deref(), Some("noeviction"));
        assert_eq!(o.max_conns, Some(10_000));
        assert_eq!(o.keys, Some(12_480));
        assert_eq!(o.ops, Some(43));
        assert_eq!(o.hits, Some(75));
        assert_eq!(o.misses, Some(25));
        assert_eq!(o.conns, Some(12));
        assert_eq!(o.slow.len(), 2);
        assert_eq!(o.slow[0].command, "KEYS *");
        // The values a slow command held never come back — the verb and the first key alone.
        assert_eq!(o.slow[1].command, "SET session:9f3a");
        assert_eq!(o.slow[1].us, 31_000);
        assert_eq!(o.clients.len(), 2);
        assert_eq!(o.clients[1].addr, "10.0.0.5:39012");
        assert_eq!(o.clients[1].name, "app");
        assert_eq!(o.clients[1].db, 1);
        assert_eq!(o.clients[1].cmd, "get");
        assert!(heard(&asked).contains(&"SLOWLOG GET 20".to_string()));
    }

    #[test]
    fn a_part_the_overview_is_refused_is_unread_not_zero() {
        let (o, _) = typed_read(
            |argv: &[String]| match argv.first().map(String::as_str) {
                Some("CONFIG") => "-NOPERM this instance has no permission\r\n".into(),
                _ => plain("OK"),
            },
            |r| Box::pin(read_overview(r, "c")),
        );
        // INFO answered: what it holds stands; the limits it refused are
        // unread — «unavailable», never zero.
        assert_eq!(o.error, None);
        assert_eq!(o.max_memory, None);
        assert_eq!(o.policy, None);
        assert_eq!(o.max_conns, None);
    }

    #[test]
    fn one_visit_at_a_time_the_second_round_is_refused_busy() {
        let (target, profile, _) = db::fake::redis(db::fake::redis_reply(|_| plain("OK")));
        db::fake::block_on(async {
            let opened = match db::redis::connect(&target, &profile, None).await {
                Ok(opened) => opened,
                Err(_) => panic!("the fake server did not connect"),
            };
            let conn = Arc::new(
                db::Conn::open(
                    "sid".into(),
                    false,
                    false,
                    db::Driver::Redis(opened.redis),
                    db::Canceller::Redis,
                )
                .await,
            );
            let inside = conn.clone();
            let first = conn.redis_round(move |r| {
                Box::pin(async move {
                    // Still inside: the second round of the app's own cannot enter.
                    assert!(matches!(
                        inside.redis_round(|_| Box::pin(async { Ok(()) })).await,
                        Err(AppError::DbBusy)
                    ));
                    r.typed(&["TYPE".to_string(), "k".into()]).await
                })
            });
            let second = conn.redis_round(|_| Box::pin(async { Ok(()) }));
            assert!(first.await.is_ok() && second.await.is_ok());
        });
    }
}
