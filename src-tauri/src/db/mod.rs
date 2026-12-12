//! Databases (ADR 0080): PostgreSQL and MySQL spoken to from the backend.
//!
//! A database of a server is reached through that server's SSH connection — a
//! `direct-tcpip` channel to the address the server sees, or `direct-streamlocal`
//! to its socket — so nothing listens or connects on this computer for it. A
//! database of this computer is reached at its loopback or its socket and at
//! nothing further: the one exception to "offline" this module adds
//! (INVARIANTS, principle 6).
//!
//! The window names a tab and a database id; the address, the password and
//! whether it may write are the backend's. A prod server's databases open
//! read-only; a statement the user agreed to may lift that for itself alone
//! (`writable`). What runs without that is decided here ([`sql`], [`admit`]),
//! whatever the window made of it. Read-only is a fuse, not a wall: a function
//! of the database's own may write — the wall is the role the database gave.
//!
//! What a statement says and what it returns never reach the diagnostics: only
//! that it ran, how long and how many rows; an error — by its code.

pub mod my;
pub mod net;
pub mod pg;
pub mod redis;
pub mod rediscmd;
pub mod relay;
pub mod sql;

use crate::diag::Logged;
use crate::error::{AppError, AppResult};
use crate::locks::Locked;
use net::Target;
use serde::Serialize;
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

/// The most rows a statement may bring back.
pub const MAX_ROWS: usize = 10_000;
/// A cell longer than this (bytes of text) is cut, and the answer says which.
pub const MAX_CELL: usize = 64 * 1024;
/// Rows stop once the answer holds this much text: a wide table of long values
/// would otherwise fill memory before reaching its row count.
pub const MAX_RESULT_BYTES: usize = 32 * 1024 * 1024;

/// The rows a statement may bring back, as asked: never none, never over [`MAX_ROWS`].
pub fn row_cap(asked: u32) -> usize {
    (asked as usize).clamp(1, MAX_ROWS)
}

/// Whether a database opens read-only: always on a prod server, otherwise as
/// its profile says.
pub fn opens_read_only(prod: bool, profile_read_only: bool) -> bool {
    prod || profile_read_only
}

/// A column of an answer.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Column {
    pub name: String,
    /// The type as the database names it (`int4`, `varchar`, `LONGLONG`…).
    pub type_name: String,
    /// A number: drawn right-aligned and compared as one.
    pub numeric: bool,
    /// Where the value comes from, when it is a table's column: PostgreSQL —
    /// the table's oid and the column's number; MySQL — `schema.table` and the
    /// column's name. None — computed.
    pub table: Option<String>,
    pub column: Option<String>,
    /// Part of the table's primary key, when the database says (MySQL does).
    pub key: bool,
}

/// What the database said was wrong with a statement.
#[derive(Debug, Clone, Serialize, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct SqlError {
    pub message: String,
    pub detail: Option<String>,
    pub hint: Option<String>,
    /// SQLSTATE (PostgreSQL) or the error number (MySQL).
    pub code: String,
    /// 1-based character in the statement, when the database names one.
    pub position: Option<u32>,
}

/// Where a connection stands in a transaction of the user's.
#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub enum Tx {
    #[default]
    None,
    Open,
    /// PostgreSQL after an error inside one: only a rollback goes on from here.
    Aborted,
}

/// The answer to one statement: its rows, or what the database said was wrong.
#[derive(Debug, Clone, Serialize, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct Outcome {
    pub columns: Vec<Column>,
    pub rows: Vec<Vec<Option<String>>>,
    /// The cells cut at [`MAX_CELL`]: `[row, column]`.
    pub cut: Vec<[u32; 2]>,
    /// More rows were there; the statement was stopped after the ones shown.
    pub truncated: bool,
    /// Rows a statement without rows changed.
    pub affected: Option<u64>,
    pub elapsed_ms: u64,
    /// What the database said along the way (PostgreSQL notices, MySQL warnings).
    pub notices: Vec<String>,
    pub error: Option<SqlError>,
    /// The backend took it for a read: its rows may be edited, and it run again.
    pub read: bool,
    /// The transaction, as it stands after it.
    pub tx: Tx,
    /// `\\` escapes inside a string now: how a value is written as a literal.
    pub backslash_escapes: bool,
}

/// What applying edits came to: every row's count, or the one that stopped it.
#[derive(Debug, Clone, Serialize, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct Applied {
    pub changed: Vec<u64>,
    pub failure: Option<ApplyFailure>,
}

/// Why nothing was applied. A value of an answer rather than a refusal: the
/// database's words may quote the row's values, and a refused command is
/// written to the diagnostics.
#[derive(Debug, Clone, Serialize, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct ApplyFailure {
    /// The 1-based statement; none — the transaction itself.
    pub statement: Option<u32>,
    /// It changed this many rows instead of one.
    pub changed: Option<u64>,
    pub error: Option<SqlError>,
}

impl Applied {
    pub(crate) fn failed(index: Option<usize>, error: SqlError) -> Applied {
        Applied {
            changed: Vec::new(),
            failure: Some(ApplyFailure {
                statement: index.map(|i| i as u32 + 1),
                changed: None,
                error: Some(error),
            }),
        }
    }

    pub(crate) fn not_one(index: usize, changed: u64) -> Applied {
        Applied {
            changed: Vec::new(),
            failure: Some(ApplyFailure {
                statement: Some(index as u32 + 1),
                changed: Some(changed),
                error: None,
            }),
        }
    }
}

impl Outcome {
    pub fn failed(error: SqlError, started: std::time::Instant) -> Outcome {
        Outcome {
            error: Some(error),
            elapsed_ms: started.elapsed().as_millis() as u64,
            ..Outcome::default()
        }
    }
}

/// Rows as they arrive, kept within the cap and the byte budget.
pub(crate) struct Rows {
    pub rows: Vec<Vec<Option<String>>>,
    pub cut: Vec<[u32; 2]>,
    bytes: usize,
    cap: usize,
    pub truncated: bool,
}

impl Rows {
    pub fn new(cap: usize) -> Rows {
        Rows {
            rows: Vec::new(),
            cut: Vec::new(),
            bytes: 0,
            cap,
            truncated: false,
        }
    }

    /// Take a row; false — the cap or the budget is reached and the row was not
    /// taken: the statement should be stopped.
    pub fn push<'a>(
        &mut self,
        cells: impl IntoIterator<Item = Option<std::borrow::Cow<'a, str>>>,
    ) -> bool {
        if self.rows.len() >= self.cap || self.bytes >= MAX_RESULT_BYTES {
            self.truncated = true;
            return false;
        }
        let r = self.rows.len() as u32;
        let row: Vec<Option<String>> = cells
            .into_iter()
            .enumerate()
            .map(|(c, cell)| {
                cell.map(|v| {
                    self.bytes += v.len();
                    if v.len() > MAX_CELL {
                        self.cut.push([r, c as u32]);
                        let mut end = MAX_CELL;
                        while !v.is_char_boundary(end) {
                            end -= 1;
                        }
                        v[..end].to_string()
                    } else {
                        v.into_owned()
                    }
                })
            })
            .collect();
        self.rows.push(row);
        true
    }
}

/// A driver of one connection.
pub(crate) enum Driver {
    Pg(pg::Pg),
    My(my::My),
    Redis(redis::Redis),
}

/// Why no connection was made. A refusal of the app's own is a command's
/// refusal; the database's is an answer — its words are for the screen, and a
/// refused command is written to the diagnostics. No `Display` and no `Debug`:
/// there is no printing one by accident.
pub(crate) enum NotOpened {
    App(AppError),
    Refused(SqlError),
}

impl From<AppError> for NotOpened {
    fn from(refusal: AppError) -> NotOpened {
        NotOpened::App(refusal)
    }
}

impl NotOpened {
    /// All of it a stop that failed may say.
    pub(crate) fn code(&self) -> String {
        match self {
            NotOpened::App(AppError::DbAuthRejected) => "auth".into(),
            NotOpened::App(_) => "unreachable".into(),
            NotOpened::Refused(refused) if refused.code.is_empty() => "driver".into(),
            NotOpened::Refused(refused) => refused.code.clone(),
        }
    }
}

pub(crate) fn no_answer() -> AppError {
    AppError::Message(format!(
        "the database did not answer in {} s",
        net::OPEN_TIMEOUT.as_secs()
    ))
}

/// How a running statement is stopped: a connection of its own to the same
/// place — or nothing, for the server that cannot be stopped (ADR 0098).
#[derive(Clone)]
pub(crate) enum Canceller {
    Pg(tokio_postgres::CancelToken, Target),
    My(my::Killer),
    Redis,
}

impl Canceller {
    pub async fn cancel(&self) -> AppResult<()> {
        match self {
            Canceller::Pg(token, target) => pg::cancel(token, target).await,
            Canceller::My(killer) => killer.kill().await,
            // A Redis command runs to its end on the server whatever we do;
            // the answer is read and dropped if it outlives the window.
            Canceller::Redis => {
                tracing::debug!(
                    source = "db",
                    "a Redis command was not stopped: it runs to its end on the server"
                );
                Ok(())
            }
        }
    }
}

/// How a driver is to run an admitted statement.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct Run {
    pub cap: usize,
    /// Read-only lifted for it alone.
    pub lift: bool,
    /// Read-only said again first: whatever a statement before it did.
    pub hold: bool,
    /// Stopped at the cap — a read outside a transaction alone: stopping a
    /// change rolls it back, stopping inside a transaction aborts that.
    pub stop_at_cap: bool,
}

/// Whether a statement runs on this connection, and how.
pub(crate) fn admit(
    kind: crate::model::DbKind,
    read_only: bool,
    writable: bool,
    tx: Tx,
    cap: usize,
    c: &sql::Checked,
) -> AppResult<Run> {
    // PostgreSQL's prepare takes one statement by itself; MySQL's text protocol
    // takes as many as it is given.
    if kind == crate::model::DbKind::Mysql && c.count > 1 {
        return Err(AppError::DbManyStatements);
    }
    let outside = tx == Tx::None;
    let mut lift = false;
    if read_only && !c.safe {
        if c.count > 1 {
            return Err(AppError::DbManyStatements);
        }
        if !writable {
            return Err(AppError::DbReadOnly);
        }
        if c.outlasts {
            return Err(AppError::DbLiftScope);
        }
        if !outside {
            return Err(AppError::DbTxOpen);
        }
        lift = true;
    }
    Ok(Run {
        cap,
        lift,
        hold: read_only && outside && !lift,
        stop_at_cap: c.read && outside,
    })
}

/// Where PostgreSQL's transaction stands after a statement (MySQL says itself).
pub(crate) fn tx_after(before: Tx, c: &sql::Checked, ok: bool) -> Tx {
    use sql::Effect;
    match c.effect {
        // A COMMIT that failed ended it as well; a malformed one did not.
        Effect::Close if ok || c.safe => return Tx::None,
        Effect::Open if ok => return Tx::Open,
        Effect::Recover if ok && before != Tx::None => return Tx::Open,
        _ => {}
    }
    if !ok && before != Tx::None {
        Tx::Aborted
    } else {
        before
    }
}

/// A stop sent at the row cap. It is waited for before the next statement:
/// arriving late, it would stop that one instead.
pub(crate) struct CapStop(tokio::task::JoinHandle<()>);

impl CapStop {
    pub fn send(canceller: &Canceller) -> CapStop {
        let canceller = canceller.clone();
        // In the background, reading on: a cancel is a channel of its own, and
        // an SSH connection whose channel is not read opens no other one.
        CapStop(tokio::spawn(async move {
            canceller.cancel().await.log_warn(
                "db",
                "a statement past the row limit was not stopped: its other rows are read and dropped",
            );
        }))
    }

    pub async fn settle(self) {
        let CapStop(mut sent) = self;
        match tokio::time::timeout(net::OPEN_TIMEOUT, &mut sent).await {
            Ok(done) => {
                done.log_debug("db", "the stop at the row limit did not finish");
            }
            Err(_) => sent.abort(),
        }
    }
}

impl Driver {
    fn kind(&self) -> crate::model::DbKind {
        match self {
            Driver::Pg(_) => crate::model::DbKind::Postgres,
            Driver::My(_) => crate::model::DbKind::Mysql,
            Driver::Redis(_) => crate::model::DbKind::Redis,
        }
    }
}

/// What a connection is spoken to with, and how it stands.
struct Inner {
    driver: Driver,
    mode: sql::Mode,
    tx: Tx,
}

impl Inner {
    /// How the server reads quotes, asked of it.
    async fn learn(&mut self) {
        let setting = match &mut self.driver {
            Driver::Pg(pg) => pg.quote_setting().await,
            Driver::My(my) => my.quote_setting().await,
            // Redis has no quotes to learn: a command is argv, not SQL.
            Driver::Redis(_) => None,
        };
        if let Some(v) = setting {
            self.mode = sql::Mode::parse(self.driver.kind(), &v);
        }
        if let Driver::My(my) = &self.driver {
            if let Some(tx) = my.tx() {
                self.tx = tx;
            }
        }
    }
}

/// One Redis command through the connection (ADR 0098): the state commands are
/// refused before anything is sent, then [`rediscmd::check`] judges the one
/// command the text may hold, and only then does the driver see it. Read-only
/// is the list: `safe` runs, the rest asks — with no server mode behind it,
/// the list is all there is.
async fn run_redis(
    redis: &mut redis::Redis,
    read_only: bool,
    text: &str,
    cap: usize,
    writable: bool,
) -> (Option<String>, AppResult<Outcome>) {
    let upper = rediscmd::upper_argv(text);
    if let Some(name) = rediscmd::state_command(&upper) {
        return (None, Err(AppError::DbRedisState(name)));
    }
    let checked = rediscmd::check(crate::model::DbKind::Redis, text);
    if checked.count > 1 {
        return (None, Err(AppError::DbManyStatements));
    }
    if read_only && !checked.safe && !writable {
        return (None, Err(AppError::DbReadOnly));
    }
    let argv = rediscmd::argv(text);
    if argv.is_empty() {
        // Nothing to send: said as an answer, not a refusal.
        return (
            None,
            Ok(Outcome::failed(
                SqlError {
                    message: "ERR empty command".into(),
                    detail: None,
                    hint: None,
                    code: "ERR".into(),
                    position: None,
                },
                std::time::Instant::now(),
            )),
        );
    }
    let said = (!checked.safe).then(|| checked.audit.clone());
    let out = redis.run(&argv, cap, checked.read).await;
    (said, out)
}

/// One open database connection, tied to the tab it was opened from.
pub struct Conn {
    pub session: String,
    pub read_only: bool,
    pub prod: bool,
    /// The kind it speaks: the recording's tag comes of it (`sql`, `redis`).
    kind: crate::model::DbKind,
    inner: tokio::sync::Mutex<Inner>,
    canceller: Canceller,
    busy: AtomicBool,
}

/// Clears `busy` however the statement ends.
struct Busy<'a>(&'a AtomicBool);
impl Drop for Busy<'_> {
    fn drop(&mut self) {
        self.0.store(false, Ordering::Release);
    }
}

impl Conn {
    pub(crate) async fn open(
        session: String,
        read_only: bool,
        prod: bool,
        driver: Driver,
        canceller: Canceller,
    ) -> Conn {
        let kind = driver.kind();
        let mut inner = Inner {
            mode: sql::Mode::of(kind),
            driver,
            tx: Tx::None,
        };
        inner.learn().await;
        Conn {
            session,
            read_only,
            prod,
            kind,
            inner: tokio::sync::Mutex::new(inner),
            canceller,
            busy: AtomicBool::new(false),
        }
    }

    /// The kind this connection speaks — the recording's tag comes of it.
    pub fn kind(&self) -> crate::model::DbKind {
        self.kind
    }

    fn take(&self) -> AppResult<Busy<'_>> {
        if self.busy.swap(true, Ordering::AcqRel) {
            return Err(AppError::DbBusy);
        }
        Ok(Busy(&self.busy))
    }

    /// Run one statement. `writable` lifts read-only for it alone. With it —
    /// the recording's line, when it changed something or was let to: built
    /// here, not taken from the window.
    pub async fn run(
        &self,
        text: &str,
        cap: usize,
        writable: bool,
    ) -> (Option<String>, AppResult<Outcome>) {
        let _busy = match self.take() {
            Ok(b) => b,
            Err(e) => return (None, Err(e)),
        };
        let mut inner = self.inner.lock().await;
        let kind = inner.driver.kind();
        if let Driver::Redis(redis) = &mut inner.driver {
            return run_redis(redis, self.read_only, text, cap, writable).await;
        }
        let checked = sql::check(kind, inner.mode, text);
        let how = match admit(kind, self.read_only, writable, inner.tx, cap, &checked) {
            Ok(how) => how,
            Err(e) => return (None, Err(e)),
        };
        let said = (!checked.safe).then(|| checked.audit.clone());
        let mut out = match &mut inner.driver {
            Driver::Pg(pg) => pg.run(text, how, &self.canceller).await,
            Driver::My(my) => my.run(text, how, &self.canceller).await,
            Driver::Redis(_) => unreachable!("taken above"),
        };
        if let Ok(o) = &mut out {
            inner.tx = match &inner.driver {
                Driver::Pg(_) => tx_after(inner.tx, &checked, o.error.is_none()),
                Driver::My(my) => my.tx().unwrap_or(inner.tx),
                Driver::Redis(_) => unreachable!("taken above"),
            };
            // A rollback takes a setting back as well.
            let ends = matches!(checked.effect, sql::Effect::Close | sql::Effect::Recover);
            if (checked.remode || ends) && inner.tx != Tx::Aborted {
                inner.learn().await;
            }
            o.read = checked.read;
            o.tx = inner.tx;
            o.backslash_escapes = inner.mode.backslash;
        }
        (said, out)
    }

    /// Apply edits in one transaction: each statement must change exactly one
    /// row, or nothing is applied.
    pub async fn apply(
        &self,
        statements: &[String],
        writable: bool,
    ) -> (Option<String>, AppResult<Applied>) {
        let _busy = match self.take() {
            Ok(b) => b,
            Err(e) => return (None, Err(e)),
        };
        let mut inner = self.inner.lock().await;
        let kind = inner.driver.kind();
        let checked: Vec<sql::Checked> = statements
            .iter()
            .map(|s| match kind {
                crate::model::DbKind::Redis => rediscmd::check(kind, s),
                _ => sql::check(kind, inner.mode, s),
            })
            .collect();
        if let Err(e) = admit_edits(self.read_only, writable, inner.tx, &checked) {
            return (None, Err(e));
        }
        let mut lines: Vec<&str> = Vec::new();
        for c in &checked {
            if !lines.contains(&c.audit.as_str()) {
                lines.push(&c.audit);
            }
        }
        let said = Some(lines.join("; "));
        let out = match &mut inner.driver {
            Driver::Pg(pg) => pg.apply(statements, self.read_only).await,
            Driver::My(my) => my.apply(statements, self.read_only).await,
            // Redis edits (ADR 0099): one command after another, stopping at
            // the first error — no transaction to hold them together.
            Driver::Redis(redis) => Ok(redis_apply(redis, statements).await),
        };
        (said, out)
    }

    /// Stop the statement running now (nothing — when none is).
    pub async fn cancel(&self) -> AppResult<()> {
        if !self.busy.load(Ordering::Acquire) {
            return Ok(());
        }
        self.canceller.cancel().await
    }

    /// One typed round of the app's own over a Redis connection (ADR 0099):
    /// under the busy flag, the second refused, on the same locked driver a
    /// statement runs on. Reads alone; a write goes through `run`/`apply`.
    pub async fn redis_round<T>(
        &self,
        work: impl for<'a> FnOnce(
            &'a mut redis::Redis,
        ) -> futures_util::future::BoxFuture<'a, Result<T, AppError>>,
    ) -> AppResult<T> {
        let _busy = self.take()?;
        let mut inner = self.inner.lock().await;
        match &mut inner.driver {
            Driver::Redis(r) => work(r).await,
            _ => Err(AppError::DbClosed),
        }
    }

    pub fn is_busy(&self) -> bool {
        self.busy.load(Ordering::Acquire)
    }
}

/// Whether edits may be applied: only UPDATEs and DELETEs, each alone, outside
/// a transaction of the user's — its COMMIT would be theirs.
pub(crate) fn admit_edits(
    read_only: bool,
    writable: bool,
    tx: Tx,
    checked: &[sql::Checked],
) -> AppResult<()> {
    if checked.is_empty() || checked.len() > MAX_ROWS || !checked.iter().all(|c| c.edit) {
        return Err(AppError::DbNotAnEdit);
    }
    if read_only && !writable {
        return Err(AppError::DbReadOnly);
    }
    if tx != Tx::None {
        return Err(AppError::DbTxOpen);
    }
    Ok(())
}

/// Apply Redis edits (ADR 0099): the commands run one after another, the first
/// error stops the rest. An integer answer counts what its command did; the
/// forms of these commands are judged before they ever get here (`admit_edits`).
async fn redis_apply(redis: &mut redis::Redis, statements: &[String]) -> Applied {
    let mut changed = Vec::new();
    for (i, text) in statements.iter().enumerate() {
        let argv = rediscmd::argv(text);
        match redis.typed(&argv).await {
            Err(_) => {
                return Applied {
                    changed,
                    failure: Some(ApplyFailure {
                        statement: Some(i as u32 + 1),
                        changed: None,
                        error: None,
                    }),
                }
            }
            Ok(redis::Value::Int(n)) => changed.push(n as u64),
            Ok(redis::Value::Simple(_)) => changed.push(1),
            Ok(redis::Value::Error(text)) => {
                return Applied {
                    changed,
                    failure: Some(ApplyFailure {
                        statement: Some(i as u32 + 1),
                        changed: None,
                        error: Some(redis::refused(&text)),
                    }),
                }
            }
            Ok(_) => {
                return Applied {
                    changed,
                    failure: Some(ApplyFailure {
                        statement: Some(i as u32 + 1),
                        changed: Some(0),
                        error: None,
                    }),
                }
            }
        }
    }
    Applied {
        changed,
        failure: None,
    }
}

/// A connection let go of with a statement running: the server is told to stop
/// it, or it would run on — and hold the tab's SSH connection — until its end.
pub fn let_go(conn: Arc<Conn>) {
    if conn.is_busy() {
        tauri::async_runtime::spawn(async move {
            conn.cancel().await.log_warn(
                "db",
                "a closed connection's statement was not stopped: it runs to its end on the server",
            );
        });
    }
}

/// The open connections, by id, each with the tab it dies with.
#[derive(Default)]
pub struct Dbs {
    inner: Mutex<HashMap<String, Arc<Conn>>>,
}

impl Dbs {
    pub fn insert(&self, id: String, conn: Arc<Conn>) {
        self.inner.locked().insert(id, conn);
    }

    pub fn get(&self, id: &str) -> AppResult<Arc<Conn>> {
        self.inner
            .locked()
            .get(id)
            .cloned()
            .ok_or(AppError::DbClosed)
    }

    pub fn remove(&self, id: &str) -> Option<Arc<Conn>> {
        self.inner.locked().remove(id)
    }

    /// Take every connection of a tab out (it closed): for [`let_go`].
    pub fn close_session(&self, session: &str) -> Vec<Arc<Conn>> {
        let mut map = self.inner.locked();
        let ids: Vec<String> = map
            .iter()
            .filter(|(_, c)| c.session == session)
            .map(|(id, _)| id.clone())
            .collect();
        ids.iter().filter_map(|id| map.remove(id)).collect()
    }

    #[cfg(test)]
    pub fn len(&self) -> usize {
        self.inner.locked().len()
    }
}

/// A profile as the window or an archive gave it, checked: an id, an address
/// and a user on one line each — they reach a keychain account, an SSH channel,
/// a login, and the argv of the user's own client, where a leading `-` would be
/// an option. A Redis profile's `database` is a logical database's number:
/// digits alone.
pub fn check_profile(p: &crate::model::DbProfile) -> AppResult<()> {
    let one_line = |s: &str| !s.contains(['\n', '\r', '\0']);
    let value = |s: &str| one_line(s) && !s.trim_start().starts_with('-');
    let host = p.host.trim();
    let database_ok = match p.kind {
        crate::model::DbKind::Redis => {
            !p.database.is_empty() && p.database.chars().all(|c| c.is_ascii_digit())
        }
        _ => true,
    };
    let ok = !p.id.is_empty()
        && p.id.len() <= 64
        && p.id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
        && !host.is_empty()
        && p.host.len() <= 1024
        && value(&p.host)
        && (host.starts_with('/') || !host.contains(char::is_whitespace))
        && p.port > 0
        && !p.user.trim().is_empty()
        && p.user.len() <= 256
        && value(&p.user)
        && p.database.len() <= 256
        && value(&p.database)
        && database_ok
        && p.name.len() <= 200
        && one_line(&p.name)
        && p.container.as_deref().is_none_or(|c| {
            c.len() <= 256
                && c.starts_with(|f: char| f.is_ascii_alphanumeric())
                && c.chars()
                    .all(|x| x.is_ascii_alphanumeric() || matches!(x, '_' | '.' | '-'))
        });
    if ok {
        Ok(())
    } else {
        Err(AppError::DbBadProfile)
    }
}

/// The same place and login: all a saved password was typed for.
pub fn same_endpoint(a: &crate::model::DbProfile, b: &crate::model::DbProfile) -> bool {
    a.kind == b.kind && a.host.trim() == b.host.trim() && a.port == b.port && a.user == b.user
}

/// The profiles to keep: the window's list, each checked, with "password saved"
/// as the backend knows it (the window cannot claim one, and it does not follow
/// a changed address or user); and the ids whose passwords go — of those that
/// left and those that moved.
pub fn merge_profiles(
    old: &[crate::model::DbProfile],
    new: Vec<crate::model::DbProfile>,
) -> AppResult<(Vec<crate::model::DbProfile>, Vec<String>)> {
    let mut seen = std::collections::HashSet::new();
    let mut out = Vec::with_capacity(new.len());
    let mut forget = Vec::new();
    for mut p in new {
        check_profile(&p)?;
        if !seen.insert(p.id.clone()) {
            return Err(format!("a database profile twice: {}", p.id).into());
        }
        let was = old.iter().find(|o| o.id == p.id);
        let same = was.is_some_and(|o| same_endpoint(o, &p));
        p.has_saved_password = same && was.is_some_and(|o| o.has_saved_password);
        if was.is_some() && !same {
            forget.push(p.id.clone());
        }
        out.push(p);
    }
    forget.extend(
        old.iter()
            .filter(|o| !seen.contains(&o.id))
            .map(|o| o.id.clone()),
    );
    Ok((out, forget))
}

/// A catalog about to be written by an import: "password saved" only where this
/// computer saved it, for that very place and login.
pub fn keep_password_flags(
    current: &[crate::model::ServerProfile],
    incoming: &mut [crate::model::ServerProfile],
) {
    for server in incoming {
        let here = current.iter().find(|s| s.id == server.id);
        for d in &mut server.databases {
            d.has_saved_password = here
                .and_then(|s| s.databases.iter().find(|o| o.id == d.id))
                .is_some_and(|o| o.has_saved_password && same_endpoint(o, d));
        }
    }
}

/// A line for the recording as one line, and short: a table's quoted name may
/// hold a line break.
pub fn audit_line(said: &str) -> String {
    let flat: String = said
        .chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .take(200)
        .collect();
    flat.trim().to_string()
}

/// The text a database answered with, cut to what a statement may hold in a
/// cell — shared by both drivers.
pub(crate) fn text_of(bytes: &[u8]) -> std::borrow::Cow<'_, str> {
    match std::str::from_utf8(bytes) {
        Ok(s) => std::borrow::Cow::Borrowed(s),
        Err(_) => {
            // Not text: shown as hex, the way the clients print bytea and BLOBs.
            let mut out = String::with_capacity(2 + bytes.len().min(MAX_CELL) * 2);
            out.push_str("0x");
            for b in bytes.iter().take(MAX_CELL / 2) {
                out.push_str(&format!("{b:02x}"));
            }
            std::borrow::Cow::Owned(out)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::DbKind;
    use std::borrow::Cow;

    #[test]
    fn a_prod_database_opens_read_only_whatever_its_profile_says() {
        assert!(opens_read_only(true, false));
        assert!(opens_read_only(true, true));
        assert!(opens_read_only(false, true));
        assert!(!opens_read_only(false, false));
    }

    #[test]
    fn the_row_cap_is_never_none_and_never_over_the_most() {
        assert_eq!(row_cap(0), 1);
        assert_eq!(row_cap(500), 500);
        assert_eq!(row_cap(u32::MAX), MAX_ROWS);
    }

    #[test]
    fn rows_stop_at_the_cap_and_a_long_cell_is_cut_and_named() {
        let mut rows = Rows::new(2);
        assert!(rows.push([Some(Cow::Borrowed("a")), None]));
        let long = "ж".repeat(MAX_CELL); // two bytes a char: the cut lands mid-char
        assert!(rows.push([Some(Cow::Owned(long)), Some(Cow::Borrowed("b"))]));
        assert!(!rows.push([Some(Cow::Borrowed("c")), None]));
        assert!(rows.truncated);
        assert_eq!(rows.rows.len(), 2);
        assert_eq!(rows.rows[0][1], None);
        assert_eq!(rows.cut, vec![[1, 0]]);
        let cut = rows.rows[1][0].as_ref().expect("cut cell");
        assert!(cut.len() <= MAX_CELL && cut.chars().all(|c| c == 'ж'));
    }

    #[test]
    fn bytes_that_are_not_text_are_shown_as_hex() {
        assert_eq!(text_of(b"abc"), "abc");
        assert_eq!(text_of(&[0xff, 0x00, 0x10]), "0xff0010");
    }

    fn profile(id: &str, saved: bool) -> crate::model::DbProfile {
        crate::model::DbProfile {
            id: id.into(),
            name: "billing".into(),
            kind: DbKind::Postgres,
            host: "127.0.0.1".into(),
            port: 5432,
            database: "billing".into(),
            user: "app".into(),
            has_saved_password: saved,
            read_only: false,
            container: None,
        }
    }

    #[test]
    fn the_window_cannot_claim_a_saved_password_and_a_profile_that_left_is_named() {
        let old = vec![profile("a", true), profile("b", false), profile("c", true)];
        let (kept, gone) = merge_profiles(
            &old,
            vec![profile("a", false), profile("b", true), profile("d", true)],
        )
        .expect("valid");
        let saved: Vec<bool> = kept.iter().map(|p| p.has_saved_password).collect();
        assert_eq!(saved, vec![true, false, false]);
        assert_eq!(gone, vec!["c".to_string()]);
        assert!(merge_profiles(&old, vec![profile("a", false), profile("a", false)]).is_err());
    }

    #[test]
    fn a_profile_holds_one_line_per_field_and_a_plain_id() {
        assert!(check_profile(&profile("db-1_x", false)).is_ok());
        for bad in [
            crate::model::DbProfile {
                id: "a::b".into(),
                ..profile("a", false)
            },
            crate::model::DbProfile {
                host: "h\nx".into(),
                ..profile("a", false)
            },
            crate::model::DbProfile {
                user: " ".into(),
                ..profile("a", false)
            },
            crate::model::DbProfile {
                port: 0,
                ..profile("a", false)
            },
            crate::model::DbProfile {
                container: Some("c\r".into()),
                ..profile("a", false)
            },
        ] {
            assert!(check_profile(&bad).is_err(), "{bad:?}");
        }
    }

    #[test]
    fn an_audit_line_is_one_short_line() {
        assert_eq!(audit_line("UPDATE\ninvoices"), "UPDATE invoices");
        assert_eq!(audit_line(&"x".repeat(500)).len(), 200);
    }

    #[test]
    fn a_saved_password_never_follows_a_changed_place_or_user() {
        type Change = fn(&mut crate::model::DbProfile);
        let changes: [Change; 4] = [
            |p| p.host = "10.0.0.9".into(),
            |p| p.port = 6432,
            |p| p.user = "admin".into(),
            |p| p.kind = DbKind::Mysql,
        ];
        for change in changes {
            let mut moved = profile("a", true);
            change(&mut moved);
            let (kept, forget) =
                merge_profiles(&[profile("a", true)], vec![moved.clone()]).expect("valid");
            assert!(!kept[0].has_saved_password);
            assert_eq!(forget, vec!["a".to_string()]);

            let mut mine: crate::model::ServerProfile = serde_json::from_value(serde_json::json!({
                "id": "s", "alias": "s", "host": "example.com", "port": 22, "username": "root"
            }))
            .expect("a server");
            mine.databases = vec![profile("a", true)];
            let mut theirs = mine.clone();
            theirs.databases = vec![moved];
            let mut incoming = [theirs];
            keep_password_flags(&[mine.clone()], &mut incoming);
            assert!(!incoming[0].databases[0].has_saved_password);
            let mut same = [mine.clone()];
            keep_password_flags(&[mine], &mut same);
            assert!(same[0].databases[0].has_saved_password);
            let mut stranger = [same[0].clone()];
            keep_password_flags(&[], &mut stranger);
            assert!(!stranger[0].databases[0].has_saved_password);
        }
        let mut renamed = profile("a", false);
        renamed.name = "prod billing".into();
        let (kept, forget) = merge_profiles(&[profile("a", true)], vec![renamed]).expect("valid");
        assert!(kept[0].has_saved_password && forget.is_empty());
    }

    #[test]
    fn nothing_of_a_profile_can_be_an_option_of_the_users_client() {
        type Change = fn(&mut crate::model::DbProfile);
        let changes: [Change; 6] = [
            |p| p.host = "--defaults-file=/tmp/x".into(),
            |p| p.host = "db host".into(),
            |p| p.user = "-c".into(),
            |p| p.database = "--init-command=DROP DATABASE x".into(),
            |p| p.container = Some("--privileged".into()),
            |p| p.container = Some("db;id".into()),
        ];
        for change in changes {
            let mut p = profile("a", false);
            change(&mut p);
            assert!(check_profile(&p).is_err(), "{p:?}");
        }
    }

    fn judged(kind: DbKind, text: &str) -> sql::Checked {
        sql::check(kind, sql::Mode::of(kind), text)
    }

    #[test]
    fn read_only_is_held_by_the_backend_whatever_the_window_asked() {
        let pg = DbKind::Postgres;
        let go = |text: &str, writable: bool, tx: Tx| {
            admit(pg, true, writable, tx, 10, &judged(pg, text))
        };
        assert!(matches!(
            go("DELETE FROM t", false, Tx::None),
            Err(AppError::DbReadOnly)
        ));
        assert!(matches!(
            go("SET default_transaction_read_only = off", true, Tx::None),
            Err(AppError::DbLiftScope)
        ));
        assert!(matches!(
            go("DELETE FROM t", true, Tx::Open),
            Err(AppError::DbTxOpen)
        ));
        assert!(matches!(
            go("SELECT 1; DELETE FROM t", true, Tx::None),
            Err(AppError::DbManyStatements)
        ));
        let lifted = go("DELETE FROM t", true, Tx::None).expect("agreed to");
        assert!(lifted.lift && !lifted.hold && !lifted.stop_at_cap);
        // Agreeing lifts nothing for a statement that does not need it: a
        // transaction never begins with the lock off.
        let begin = go("BEGIN", true, Tx::None).expect("safe");
        assert!(!begin.lift && begin.hold);
        let two = judged(DbKind::Mysql, "SELECT 1; DROP TABLE t");
        assert!(matches!(
            admit(DbKind::Mysql, false, true, Tx::None, 10, &two),
            Err(AppError::DbManyStatements)
        ));
    }

    /// A Redis connection over the fake server, for the tests of what the
    /// backend holds on its own. `NotOpened` prints nothing, by design.
    fn redis_over<T>(
        reply: impl Fn(&[String]) -> Vec<u8> + Send + Sync + 'static,
        read_only: bool,
        body: impl FnOnce(Conn, Arc<Mutex<Vec<String>>>) -> futures_util::future::BoxFuture<'static, T>,
    ) -> T {
        let (target, profile, asked) = fake::redis(fake::redis_reply(reply));
        // Connect, open and the body share one runtime turn: the fake server
        // is a task of it, and a fresh runtime per call would drop it.
        fake::block_on(async move {
            let opened = match redis::connect(&target, &profile, None).await {
                Ok(o) => o,
                Err(_) => panic!("the fake server did not connect"),
            };
            let conn = Conn::open(
                "sid".into(),
                read_only,
                false,
                Driver::Redis(opened.redis),
                Canceller::Redis,
            )
            .await;
            body(conn, asked).await
        })
    }

    #[test]
    fn read_only_is_a_list_of_commands_for_redis_whatever_the_window_asked() {
        redis_over(
            |argv: &[String]| match argv.first().map(String::as_str) {
                Some("GET") => b"$2\r\nhi\r\n".to_vec(),
                _ => b"+OK\r\n".to_vec(),
            },
            true,
            |conn, asked| {
                Box::pin(async move {
                    let heard = || asked.lock().expect("asked").clone();
                    let before = heard();
                    // A change on a read-only connection asks first; nothing reaches the server.
                    assert!(matches!(
                        conn.run("SET k v", 10, false).await.1,
                        Err(AppError::DbReadOnly)
                    ));
                    assert_eq!(heard(), before, "the server heard a refused command");
                    // The list holds, the server has no mode: an unknown command asks too.
                    assert!(matches!(
                        conn.run("JSON.GET k", 10, false).await.1,
                        Err(AppError::DbReadOnly)
                    ));
                    // A reading command runs as it is.
                    let got = conn.run("GET k", 10, false).await.1.expect("ran");
                    assert_eq!(got.rows[0][0].as_deref(), Some("hi"));
                    assert!(heard().contains(&"GET k".to_string()));
                    // Agreed to, a change runs — once, and the answer says what it changed.
                    let (said, done) = conn.run("SET k v", 10, true).await;
                    assert_eq!(done.expect("ran").affected, Some(1));
                    assert_eq!(said.as_deref(), Some("SET k"));
                    assert!(heard().contains(&"SET k v".to_string()));
                    // One command at a time, whatever the window makes of the text.
                    assert!(matches!(
                        conn.run("GET a\nGET b", 10, true).await.1,
                        Err(AppError::DbManyStatements)
                    ));
                })
            },
        )
    }

    /// ADR 0098: the ten commands that change the connection's own state never
    /// run — consent is not asked for them — and no command reaches the driver
    /// without `rediscmd::check` judging it first.
    #[test]
    fn a_redis_command_is_one_and_the_connection_state_is_ours_to_keep() {
        redis_over(
            |_: &[String]| b"+OK\r\n".to_vec(),
            false,
            |conn, asked| {
                Box::pin(async move {
                    for name in [
                        "MULTI",
                        "EXEC",
                        "DISCARD",
                        "WATCH",
                        "UNWATCH",
                        "HELLO",
                        "RESET",
                        "SUBSCRIBE",
                        "PSUBSCRIBE",
                        "SSUBSCRIBE",
                    ] {
                        for writable in [false, true] {
                            let refused = conn.run(&format!("{name} k"), 10, writable).await.1;
                            assert!(
                                matches!(&refused, Err(AppError::DbRedisState(what)) if what == name),
                                "{name} (writable={writable}): {refused:?}"
                            );
                        }
                    }
                    assert!(
                        !asked.lock().expect("asked").iter().any(|l| l != "PING"
                            && l != "CLIENT SETNAME vterm"
                            && l != "INFO server"),
                        "a state command reached the server"
                    );
                })
            },
        );
        // And the judgement stands before the driver, in this file's own source.
        let src = std::fs::read_to_string(
            std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src/db/mod.rs"),
        )
        .expect("the module's source");
        let body = production(&src);
        let from = body.find("async fn run_redis").expect("run_redis");
        let body = &body[from..];
        let checked = body.find("rediscmd::check").expect("the check");
        let run = body.find(".run(").expect("the driver's run");
        assert!(
            checked < run,
            "a command reaches the driver before it is judged"
        );
    }

    #[test]
    fn only_a_read_outside_a_transaction_is_stopped_at_the_row_cap() {
        let pg = DbKind::Postgres;
        let stops = |text: &str, tx: Tx| {
            admit(pg, false, false, tx, 10, &judged(pg, text))
                .expect("a connection that writes")
                .stop_at_cap
        };
        assert!(stops("SELECT * FROM t", Tx::None));
        assert!(!stops("SELECT * FROM t", Tx::Open));
        assert!(!stops("UPDATE t SET a = 1 RETURNING *", Tx::None));
    }

    #[test]
    fn edits_are_updates_and_deletes_outside_the_users_transaction() {
        let one = |text: &str| vec![judged(DbKind::Postgres, text)];
        let edit = one("UPDATE t SET a = '1' WHERE id = '1'");
        assert!(admit_edits(false, false, Tx::None, &edit).is_ok());
        assert!(matches!(
            admit_edits(true, false, Tx::None, &edit),
            Err(AppError::DbReadOnly)
        ));
        assert!(matches!(
            admit_edits(false, false, Tx::Open, &edit),
            Err(AppError::DbTxOpen)
        ));
        assert!(matches!(
            admit_edits(false, false, Tx::None, &[]),
            Err(AppError::DbNotAnEdit)
        ));
        assert!(matches!(
            admit_edits(true, true, Tx::None, &one("DROP TABLE t")),
            Err(AppError::DbNotAnEdit)
        ));
    }

    #[test]
    fn a_transaction_is_known_through_savepoints_and_errors() {
        let after =
            |tx: Tx, text: &str, ok: bool| tx_after(tx, &judged(DbKind::Postgres, text), ok);
        assert_eq!(after(Tx::None, "BEGIN", true), Tx::Open);
        assert_eq!(after(Tx::Open, "SAVEPOINT a", true), Tx::Open);
        assert_eq!(after(Tx::Open, "SELECT broken", false), Tx::Aborted);
        assert_eq!(after(Tx::Aborted, "ROLLBACK TO a", true), Tx::Open);
        assert_eq!(after(Tx::Open, "COMMIT", false), Tx::None);
        assert_eq!(after(Tx::Open, "COMMIT garbage", false), Tx::Aborted);
        assert_eq!(after(Tx::None, "SELECT broken", false), Tx::None);
    }

    /// The code of a source: comments out, strings whole, test modules out.
    fn production(src: &str) -> String {
        let s: Vec<char> = src.chars().collect();
        let mut out = String::new();
        let mut i = 0;
        while i < s.len() {
            match (s[i], s.get(i + 1).copied()) {
                ('/', Some('/')) => {
                    while i < s.len() && s[i] != '\n' {
                        i += 1;
                    }
                }
                ('"', _) => {
                    let from = i;
                    i += 1;
                    while i < s.len() && s[i] != '"' {
                        i += if s[i] == '\\' { 2 } else { 1 };
                    }
                    i = (i + 1).min(s.len());
                    out.extend(&s[from..i]);
                }
                // A char that is a quote opens no string; a lifetime is left as it is.
                ('\'', Some(c)) if c != '\\' && s.get(i + 2) == Some(&'\'') => {
                    out.extend(&s[i..i + 3]);
                    i += 3;
                }
                ('\'', Some('\\')) if s.get(i + 3) == Some(&'\'') => {
                    out.extend(&s[i..i + 4]);
                    i += 4;
                }
                (c, _) => {
                    out.push(c);
                    i += 1;
                }
            }
        }
        // Each module, not all that follows the first: production may stand below one.
        while let Some(at) = out
            .find("\n#[cfg(test)]\nmod ")
            .or_else(|| out.find("\n#[cfg(test)]\npub(crate) mod "))
        {
            let Some(end) = out[at..].find("\n}") else {
                break;
            };
            out.replace_range(at..at + end + 2, "");
        }
        out
    }

    /// From the bracket at `open` to its pair: what is between, cut at top-level commas.
    fn args_at(code: &str, open: usize) -> Vec<String> {
        let mut depth = 0;
        let mut quoted = false;
        let mut escaped = false;
        let mut out = Vec::new();
        let mut arg = String::new();
        for c in code[open..].chars() {
            if quoted {
                arg.push(c);
                quoted = escaped || c != '"';
                escaped = !escaped && c == '\\';
                continue;
            }
            match c {
                '"' => quoted = true,
                '(' | '[' | '{' => {
                    depth += 1;
                    if depth == 1 {
                        continue;
                    }
                }
                ')' | ']' | '}' => {
                    depth -= 1;
                    if depth == 0 {
                        break;
                    }
                }
                ',' if depth == 1 => {
                    out.push(std::mem::take(&mut arg));
                    continue;
                }
                _ => {}
            }
            arg.push(c);
        }
        out.push(arg);
        out.iter()
            .map(|a| a.split_whitespace().collect::<Vec<_>>().join(" "))
            .filter(|a| !a.is_empty())
            .collect()
    }

    /// All an event of this module may carry: ids, counts, the user's own
    /// address, a code through its one sanitiser. A list of what may be, not of
    /// what may not: a list of bad names let `{e}` through as `{why}`.
    const FIELDS: &[&str] = &[
        "source = \"db\"",
        "code = \"db-connect-failed\"",
        "code = \"db-stream-closed\"",
        "code = %code(&e)",
        "code = %sql_error(&e).code",
        "server_code = %refused.code",
        "refused = %marker(refused)",
        "failed = %failed_code(o)",
        "outcome = %apply_outcome(&out)",
        "reason = %why.kind()",
        "sid = %session_id",
        "conn = %conn_id",
        "kind = kind_name(profile.kind)",
        "addr = %target.addr.label()",
        "database = %profile.database",
        "read_only",
        "ms = started.elapsed().as_millis() as u64",
        "ms = o.elapsed_ms",
        "prod = conn.prod",
        "lifted = conn.read_only",
        "rows = o.rows.len()",
        "affected = o.affected.unwrap_or(0)",
        "truncated = o.truncated",
        "count = statements.len()",
    ];

    /// The only results whose error may be written as it prints, each by the
    /// expression that makes it: this computer's keychain, files and sockets,
    /// and a cancel, whose error is a code.
    const SWALLOWED: &[(&str, &str)] = &[
        ("db/mod.rs", "canceller.cancel().await"),
        ("db/mod.rs", "conn.cancel().await"),
        ("db/mod.rs", "done"),
        ("db/net.rs", "s.set_nodelay(true)"),
        ("db/relay.rs", "sock.set_nodelay(true)"),
        ("db/relay.rs", "std::fs::remove_file(&path)"),
        (
            "db/relay.rs",
            "tokio::io::copy_bidirectional(&mut sock, &mut upstream).await",
        ),
        (
            "commands/db.rs",
            "secrets::delete_db_password(&secrets::db_scope(None, &id))",
        ),
        (
            "commands/db.rs",
            "secrets::delete_db_password(&secrets::db_scope(Some(&id), &db_id))",
        ),
        ("commands/db.rs", "secrets::delete_db_password(&scope)"),
        (
            "commands/db.rs",
            "mark_saved(&state, place.as_deref(), &db_id, false)",
        ),
        ("commands/db.rs", "saved"),
    ];

    /// The drivers' refusals: none carries text — the database's words reach
    /// the window as an answer (`SqlError`), never as a command's refusal,
    /// which `call()` writes to the diagnostics.
    const REFUSALS: &[&str] = &["DbAuthRejected", "DbClosed", "DbCancelFailed"];

    fn offences(file: &str, src: &str) -> Vec<String> {
        let code = production(src);
        let mut found = Vec::new();
        let boundary =
            |at: usize| !code[..at].ends_with(|c: char| c.is_ascii_alphanumeric() || c == '_');
        for name in ["trace", "debug", "info", "warn", "error", "event"] {
            let call = format!("{name}!(");
            for (at, _) in code.match_indices(&call).filter(|(at, _)| boundary(*at)) {
                for arg in args_at(&code, at + call.len() - 1) {
                    let literal = arg.starts_with('"') && arg.ends_with('"');
                    if literal && !arg.contains('{') {
                        continue;
                    }
                    if !FIELDS.contains(&arg.as_str()) {
                        found.push(format!("{file}: an event carries `{arg}`"));
                    }
                }
            }
        }
        for call in [".log_warn(", ".log_debug(", ".log_unheard("] {
            for (at, _) in code.match_indices(call) {
                // The statement the method hangs on, back to where it begins.
                let mut depth = 0;
                let mut from = 0;
                for (i, c) in code[..at].char_indices().rev() {
                    match c {
                        ')' | ']' => depth += 1,
                        '(' | '[' if depth > 0 => depth -= 1,
                        '(' | '[' | ';' | '{' | '}' | '=' | ',' | '>' if depth == 0 => {
                            from = i + 1;
                            break;
                        }
                        _ => {}
                    }
                }
                let on = code[from..at]
                    .split_whitespace()
                    .collect::<Vec<_>>()
                    .join(" ");
                let on = on.replace(" .", ".");
                if !SWALLOWED.contains(&(file, on.as_str())) {
                    found.push(format!("{file}: writes the error of `{on}` as it prints"));
                }
            }
        }
        for other in ["Logged::", "diag::shown", "diag::submit"] {
            if code.contains(other) {
                found.push(format!("{file}: writes through `{other}`"));
            }
        }
        let driver =
            file.ends_with("/pg.rs") || file.ends_with("/my.rs") || file.ends_with("/redis.rs");
        if !driver {
            // A driver's error is turned into a code or an answer where it is
            // made; outside, only the canceller's token is known of a driver.
            let known = code.replace("tokio_postgres::CancelToken", "");
            for crate_name in ["tokio_postgres::", "mysql_async::"] {
                if known.contains(crate_name) {
                    found.push(format!("{file}: handles `{crate_name}` itself"));
                }
            }
            for field in [".message", ".detail", ".hint"] {
                for (at, _) in code.match_indices(field) {
                    let next = code[at + field.len()..].chars().next().unwrap_or(' ');
                    if !next.is_ascii_alphanumeric() && next != '_' {
                        found.push(format!("{file}: handles the database's `{field}`"));
                    }
                }
            }
        }
        if driver {
            for (at, m) in code.match_indices("AppError::") {
                let rest = &code[at + m.len()..];
                let name: String = rest.chars().take_while(|c| c.is_alphanumeric()).collect();
                if !REFUSALS.contains(&name.as_str()) {
                    found.push(format!("{file}: refuses with `AppError::{name}`"));
                } else if name == "DbCancelFailed" {
                    let what = args_at(&code, at + m.len() + name.len()).join(", ");
                    if !["code(&e)", "sql_error(&e).code", "e.code()"].contains(&what.as_str()) {
                        found.push(format!("{file}: a cancel fails with `{what}`"));
                    }
                }
            }
            for (at, m) in code.match_indices("format!(") {
                let end = code[at + m.len()..]
                    .find(';')
                    .map_or(code.len(), |e| at + m.len() + e);
                let tail = code[at..end].split_whitespace().collect::<String>();
                if tail.contains(").into()") {
                    found.push(format!("{file}: refuses with a formatted text"));
                }
            }
        }
        found
    }

    /// INVARIANTS: SQL, rows and the database's words never reach the
    /// diagnostics. Every file of the module, every way of writing from it.
    #[test]
    fn sql_and_results_never_reach_the_diagnostics() {
        for (file, planted) in [
            ("db/mod.rs", "fn f() { tracing::warn!(source = \"db\", \"failed: {why}\"); }"),
            ("db/mod.rs", "fn f() { tracing::warn!(source = \"db\", reason = %renamed, \"no\"); }"),
            ("db/mod.rs", "fn f() { warn!(source = \"db\", query = %sql, \"ran\"); }"),
            ("db/mod.rs", "fn f() { tracing::info!(source = \"db\", \"got {}\", row); }"),
            ("db/my.rs", "fn f() { let x = 1; conn.disconnect().await.log_debug(\"db\", \"no\"); }"),
            ("db/pg.rs", "fn f() -> AppError { AppError::Message(words) }"),
            ("db/pg.rs", "fn f() -> AppError { AppError::DbCancelFailed(e.to_string()) }"),
            ("db/pg.rs", "fn f() -> AppResult<()> { Err(format!(\"{e}\").into()) }"),
            ("db/mod.rs", "fn f() { let words = tokio_postgres::Error::to_string(&e); }"),
            ("commands/db.rs", "fn f() -> AppError { AppError::Message(refused.message) }"),
            ("db/net.rs", "#[cfg(test)]\nmod tests {\n    fn t() {}\n}\nfn below() { tracing::debug!(source = \"db\", \"{text}\"); }"),
            ("db/redis.rs", "fn f() { tracing::warn!(source = \"db\", \"reply: {line}\"); }"),
            ("db/redis.rs", "fn f() -> AppError { AppError::Message(answer) }"),
            ("db/rediscmd.rs", "fn f() { tracing::info!(source = \"db\", key = %name, \"asked\"); }"),
        ] {
            assert!(!offences(file, planted).is_empty(), "not caught: {planted}");
        }
        let fine =
            "fn f() { tracing::info!(source = \"db\", conn = %conn_id, \"closed, (fine)\"); }";
        assert_eq!(offences("db/mod.rs", fine), Vec::<String>::new());

        // The module's files as they are on disk: a new one is read too.
        let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
        let mut files = vec!["commands/db.rs".to_string()];
        for entry in std::fs::read_dir(root.join("db")).expect("the module's folder") {
            let name = entry
                .expect("an entry")
                .file_name()
                .to_string_lossy()
                .into_owned();
            files.push(format!("db/{name}"));
        }
        assert!(files.len() >= 7);
        let mut found = Vec::new();
        for file in files {
            let src = std::fs::read_to_string(root.join(&file)).expect("a source");
            found.extend(offences(&file, &src));
        }
        assert_eq!(found, Vec::<String>::new(), "{found:#?}");
    }

    #[test]
    fn a_tab_takes_its_connections_with_it() {
        let dbs = Dbs::default();
        assert!(matches!(dbs.get("x"), Err(AppError::DbClosed)));
        assert!(dbs.close_session("s").is_empty());
        assert_eq!(dbs.len(), 0);
    }
}

/// Against real databases behind a real sshd (`e2e/docker-compose.db.yml`):
/// what the drivers ask of a server is what these hold, not a model of it.
#[cfg(test)]
mod live_db {
    use super::net::{Addr, Io, Target, Tunnel, Via};
    use super::*;
    use crate::model::{DbKind, DbProfile};
    use futures_util::future::BoxFuture;
    use russh::client;
    use zeroize::Zeroizing;

    struct AcceptAnyKey;

    impl Driver {
        /// Past the policy: what the server itself refuses.
        async fn raw_write(&mut self, text: &str) -> Result<(), String> {
            match self {
                Driver::Pg(pg) => pg.raw_write(text).await,
                Driver::My(my) => my.raw_write(text).await,
                // Redis has no policy to bypass: read-only is the command list.
                Driver::Redis(_) => Err("Redis has no server-side read-only".into()),
            }
        }
    }

    impl client::Handler for AcceptAnyKey {
        type Error = russh::Error;
        // Throwaway local container; its host key is regenerated on every `up`.
        async fn check_server_key(
            &mut self,
            _key: &russh::keys::PublicKeyOrCertificate,
        ) -> Result<bool, Self::Error> {
            Ok(true)
        }
    }

    struct TestTunnel(client::Handle<AcceptAnyKey>);

    impl Tunnel for TestTunnel {
        fn tcp<'a>(&'a self, host: &'a str, port: u16) -> BoxFuture<'a, AppResult<Io>> {
            Box::pin(async move {
                let ch = self
                    .0
                    .channel_open_direct_tcpip(host, u32::from(port), "127.0.0.1", 0)
                    .await
                    .map_err(|e| AppError::DbTunnelRefused(e.to_string()))?;
                Ok(Box::new(ch.into_stream()) as Io)
            })
        }
        fn unix<'a>(&'a self, path: &'a str) -> BoxFuture<'a, AppResult<Io>> {
            Box::pin(async move {
                let ch = self
                    .0
                    .channel_open_direct_streamlocal(path)
                    .await
                    .map_err(|e| AppError::DbTunnelRefused(e.to_string()))?;
                Ok(Box::new(ch.into_stream()) as Io)
            })
        }
    }

    /// The stand's database password, as its compose file sets it: the secret
    /// lives in the stand alone, not as a literal of the tests (CodeQL
    /// rust/hard-coded-cryptographic-value, #500–#520). One for its three
    /// databases — the tests pass it to each.
    fn stand_password() -> &'static str {
        static PASSWORD: std::sync::OnceLock<String> = std::sync::OnceLock::new();
        PASSWORD.get_or_init(|| {
            let compose = std::fs::read_to_string(concat!(
                env!("CARGO_MANIFEST_DIR"),
                "/../e2e/docker-compose.db.yml"
            ))
            .expect("the stand's compose file");
            let set = |name: &str| {
                compose
                    .lines()
                    .find_map(|l| {
                        let value = l.trim().strip_prefix("- ")?.strip_prefix(name)?;
                        value.strip_prefix('=').map(str::to_owned)
                    })
                    .unwrap_or_else(|| panic!("the stand sets {name}"))
            };
            let password = set("POSTGRES_PASSWORD");
            for other in ["MYSQL_PASSWORD", "MARIADB_PASSWORD", "REDIS_PASSWORD"] {
                assert_eq!(
                    set(other),
                    password,
                    "one password for the stand's databases"
                );
            }
            password
        })
    }

    async fn ssh() -> Via {
        let mut handle = client::connect(
            Arc::new(client::Config::default()),
            ("127.0.0.1", 2225),
            AcceptAnyKey,
        )
        .await
        .expect("no test sshd — docker compose -f e2e/docker-compose.db.yml up -d --build --wait");
        assert!(handle
            .authenticate_password("tester", "testpass")
            .await
            .expect("auth")
            .success());
        Via::Ssh(Arc::new(TestTunnel(handle)))
    }

    fn profile(kind: DbKind, host: &str, port: u16) -> DbProfile {
        DbProfile {
            id: "live".into(),
            name: "live".into(),
            kind,
            host: host.into(),
            port,
            database: "vterm".into(),
            user: "vterm".into(),
            has_saved_password: false,
            read_only: false,
            container: None,
        }
    }

    fn typed(not: NotOpened) -> AppError {
        match not {
            NotOpened::App(refusal) => refusal,
            NotOpened::Refused(refused) => AppError::Message(refused.message),
        }
    }

    async fn open(via: Via, p: &DbProfile, password: &str, read_only: bool) -> AppResult<Conn> {
        let target = Target {
            via,
            addr: net::Addr::of(p.kind, &p.host, p.port),
        };
        let (driver, canceller) = match p.kind {
            DbKind::Postgres => {
                let given = (!password.is_empty()).then_some(password);
                let o = pg::connect(target.open().await?, p, given, read_only)
                    .await
                    .map_err(typed)?;
                assert!(!o.version.is_empty());
                (Driver::Pg(o.pg), Canceller::Pg(o.cancel, target.clone()))
            }
            DbKind::Mysql => {
                let given = (!password.is_empty()).then(|| Zeroizing::new(password.into()));
                let o = my::connect(&target, p, given, read_only)
                    .await
                    .map_err(typed)?;
                assert!(!o.version.is_empty());
                (Driver::My(o.my), Canceller::My(o.killer))
            }
            DbKind::Redis => {
                let given = (!password.is_empty()).then_some(password);
                let o = redis::connect(&target, p, given).await.map_err(typed)?;
                assert!(!o.version.is_empty());
                (Driver::Redis(o.redis), Canceller::Redis)
            }
        };
        Ok(Conn::open("live".into(), read_only, false, driver, canceller).await)
    }

    async fn ok(conn: &Conn, sql: &str) -> Outcome {
        let out = conn.run(sql, 1000, false).await.1.expect("ran");
        assert!(out.error.is_none(), "{sql}: {:?}", out.error);
        out
    }

    fn postgres() -> DbProfile {
        profile(DbKind::Postgres, "postgres", 5432)
    }
    fn mysql() -> DbProfile {
        profile(DbKind::Mysql, "mysql", 3306)
    }
    fn mariadb() -> DbProfile {
        profile(DbKind::Mysql, "mariadb", 3306)
    }
    fn redis() -> DbProfile {
        DbProfile {
            user: "default".into(),
            database: "0".into(),
            ..profile(DbKind::Redis, "redis", 6379)
        }
    }

    #[tokio::test(flavor = "multi_thread")]
    #[ignore = "needs docker compose -f e2e/docker-compose.db.yml up"]
    async fn postgres_through_a_channel_reads_every_type_as_text_with_its_origin() {
        let conn = open(ssh().await, &postgres(), stand_password(), false)
            .await
            .expect("connect");
        ok(&conn, "DROP TABLE IF EXISTS live_types").await;
        ok(&conn, "CREATE TABLE live_types (id int PRIMARY KEY, n numeric(10,2), t text, j jsonb, ts timestamptz, b bytea, f bool)").await;
        ok(&conn, "INSERT INTO live_types VALUES (1, 12.50, 'жук', '{\"a\":1}', '2026-11-17 10:00:00+00', '\\x00ff', true), (2, NULL, NULL, NULL, NULL, NULL, NULL)").await;
        let out = ok(
            &conn,
            "SELECT id, n, t, j, ts, b, f, id * 2 AS twice FROM live_types ORDER BY id",
        )
        .await;
        let names: Vec<&str> = out.columns.iter().map(|c| c.name.as_str()).collect();
        assert_eq!(names, ["id", "n", "t", "j", "ts", "b", "f", "twice"]);
        assert!(out.columns[0].numeric && out.columns[1].numeric && !out.columns[2].numeric);
        assert!(out.columns[0].table.is_some() && out.columns[0].column.as_deref() == Some("1"));
        assert!(
            out.columns[7].table.is_none(),
            "a computed column comes from no table"
        );
        assert_eq!(out.rows[0][1].as_deref(), Some("12.50"));
        assert_eq!(out.rows[0][2].as_deref(), Some("жук"));
        assert_eq!(out.rows[0][3].as_deref(), Some("{\"a\": 1}"));
        assert_eq!(out.rows[0][5].as_deref(), Some("\\x00ff"));
        assert_eq!(out.rows[0][6].as_deref(), Some("t"));
        assert_eq!(out.rows[1][1], None);
        let changed = ok(&conn, "UPDATE live_types SET t = 'x' WHERE id IN (1, 2)").await;
        assert!(changed.columns.is_empty());
        assert_eq!(changed.affected, Some(2));
        let bad = conn.run("SELEC 1", 10, false).await.1.expect("ran");
        let e = bad.error.expect("a syntax error");
        assert_eq!(e.code, "42601");
        assert_eq!(e.position, Some(1));
    }

    #[tokio::test(flavor = "multi_thread")]
    #[ignore = "needs docker compose -f e2e/docker-compose.db.yml up"]
    async fn a_statement_past_the_row_cap_is_stopped_not_read_to_its_end() {
        for p in [postgres(), mysql()] {
            let conn = open(ssh().await, &p, stand_password(), false)
                .await
                .expect("connect");
            let sql = match p.kind {
                DbKind::Postgres => "SELECT g FROM generate_series(1, 50000000) g",
                DbKind::Redis => unreachable!("covered by the Redis test"),
                DbKind::Mysql => {
                    // A billion rows that start coming at once (information_schema
                    // views are built whole before their first row).
                    ok(&conn, "DROP TABLE IF EXISTS live_n").await;
                    ok(&conn, "CREATE TABLE live_n (n int)").await;
                    ok(&conn, "INSERT INTO live_n WITH RECURSIVE s(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM s WHERE n < 1000) SELECT n FROM s").await;
                    "SELECT a.n FROM live_n a, live_n b, live_n c"
                }
            };
            let started = std::time::Instant::now();
            let out = conn.run(sql, 100, false).await.1.expect("ran");
            assert!(out.error.is_none(), "{:?}: {:?}", p.kind, out.error);
            assert_eq!(out.rows.len(), 100);
            assert!(out.truncated);
            assert!(
                started.elapsed().as_secs() < 20,
                "{:?} read to its end",
                p.kind
            );
            let after = ok(&conn, "SELECT 1").await;
            assert_eq!(
                after.rows[0][0].as_deref(),
                Some("1"),
                "the connection still works"
            );
        }
    }

    #[tokio::test(flavor = "multi_thread")]
    #[ignore = "needs docker compose -f e2e/docker-compose.db.yml up"]
    async fn read_only_holds_and_a_lifted_statement_writes_once() {
        for p in [postgres(), mysql(), mariadb()] {
            let rw = open(ssh().await, &p, stand_password(), false)
                .await
                .expect("connect");
            ok(&rw, "DROP TABLE IF EXISTS live_ro").await;
            ok(&rw, "CREATE TABLE live_ro (id int PRIMARY KEY)").await;
            let ro = open(ssh().await, &p, stand_password(), true)
                .await
                .expect("connect");
            let refused = ro.run("INSERT INTO live_ro VALUES (1)", 10, false).await.1;
            assert!(
                matches!(refused, Err(AppError::DbReadOnly)),
                "{:?} wrote while read-only",
                p.kind
            );
            // Under the policy the server holds it too.
            let server = ro
                .inner
                .lock()
                .await
                .driver
                .raw_write("INSERT INTO live_ro VALUES (4)")
                .await;
            assert!(server.is_err(), "{:?}: the server let it through", p.kind);
            let lifted = ro
                .run("INSERT INTO live_ro VALUES (2)", 10, true)
                .await
                .1
                .expect("ran");
            assert!(lifted.error.is_none(), "{:?}: {:?}", p.kind, lifted.error);
            let again = ro
                .inner
                .lock()
                .await
                .driver
                .raw_write("INSERT INTO live_ro VALUES (3)")
                .await;
            assert!(again.is_err(), "{:?}: read-only was not put back", p.kind);
            let rows = ok(&rw, "SELECT id FROM live_ro ORDER BY id").await;
            assert_eq!(rows.rows, vec![vec![Some("2".to_string())]]);
        }
    }

    #[tokio::test(flavor = "multi_thread")]
    #[ignore = "needs docker compose -f e2e/docker-compose.db.yml up"]
    async fn edits_apply_together_or_not_at_all() {
        for p in [postgres(), mysql()] {
            let conn = open(ssh().await, &p, stand_password(), false)
                .await
                .expect("connect");
            ok(&conn, "DROP TABLE IF EXISTS live_edit").await;
            ok(
                &conn,
                "CREATE TABLE live_edit (id int PRIMARY KEY, v varchar(10))",
            )
            .await;
            ok(&conn, "INSERT INTO live_edit VALUES (1, 'a'), (2, 'b')").await;
            let mixed = conn
                .apply(
                    &[
                        "UPDATE live_edit SET v = 'x' WHERE id = 1".into(),
                        "UPDATE live_edit SET v = 'y' WHERE id = 99".into(),
                    ],
                    false,
                )
                .await
                .1
                .expect("answered");
            let why = mixed.failure.expect("a statement that changed nothing");
            assert_eq!((why.statement, why.changed), (Some(2), Some(0)));
            let rows = ok(&conn, "SELECT v FROM live_edit ORDER BY id").await;
            assert_eq!(
                rows.rows[0][0].as_deref(),
                Some("a"),
                "{:?}: the first edit was kept",
                p.kind
            );
            let same = conn
                .apply(&["UPDATE live_edit SET v = 'b' WHERE id = 2".into()], false)
                .await;
            assert_eq!(same.1.expect("a value set to itself").changed, vec![1]);
            let both = conn
                .apply(
                    &[
                        "UPDATE live_edit SET v = 'x' WHERE id = 1".into(),
                        "DELETE FROM live_edit WHERE id = 2".into(),
                    ],
                    false,
                )
                .await;
            assert_eq!(both.1.expect("applied").changed, vec![1, 1]);
            let rows = ok(&conn, "SELECT id, v FROM live_edit ORDER BY id").await;
            assert_eq!(rows.rows, vec![vec![Some("1".into()), Some("x".into())]]);
        }
    }

    #[tokio::test(flavor = "multi_thread")]
    #[ignore = "needs docker compose -f e2e/docker-compose.db.yml up"]
    async fn a_running_statement_is_stopped_on_the_server() {
        for p in [postgres(), mysql()] {
            let conn = Arc::new(
                open(ssh().await, &p, stand_password(), false)
                    .await
                    .expect("connect"),
            );
            let sql = match p.kind {
                DbKind::Postgres => "SELECT pg_sleep(30)",
                DbKind::Redis => unreachable!("a Redis command cannot be stopped"),
                DbKind::Mysql => "SELECT COUNT(*) FROM information_schema.COLUMNS a, information_schema.COLUMNS b, information_schema.COLUMNS c, information_schema.COLUMNS d",
            };
            let running = {
                let conn = conn.clone();
                tokio::spawn(async move { conn.run(sql, 10, false).await.1 })
            };
            tokio::time::sleep(std::time::Duration::from_millis(800)).await;
            assert!(conn.is_busy());
            conn.cancel().await.expect("cancel sent");
            let out = tokio::time::timeout(std::time::Duration::from_secs(10), running)
                .await
                .expect("stopped in time")
                .expect("joined")
                .expect("ran");
            let code = out.error.expect("stopped").code;
            assert!(code == "57014" || code == "1317", "{:?}: {code}", p.kind);
            assert!(!conn.is_busy());
            ok(&conn, "SELECT 1").await;
        }
    }

    #[tokio::test(flavor = "multi_thread")]
    #[ignore = "needs docker compose -f e2e/docker-compose.db.yml up"]
    async fn postgres_through_its_socket_on_the_server_and_at_an_address_of_this_computer() {
        let socket = profile(DbKind::Postgres, "/var/run/postgresql", 5432);
        let conn = open(ssh().await, &socket, stand_password(), false)
            .await
            .expect("socket");
        assert_eq!(ok(&conn, "SELECT 1").await.rows[0][0].as_deref(), Some("1"));
        let here = profile(DbKind::Postgres, "127.0.0.1", 15432);
        let conn = open(Via::Here, &here, stand_password(), false)
            .await
            .expect("here");
        assert_eq!(
            ok(&conn, "SELECT current_user").await.rows[0][0].as_deref(),
            Some("vterm")
        );
    }

    #[tokio::test(flavor = "multi_thread")]
    #[ignore = "needs docker compose -f e2e/docker-compose.db.yml up"]
    async fn a_wrong_password_asks_again_and_a_closed_port_is_the_tunnels_answer() {
        // A password the stand does not have: its own, reversed — made at run
        // time, not written here (CodeQL #508 took a literal for a hard-coded one).
        let wrong: String = stand_password().chars().rev().collect();
        assert_ne!(
            wrong,
            stand_password(),
            "the reversed password is still the password"
        );
        for p in [postgres(), mysql(), mariadb()] {
            let refused = open(ssh().await, &p, &wrong, false).await;
            assert!(
                matches!(refused, Err(AppError::DbAuthRejected)),
                "{:?}",
                p.kind
            );
        }
        let nowhere = profile(DbKind::Postgres, "postgres", 6000);
        let e = open(ssh().await, &nowhere, stand_password(), false).await;
        assert!(matches!(e, Err(AppError::DbTunnelRefused(_))));
        let target = Target {
            via: Via::Here,
            addr: Addr::Tcp {
                host: "127.0.0.1".into(),
                port: 1,
            },
        };
        assert!(target.open().await.is_err());
    }

    /// The window's own SQL (`appsql.cases.json`), run where it is meant to.
    fn app_reads(kind: DbKind) -> Vec<String> {
        #[derive(serde::Deserialize)]
        struct Cases {
            kind: DbKind,
            reads: Vec<String>,
        }
        let all: Vec<Cases> =
            serde_json::from_str(include_str!("../../../src/lib/db/appsql.cases.json"))
                .expect("the cases");
        all.into_iter()
            .find(|c| c.kind == kind)
            .expect("the kind")
            .reads
    }

    fn the_one(reads: &[String], marks: &[&str]) -> String {
        reads
            .iter()
            .find(|q| marks.iter().all(|m| q.contains(m)))
            .unwrap_or_else(|| panic!("no query with {marks:?}"))
            .clone()
    }

    #[tokio::test(flavor = "multi_thread")]
    #[ignore = "needs docker compose -f e2e/docker-compose.db.yml up"]
    async fn the_first_connection_is_asked_for_a_password() {
        for p in [postgres(), mysql(), mariadb()] {
            // No password at all — an empty one, not a literal (CodeQL #510).
            let none = String::new();
            let asked = open(ssh().await, &p, &none, false).await;
            assert!(
                matches!(asked, Err(AppError::DbAuthRejected)),
                "{:?}",
                p.host
            );
        }
    }

    #[tokio::test(flavor = "multi_thread")]
    #[ignore = "needs docker compose -f e2e/docker-compose.db.yml up"]
    async fn the_windows_own_sql_reads_keys_schema_and_activity() {
        let conn = open(ssh().await, &postgres(), stand_password(), true)
            .await
            .expect("connect");
        let rw = open(ssh().await, &postgres(), stand_password(), false)
            .await
            .expect("connect");
        // What a failed run left depends on the table: it goes first.
        ok(&rw, "DROP VIEW IF EXISTS live_view").await;
        ok(&rw, "DROP TABLE IF EXISTS live_ref").await;
        ok(&rw, "DROP TABLE IF EXISTS live_key").await;
        ok(&rw, "CREATE TABLE live_key (a int, b int, note text, extra int, PRIMARY KEY (b, a) INCLUDE (extra))").await;
        let oid = ok(&rw, "SELECT 'live_key'::regclass::oid::text").await.rows[0][0]
            .clone()
            .expect("oid");
        let reads = app_reads(DbKind::Postgres);
        let meta = the_one(&reads, &["pg_attribute a ON a.attrelid = c.oid", "16384"])
            .replace("16384", &oid);
        let got = ok(&conn, &meta).await;
        let keys: Vec<(String, String, String)> = got
            .rows
            .iter()
            .map(|r| {
                let of = |i: usize| r[i].clone().unwrap_or_default();
                (of(3), of(4), of(5))
            })
            .collect();
        let expected = [("a", "2"), ("b", "1"), ("note", "0"), ("extra", "0")];
        assert_eq!(
            keys,
            expected
                .iter()
                .map(|(n, k)| (n.to_string(), k.to_string(), "1".to_string()))
                .collect::<Vec<_>>(),
            "the first key column read as not a key"
        );
        let indexes = the_one(&reads, &["indexrelid::regclass"])
            .replace("\"app\"", "\"public\"")
            .replace("\"orders\"", "\"live_key\"");
        assert!(ok(&conn, &indexes).await.rows[0][1]
            .as_deref()
            .is_some_and(|c| c.starts_with("b,a")));
        for q in &reads {
            // Other versions' and other databases' objects are not this stand's.
            let foreign = [
                "pg_stat_statements",
                "16384",
                "\"app\"",
                "\"update\"",
                "FROM t",
            ];
            if !foreign.iter().any(|m| q.contains(m)) {
                ok(&conn, q).await;
            }
        }
        // A table document's own SQL (ADR 0081), on this stand's table: a key
        // of two columns in its order, and a foreign key pointing at it.
        ok(&rw, "DROP TABLE IF EXISTS live_ref").await;
        ok(&rw, "CREATE TABLE live_ref (id int PRIMARY KEY, kb int, ka int, FOREIGN KEY (kb, ka) REFERENCES live_key (b, a) ON DELETE CASCADE)").await;
        ok(
            &rw,
            "INSERT INTO live_key (a, b, note) VALUES (1, 2, repeat('x', 70000))",
        )
        .await;
        let keys = the_one(&reads, &["contype IN ('p', 'f')"]);
        let got = ok(&conn, &keys).await;
        let of = |table: &str| -> Vec<Vec<String>> {
            got.rows
                .iter()
                .filter(|r| r[1].as_deref() == Some(table))
                .map(|r| r.iter().map(|c| c.clone().unwrap_or_default()).collect())
                .collect()
        };
        assert_eq!(
            of("live_key")
                .iter()
                .map(|r| r[3].as_str())
                .collect::<Vec<_>>(),
            ["b", "a"],
            "the key's columns in its order"
        );
        assert_eq!(
            of("live_ref")
                .iter()
                .filter(|r| r[2] == "f")
                .map(|r| (r[3].as_str(), r[5].as_str(), r[6].as_str()))
                .collect::<Vec<_>>(),
            [("kb", "live_key", "b"), ("ka", "live_key", "a")]
        );
        let here = |q: &String| {
            q.replace("\"app\"", "\"public\"")
                .replace("\"orders\"", "\"live_key\"")
                .replace("\"meta\"", "\"note\"")
                .replace("\"id\" = '7'", "\"a\" = '1'")
                .replace("\"created_at\"", "\"b\"")
                .replace("status = 'failed'", "note <> 'x'")
                .replace("total > 10", "a > 0")
        };
        let mine: Vec<String> = reads
            .iter()
            .filter(|q| q.contains("\"app\".\"orders\"") && !q.contains("pg_get_viewdef"))
            .map(here)
            .collect();
        assert!(mine.len() >= 9, "{}", mine.len());
        for q in &mine {
            ok(&conn, q).await;
        }
        let incoming = mine
            .iter()
            .find(|q| q.contains("k.confdeltype"))
            .expect("the foreign keys' query");
        let fks = ok(&conn, incoming).await;
        assert!(fks
            .rows
            .iter()
            .all(|r| r[3].as_deref() == Some("live_ref") && r[8].as_deref() == Some("c")));
        let length = mine
            .iter()
            .find(|q| q.starts_with("SELECT length("))
            .expect("a long value's length");
        assert_eq!(ok(&conn, length).await.rows[0][0].as_deref(), Some("70000"));
        let part = mine
            .iter()
            .find(|q| q.starts_with("SELECT substr("))
            .expect("a part of a long value");
        let got = ok(&conn, part).await;
        assert!(got.cut.is_empty() && got.rows[0][0].as_deref().is_some_and(|v| v.len() == 16_384));
        ok(
            &rw,
            "CREATE OR REPLACE VIEW live_view AS SELECT a, b FROM live_key",
        )
        .await;
        let view = the_one(&reads, &["pg_get_viewdef"])
            .replace("\"app\"", "\"public\"")
            .replace("\"orders\"", "\"live_view\"");
        assert!(ok(&conn, &view).await.rows[0][0].is_some());
        ok(&rw, "DROP VIEW live_view").await;
        ok(&rw, "DROP TABLE live_ref").await;

        for p in [mysql(), mariadb()] {
            let rw = open(ssh().await, &p, stand_password(), false)
                .await
                .expect("connect");
            let conn = open(ssh().await, &p, stand_password(), true)
                .await
                .expect("connect");
            ok(&rw, "DROP TABLE IF EXISTS live_ref").await;
            ok(&rw, "DROP TABLE IF EXISTS live_key").await;
            ok(&rw, "CREATE TABLE live_key (a int, b int, note text, raw blob, PRIMARY KEY (b, a)) ENGINE=InnoDB").await;
            let reads = app_reads(DbKind::Mysql);
            let meta = the_one(&reads, &["KEY_COLUMN_USAGE", "e.ENGINE = 'InnoDB'"])
                .replace("'shop'", "'vterm'")
                .replace("'orders'", "'live_key'");
            let got = ok(&conn, &meta).await;
            let keys: Vec<&str> = got
                .rows
                .iter()
                .map(|r| r[4].as_deref().unwrap_or(""))
                .collect();
            assert_eq!(keys, ["2", "1", "0", "0"], "{}", p.host);
            assert!(got.rows.iter().all(|r| r[5].as_deref() == Some("1")));
            let types = ok(&conn, "SELECT note, raw FROM live_key").await;
            assert_eq!(types.columns[0].type_name, "TEXT", "{}", p.host);
            assert_eq!(types.columns[1].type_name, "BLOB", "{}", p.host);
            for mark in [
                "FROM information_schema.TABLES WHERE",
                "FROM information_schema.ROUTINES",
                "FROM information_schema.COLUMNS WHERE",
                "FROM information_schema.KEY_COLUMN_USAGE WHERE TABLE_SCHEMA NOT IN",
                "@@max_connections",
                "Innodb_buffer_pool",
            ] {
                ok(&conn, &the_one(&reads, &[mark])).await;
            }
            // A table document's own SQL (ADR 0081) on this stand's table.
            ok(&rw, "DROP TABLE IF EXISTS live_ref").await;
            ok(&rw, "CREATE TABLE live_ref (id int PRIMARY KEY, kb int, ka int, FOREIGN KEY (kb, ka) REFERENCES live_key (b, a) ON DELETE CASCADE) ENGINE=InnoDB").await;
            // TEXT holds 65,535 bytes.
            ok(
                &rw,
                "INSERT INTO live_key (a, b, note) VALUES (1, 2, REPEAT('x', 60000))",
            )
            .await;
            let here = |q: &String| {
                q.replace("`app`", "`vterm`")
                    .replace("'app'", "'vterm'")
                    .replace("`orders`", "`live_key`")
                    .replace("'orders'", "'live_key'")
                    .replace("`meta`", "`note`")
                    .replace("`id` = '7'", "`a` = '1'")
                    .replace("`created_at`", "`b`")
                    .replace("status = 'failed'", "note <> 'x'")
                    .replace("total > 10", "a > 0")
            };
            let mine: Vec<String> = reads
                .iter()
                .filter(|q| q.contains("`app`.`orders`") || q.contains("'app'"))
                .map(here)
                .collect();
            assert!(mine.len() >= 9, "{}", mine.len());
            for q in &mine {
                ok(&conn, q).await;
            }
            let fks = ok(
                &conn,
                mine.iter()
                    .find(|q| q.contains("REFERENTIAL_CONSTRAINTS"))
                    .expect("the foreign keys' query"),
            )
            .await;
            assert_eq!(fks.rows.len(), 2, "{}", p.host);
            assert!(fks.rows.iter().all(|r| r[8].as_deref() == Some("CASCADE")));
            let ddl = ok(
                &conn,
                mine.iter()
                    .find(|q| q.starts_with("SHOW CREATE TABLE"))
                    .expect("the DDL"),
            )
            .await;
            assert!(ddl.rows[0][1]
                .as_deref()
                .is_some_and(|d| d.contains("CREATE TABLE")));
            let length = mine
                .iter()
                .find(|q| q.starts_with("SELECT CHAR_LENGTH("))
                .expect("a long value's length");
            assert_eq!(ok(&conn, length).await.rows[0][0].as_deref(), Some("60000"));
            ok(&rw, "DROP TABLE live_ref").await;
        }
    }

    #[tokio::test(flavor = "multi_thread")]
    #[ignore = "needs docker compose -f e2e/docker-compose.db.yml up"]
    async fn a_change_past_the_row_cap_is_kept_and_a_stop_never_hits_the_next_statement() {
        let conn = open(ssh().await, &postgres(), stand_password(), false)
            .await
            .expect("connect");
        ok(&conn, "DROP TABLE IF EXISTS live_cap").await;
        ok(
            &conn,
            "CREATE TABLE live_cap AS SELECT g AS id, 0 AS v FROM generate_series(1, 5000) g",
        )
        .await;
        let changed = conn
            .run("UPDATE live_cap SET v = 1 RETURNING id", 100, false)
            .await
            .1
            .expect("ran");
        assert!(changed.error.is_none() && changed.truncated && !changed.read);
        let kept = ok(&conn, "SELECT count(*) FROM live_cap WHERE v = 1").await;
        assert_eq!(
            kept.rows[0][0].as_deref(),
            Some("5000"),
            "rolled back and shown as done"
        );

        ok(&conn, "BEGIN").await;
        let cut = conn
            .run("SELECT g FROM generate_series(1, 50000) g", 100, false)
            .await
            .1
            .expect("ran");
        assert!(cut.error.is_none() && cut.truncated && cut.tx == Tx::Open);
        ok(&conn, "UPDATE live_cap SET v = 2 WHERE id = 1").await;
        assert_eq!(ok(&conn, "COMMIT").await.tx, Tx::None);
        let committed = ok(&conn, "SELECT v FROM live_cap WHERE id = 1").await;
        assert_eq!(committed.rows[0][0].as_deref(), Some("2"));

        for p in [postgres(), mysql()] {
            let conn = open(ssh().await, &p, stand_password(), true)
                .await
                .expect("connect");
            let (long, next) = match p.kind {
                DbKind::Redis => unreachable!("covered by the Redis test"),
                DbKind::Postgres => (
                    "SELECT g FROM generate_series(1, 3000000) g",
                    "SELECT pg_sleep(0.3), 1",
                ),
                DbKind::Mysql => (
                    "SELECT * FROM information_schema.COLUMNS",
                    "SELECT SLEEP(0.3), 1",
                ),
            };
            for _ in 0..8 {
                let cut = conn.run(long, 10, false).await.1.expect("ran");
                assert!(cut.error.is_none() && cut.truncated, "{:?}", p.kind);
                let after = ok(&conn, next).await;
                assert_eq!(
                    after.rows[0][1].as_deref(),
                    Some("1"),
                    "{:?}: a late stop",
                    p.kind
                );
            }
        }
    }

    #[tokio::test(flavor = "multi_thread")]
    #[ignore = "needs docker compose -f e2e/docker-compose.db.yml up"]
    async fn a_transaction_and_the_way_quotes_are_read_follow_the_server() {
        let pg = open(ssh().await, &postgres(), stand_password(), false)
            .await
            .expect("connect");
        assert_eq!(ok(&pg, "BEGIN").await.tx, Tx::Open);
        assert_eq!(ok(&pg, "SAVEPOINT s").await.tx, Tx::Open);
        let failed = pg
            .run("SELECT no_such_column", 10, false)
            .await
            .1
            .expect("ran");
        assert_eq!(failed.tx, Tx::Aborted);
        assert_eq!(ok(&pg, "ROLLBACK TO s").await.tx, Tx::Open);
        let edit = pg
            .apply(&["DELETE FROM live_nothing WHERE id = 1".into()], false)
            .await
            .1;
        assert!(
            matches!(edit, Err(AppError::DbTxOpen)),
            "apply would commit the user's transaction"
        );
        assert_eq!(ok(&pg, "ROLLBACK").await.tx, Tx::None);

        for p in [mysql(), mariadb()] {
            let my = open(ssh().await, &p, stand_password(), false)
                .await
                .expect("connect");
            assert_eq!(
                ok(&my, "START TRANSACTION").await.tx,
                Tx::Open,
                "{}",
                p.host
            );
            assert_eq!(ok(&my, "ROLLBACK").await.tx, Tx::None, "{}", p.host);
            assert_eq!(
                ok(&my, "SET autocommit = 0").await.tx,
                Tx::Open,
                "{}",
                p.host
            );
            assert_eq!(
                ok(&my, "SET autocommit = 1").await.tx,
                Tx::None,
                "{}",
                p.host
            );
            assert!(ok(&my, "SELECT 1").await.backslash_escapes);
            let plain = ok(&my, "SET SESSION sql_mode = 'NO_BACKSLASH_ESCAPES'").await;
            assert!(!plain.backslash_escapes, "{}", p.host);
            let hidden = my.run("SELECT 'a\\'; SELECT 2", 10, false).await.1;
            assert!(
                matches!(hidden, Err(AppError::DbManyStatements)),
                "{}",
                p.host
            );
        }
    }

    #[tokio::test(flavor = "multi_thread")]
    #[ignore = "needs docker compose -f e2e/docker-compose.db.yml up"]
    async fn edits_on_a_read_only_connection_apply_once_agreed_and_leave_it_read_only() {
        for p in [postgres(), mysql(), mariadb()] {
            let rw = open(ssh().await, &p, stand_password(), false)
                .await
                .expect("connect");
            ok(&rw, "DROP TABLE IF EXISTS live_lift").await;
            ok(&rw, "CREATE TABLE live_lift (id int PRIMARY KEY, v int)").await;
            ok(&rw, "INSERT INTO live_lift VALUES (1, 0)").await;
            let ro = open(ssh().await, &p, stand_password(), true)
                .await
                .expect("connect");
            let edit = ["UPDATE live_lift SET v = 1 WHERE id = 1".to_string()];
            assert!(matches!(
                ro.apply(&edit, false).await.1,
                Err(AppError::DbReadOnly)
            ));
            let (said, done) = ro.apply(&edit, true).await;
            assert_eq!(done.expect("answered").changed, vec![1], "{}", p.host);
            assert_eq!(said.as_deref(), Some("UPDATE live_lift"));
            let after = ro
                .inner
                .lock()
                .await
                .driver
                .raw_write("INSERT INTO live_lift VALUES (2, 0)")
                .await;
            assert!(after.is_err(), "{}: writes after the edits", p.host);
        }
    }

    #[tokio::test(flavor = "multi_thread")]
    #[ignore = "needs docker compose -f e2e/docker-compose.db.yml up"]
    async fn redis_through_a_channel_reads_writes_and_holds_read_only() {
        let rw = open(ssh().await, &redis(), stand_password(), false)
            .await
            .expect("connect");
        ok(&rw, "FLUSHDB").await;
        // A reading command runs without a question, also read-only; a change
        // on a read-only connection asks first, and runs once agreed to.
        let ro = open(ssh().await, &redis(), stand_password(), true)
            .await
            .expect("connect");
        assert!(
            matches!(
                ro.run("SET live:test v", 10, false).await.1,
                Err(AppError::DbReadOnly)
            ),
            "wrote while read-only"
        );
        let read = ok(&ro, "GET live:test").await;
        assert!(read.rows[0][0].is_none(), "nothing was written yet");
        // Agreed to, the change runs once.
        let set = ro.run("SET live:test v", 10, true).await.1.expect("ran");
        assert_eq!(set.affected, Some(1));
        let read = ok(&ro, "GET live:test").await;
        assert_eq!(read.rows[0][0].as_deref(), Some("v"));
        // The logical database of the profile is selected.
        let mut other = redis();
        other.database = "1".into();
        let db1 = open(ssh().await, &other, stand_password(), false)
            .await
            .expect("connect");
        ok(&db1, "SET live:db one").await;
        assert!(ok(&rw, "GET live:db").await.rows[0][0].is_none());
        // A wrong password asks again; a state command never runs.
        let wrong: String = stand_password().chars().rev().collect();
        assert!(matches!(
            open(ssh().await, &redis(), &wrong, false).await,
            Err(AppError::DbAuthRejected)
        ));
        assert!(matches!(
            rw.run("MULTI", 10, true).await.1,
            Err(AppError::DbRedisState(_))
        ));
        // An answer past the row cap is cut and named, and the connection goes on.
        ok(&rw, "DEL live:many").await;
        for i in 0..50 {
            ok(&rw, &format!("RPUSH live:many item{i}")).await;
        }
        let cut = rw
            .run("LRANGE live:many 0 -1", 10, false)
            .await
            .1
            .expect("ran");
        assert_eq!(cut.rows.len(), 10);
        assert!(cut.truncated);
        assert_eq!(
            ok(&rw, "GET live:test").await.rows[0][0].as_deref(),
            Some("v")
        );
        // And by this computer's address, as a database of this computer.
        let here = DbProfile {
            host: "127.0.0.1".into(),
            port: 16379,
            ..redis()
        };
        let local = open(Via::Here, &here, stand_password(), false)
            .await
            .expect("here");
        assert_eq!(
            ok(&local, "GET live:test").await.rows[0][0].as_deref(),
            Some("v")
        );
    }

    /// ADR 0099–0100: the typed reads of a key document and the overview
    /// against the stand's real Redis, through the connection's own rounds.
    #[tokio::test(flavor = "multi_thread")]
    #[ignore = "needs docker compose -f e2e/docker-compose.db.yml up"]
    async fn redis_keys_read_and_edit_through_the_typed_commands() {
        use crate::commands::db::{read_key, read_overview};
        let conn = open(ssh().await, &redis(), stand_password(), false)
            .await
            .expect("connect");
        ok(&conn, "FLUSHDB").await;
        ok(&conn, "SET live:str hello").await;
        ok(&conn, "HSET live:hash f1 v1 f2 v2").await;
        ok(&conn, "RPUSH live:list a b c").await;
        ok(&conn, "EXPIRE live:str 7200").await;
        // The keyspace and its keys, as the tree reads them: one SCAN walk.
        let names = conn
            .redis_round(|r| {
                Box::pin(async move {
                    let mut cursor = 0u64;
                    let mut names: Vec<String> = Vec::new();
                    loop {
                        let v = r
                            .typed(&[
                                "SCAN".into(),
                                cursor.to_string(),
                                "COUNT".into(),
                                "1000".into(),
                            ])
                            .await?;
                        cursor = match &v {
                            redis::Value::Array(pair) if pair.len() == 2 => {
                                if let redis::Value::Array(found) = &pair[1] {
                                    for cell in found {
                                        if let redis::Value::Bulk(b) = cell {
                                            names.push(String::from_utf8_lossy(b).into_owned());
                                        }
                                    }
                                }
                                match &pair[0] {
                                    redis::Value::Bulk(b) => {
                                        String::from_utf8_lossy(b).parse().unwrap_or(0)
                                    }
                                    _ => 0,
                                }
                            }
                            _ => 0,
                        };
                        if cursor == 0 {
                            break;
                        }
                    }
                    Ok(names)
                })
            })
            .await
            .expect("the walk");
        for key in ["live:str", "live:hash", "live:list"] {
            assert!(names.iter().any(|n| n == key), "{key} not scanned");
        }
        // A string reads whole with its length and its TTL.
        let string = conn
            .redis_round(|r| Box::pin(read_key(r, "live", 0, "live:str".into(), None)))
            .await
            .expect("the string");
        assert_eq!(string.kind, "string");
        assert_eq!(string.text.as_deref(), Some("hello"));
        assert_eq!(string.total, Some(5));
        assert!(
            string.ttl_ms.is_some_and(|ms| ms <= 7_200_000),
            "{:?}",
            string.ttl_ms
        );
        // A hash reads its fields whole.
        let hash = conn
            .redis_round(|r| Box::pin(read_key(r, "live", 0, "live:hash".into(), None)))
            .await
            .expect("the hash");
        assert_eq!(hash.kind, "hash");
        assert!(hash
            .rows
            .contains(&vec![Some("f1".into()), Some("v1".into())]));
        assert!(hash.whole);
        // An edit applies as a batch of commands and the value follows.
        let applied = conn
            .redis_round(|r| {
                Box::pin(async move {
                    Ok(redis_apply(
                        r,
                        &[
                            "HSET \"live:hash\" \"f1\" \"edited\"".to_string(),
                            "HDEL \"live:hash\" \"f2\"".to_string(),
                        ],
                    )
                    .await)
                })
            })
            .await
            .expect("the batch");
        assert!(applied.failure.is_none());
        let hash = conn
            .redis_round(|r| Box::pin(read_key(r, "live", 0, "live:hash".into(), None)))
            .await
            .expect("the hash again");
        assert!(hash
            .rows
            .contains(&vec![Some("f1".into()), Some("edited".into())]));
        assert!(!hash.rows.iter().any(|r| r[0].as_deref() == Some("f2")));
        // The expiry and the name change by one command; the old name is gone.
        ok(&conn, "PERSIST live:str").await;
        ok(&conn, "RENAMENX live:str live:str2").await;
        let renamed = conn
            .redis_round(|r| Box::pin(read_key(r, "live", 0, "live:str2".into(), None)))
            .await
            .expect("the renamed key");
        assert_eq!(renamed.text.as_deref(), Some("hello"));
        assert_eq!(renamed.ttl_ms, None, "PERSIST took the expiry");
        let gone = conn
            .redis_round(|r| Box::pin(read_key(r, "live", 0, "live:str".into(), None)))
            .await
            .expect("an answer, not a refusal");
        assert_eq!(gone.kind, "none");
        // The overview reads what the server holds.
        let over = conn
            .redis_round(|r| Box::pin(read_overview(r, "live")))
            .await
            .expect("the overview");
        assert!(over.error.is_none());
        assert!(over.keys.is_some_and(|n| n >= 3), "{:?}", over.keys);
        assert!(over.conns.is_some_and(|n| n >= 1));
        assert!(over.memory.is_some_and(|m| m > 0));
        ok(&conn, "DEL live:hash live:list live:str2").await;
    }

    #[tokio::test(flavor = "multi_thread")]
    #[ignore = "needs docker compose -f e2e/docker-compose.db.yml up"]
    async fn the_stands_sshd_forwards_to_its_databases_alone() {
        let Via::Ssh(tunnel) = ssh().await else {
            panic!("not a tunnel")
        };
        for (host, port) in [
            ("example.com", 80),
            ("host.docker.internal", 22),
            ("postgres", 22),
        ] {
            assert!(
                matches!(
                    tunnel.tcp(host, port).await,
                    Err(AppError::DbTunnelRefused(_))
                ),
                "{host}:{port}"
            );
        }
        assert!(matches!(
            tunnel.unix("/var/run/sshd.pid").await,
            Err(AppError::DbTunnelRefused(_))
        ));
    }
}

/// A database that refuses in words of its own, for the tests of where those
/// words may go.
#[cfg(test)]
pub(crate) mod fake {
    use super::net::{Addr, Io, Target, Tunnel, Via};
    use crate::error::AppResult;
    use crate::model::{DbKind, DbProfile};
    use futures_util::future::BoxFuture;
    use std::sync::{Arc, Mutex};
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    /// What must be read nowhere but on the screen.
    pub const WORDS: &str = "LEAKMARK Key (email)=(bob@example.com)";
    struct Refuser {
        kind: DbKind,
        code: &'static str,
    }

    impl Refuser {
        fn io(&self) -> Io {
            let (near, mut far) = tokio::io::duplex(4096);
            let (kind, code) = (self.kind, self.code);
            tokio::spawn(async move {
                let mut asked = [0u8; 2048];
                let packet = match kind {
                    DbKind::Postgres => {
                        if far.read(&mut asked).await.is_err() {
                            return;
                        }
                        // ErrorResponse: severity, code, message.
                        let body = format!("SFATAL\0C{code}\0M{WORDS}\0\0");
                        let mut p = vec![b'E'];
                        p.extend((body.len() as u32 + 4).to_be_bytes());
                        p.extend(body.as_bytes());
                        p
                    }
                    DbKind::Mysql => {
                        // An ERR packet where the greeting would be: 1130.
                        let mut body = vec![0xff];
                        body.extend(1130u16.to_le_bytes());
                        body.extend(WORDS.as_bytes());
                        let mut p = (body.len() as u32).to_le_bytes()[..3].to_vec();
                        p.push(0);
                        p.extend(body);
                        p
                    }
                    DbKind::Redis => {
                        // An error reply, sent unprompted: the handshake reads it.
                        format!("-{code} {WORDS}\r\n").into_bytes()
                    }
                };
                if far.write_all(&packet).await.is_ok() {
                    while matches!(far.read(&mut asked).await, Ok(n) if n > 0) {}
                }
            });
            Box::new(near)
        }
    }

    impl Tunnel for Refuser {
        fn tcp<'a>(&'a self, _host: &'a str, _port: u16) -> BoxFuture<'a, AppResult<Io>> {
            Box::pin(async move { Ok(self.io()) })
        }
        fn unix<'a>(&'a self, _path: &'a str) -> BoxFuture<'a, AppResult<Io>> {
            Box::pin(async move { Ok(self.io()) })
        }
    }

    pub fn refusing(kind: DbKind, code: &'static str) -> (Target, DbProfile) {
        let profile = DbProfile {
            id: "fake".into(),
            name: String::new(),
            kind,
            host: "db".into(),
            port: 5432,
            database: "app".into(),
            user: "app".into(),
            has_saved_password: false,
            read_only: false,
            container: None,
        };
        let target = Target {
            via: Via::Ssh(Arc::new(Refuser { kind, code })),
            addr: Addr::of(kind, &profile.host, profile.port),
        };
        (target, profile)
    }

    /// One runtime for all of a test binary's `block_on`s: a fake server is a
    /// task the runtime spawned, and a fresh one per call would drop it — the
    /// connection would see the far end gone between two calls.
    /// A fresh runtime per call, on the calling thread: a test's events stay
    /// its own (`diag::capture` reads this thread's). What a call spawns dies
    /// with it — so connect and the reads of one test share a single call.
    pub fn block_on<F: std::future::Future>(f: F) -> F::Output {
        tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .expect("a runtime")
            .block_on(f)
    }

    /// What answers a command of the scripted RESP2 server.
    pub type Reply = Arc<dyn Fn(&[String]) -> Vec<u8> + Send + Sync>;

    /// A scripted RESP2 server (ADR 0098): every command it receives is
    /// answered by `reply` and remembered in `asked` — one line, words joined
    /// by spaces — so a test can say what reached the server and what did not.
    pub fn redis(reply: Reply) -> (Target, DbProfile, Arc<Mutex<Vec<String>>>) {
        struct Resp {
            reply: Reply,
            asked: Arc<Mutex<Vec<String>>>,
        }

        impl Resp {
            fn io(&self) -> Io {
                let (near, mut far) = tokio::io::duplex(64 * 1024);
                let (reply, asked) = (self.reply.clone(), self.asked.clone());
                tokio::spawn(async move {
                    let mut buf: Vec<u8> = Vec::new();
                    let mut chunk = [0u8; 4096];
                    'commands: loop {
                        // One command: `*N` and N `$len` words.
                        let argv = loop {
                            if let Some(spent) = parse_command(&mut buf) {
                                break spent;
                            }
                            match far.read(&mut chunk).await {
                                Ok(0) | Err(_) => break 'commands,
                                Ok(n) => buf.extend_from_slice(&chunk[..n]),
                            }
                        };
                        asked.lock().expect("asked").push(argv.join(" "));
                        if far.write_all(&reply(&argv)).await.is_err() {
                            break 'commands;
                        }
                    }
                });
                Box::new(near)
            }
        }

        /// One whole command off the front of `buf`, `None` — not whole yet.
        fn parse_command(buf: &mut Vec<u8>) -> Option<Vec<String>> {
            let line = |buf: &[u8]| -> Option<(String, usize)> {
                let end = buf.windows(2).position(|w| w == b"\r\n")?;
                Some((String::from_utf8_lossy(&buf[..end]).into_owned(), end + 2))
            };
            let (head, mut at) = line(buf)?;
            let words = head.strip_prefix('*')?.parse::<usize>().ok()?;
            let mut argv = Vec::with_capacity(words);
            for _ in 0..words {
                let (w, len_end) = line(&buf[at..])?;
                let n = w.strip_prefix('$')?.parse::<usize>().ok()?;
                let from = at + len_end;
                if buf.len() < from + n + 2 {
                    return None;
                }
                argv.push(String::from_utf8_lossy(&buf[from..from + n]).into_owned());
                at = from + n + 2;
            }
            buf.drain(..at);
            Some(argv)
        }

        impl Tunnel for Resp {
            fn tcp<'a>(&'a self, _host: &'a str, _port: u16) -> BoxFuture<'a, AppResult<Io>> {
                Box::pin(async move { Ok(self.io()) })
            }
            fn unix<'a>(&'a self, _path: &'a str) -> BoxFuture<'a, AppResult<Io>> {
                Box::pin(async move { Ok(self.io()) })
            }
        }

        let asked = Arc::new(Mutex::new(Vec::new()));
        let target = Target {
            via: Via::Ssh(Arc::new(Resp {
                reply,
                asked: asked.clone(),
            })),
            addr: Addr::Tcp {
                host: "redis".into(),
                port: 6379,
            },
        };
        let profile = DbProfile {
            id: "fake".into(),
            name: String::new(),
            kind: DbKind::Redis,
            host: "redis".into(),
            port: 6379,
            database: "0".into(),
            user: "default".into(),
            has_saved_password: false,
            read_only: false,
            container: None,
        };
        (target, profile, asked)
    }

    /// The handshake a Redis server answers, then `reply` for the rest.
    pub fn redis_reply(reply: impl Fn(&[String]) -> Vec<u8> + Send + Sync + 'static) -> Reply {
        Arc::new(
            move |argv: &[String]| match argv.first().map(|s| s.as_str()) {
                Some("PING") => b"+PONG\r\n".to_vec(),
                Some("CLIENT") => b"+OK\r\n".to_vec(),
                Some("INFO") => {
                    let body = "# Server\r\nredis_version:7.4.0\r\n";
                    format!("${}\r\n{}\r\n", body.len(), body).into_bytes()
                }
                _ => reply(argv),
            },
        )
    }
}
