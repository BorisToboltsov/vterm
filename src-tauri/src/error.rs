//! Unified error type for the backend.
//!
//! Commands previously returned `Result<T, String>`; they now return
//! [`AppResult`] so error categories are typed (`thiserror`). Two variants carry
//! the markers the frontend matches on (`auth-rejected`, `host-key-rejected`).
//!
//! `AppError` serializes to its message string, so the value the frontend
//! receives from `invoke()` is unchanged (a plain string).

use serde::{Serialize, Serializer};

#[derive(Debug, thiserror::Error)]
pub enum AppError {
    /// Server rejected the credentials (distinct from a network/timeout error).
    /// The frontend matches the `auth-rejected` marker to re-prompt for a secret.
    #[error("auth-rejected: wrong password or key not accepted")]
    AuthRejected,

    /// The server's host key failed verification under the active policy.
    #[error("host-key-rejected: server key not trusted")]
    HostKeyRejected,

    /// The proxy / jump host rejected the credentials. Distinct from the target
    /// server's `AuthRejected` so the UI can point at the proxy settings.
    #[error("proxy-auth-rejected: jump host rejected the credentials")]
    ProxyAuthRejected,

    /// The server offers no login method vterm can use with the profile's
    /// credential (e.g. keys only, while the profile has a password). Distinct
    /// from `AuthRejected`: the password may be right — "wrong password" would
    /// be a lie. Carries the methods the server offered.
    #[error("auth-unsupported: the server does not accept this login method (it offers: {0})")]
    AuthMethodsUnsupported(String),

    /// Same, for the jump host.
    #[error(
        "proxy-auth-unsupported: the jump host does not accept this login method (it offers: {0})"
    )]
    ProxyAuthMethodsUnsupported(String),

    /// The user cancelled the server's login questions (keyboard-interactive).
    #[error("auth-cancelled: login cancelled")]
    AuthCancelled,

    /// No live SSH session is registered for the given id.
    #[error("no active session")]
    NoSession,

    /// No server profile matches the given id.
    #[error("unknown server")]
    UnknownServer,

    /// The database turned the user or the password down (ADR 0080): the
    /// frontend matches `db-auth-rejected` to ask for the password.
    #[error("db-auth-rejected: the database did not accept the user or the password")]
    DbAuthRejected,

    /// The SSH server would not open a channel to the database's address — its
    /// `AllowTcpForwarding`/`AllowStreamLocalForwarding`, or nothing listens there
    /// (`db-tunnel-refused: <address>: <what it said>`).
    #[error("db-tunnel-refused: {0}")]
    DbTunnelRefused(String),

    /// The database connection is gone — closed by the server, the network or
    /// its tab (`db-closed`). The console offers to connect again.
    #[error("db-closed: the connection to the database is closed")]
    DbClosed,

    /// No database of that id in the profile of the tab's server or of this
    /// computer (`unknown-database`).
    #[error("unknown-database: no such database in the profile")]
    UnknownDatabase,

    /// A statement is still running on this connection (`db-busy`).
    #[error("db-busy: a statement is still running on this connection")]
    DbBusy,

    /// A read-only connection, a statement that changes something, and no
    /// consent to lift the lock (`db-read-only`): the window asks and sends again.
    #[error("db-read-only: the statement needs read-only lifted")]
    DbReadOnly,

    /// The lock lifts for one statement; this one would keep it off (`db-lift-scope`).
    #[error("db-lift-scope: read-only lifts for one statement and this one would keep it lifted")]
    DbLiftScope,

    /// Not inside a transaction of the user's: lifting the lock, applying edits
    /// (`db-tx-open`).
    #[error("db-tx-open: end the open transaction first")]
    DbTxOpen,

    /// One statement at a time (`db-many-statements`).
    #[error("db-many-statements: one statement at a time")]
    DbManyStatements,

    /// Applying edits takes an UPDATE or a DELETE a row and nothing else (`db-not-an-edit`).
    #[error("db-not-an-edit: only a row's UPDATE or DELETE is applied")]
    DbNotAnEdit,

    /// A database of this computer named an address that is not this computer's
    /// (`db-not-local`, ADR 0080).
    #[error("db-not-local: a database of this computer is reached at its loopback or a socket")]
    DbNotLocal,

    /// A field of a database profile that cannot be used (`db-bad-profile`).
    #[error("db-bad-profile: the database profile has a field that cannot be used")]
    DbBadProfile,

    /// A statement was not stopped (`db-cancel-failed: <code>`): a code alone,
    /// never the server's words — a refusal is written to the diagnostics.
    #[error("db-cancel-failed: {0}")]
    DbCancelFailed(String),

    /// A Redis command that changes the state of this connection — a
    /// transaction, the protocol, a subscription or a reset (`db-redis-state`).
    /// vterm keeps the connection's state to itself: these run in redis-cli.
    #[error("db-redis-state: {0} changes the state of this connection and does not run here")]
    DbRedisState(String),

    /// The login a tab connects with was removed from its server's profile
    /// (`login-gone`, ADR 0074): the tab waits and says so, it does not guess
    /// another login.
    #[error("login-gone: this login is no longer in the server's profile")]
    LoginGone,

    /// The file changed on the server since the editor opened it (its current
    /// hash no longer matches the one the editor read). The frontend matches the
    /// `file-changed` marker to warn before overwriting prod config.
    #[error("file-changed: file modified on server since it was opened")]
    FileChangedOnServer,

    /// A drag-move target path already exists — or an upload's, when the caller
    /// did not say the file there may be replaced. Refused rather than clobbered;
    /// the frontend matches the `dest-exists` marker to show a name-conflict toast.
    #[error("dest-exists: a file or folder with that name already exists")]
    DestinationExists,

    /// SSH key generation targeted a path that already holds a key file, and the
    /// caller did not ask to overwrite. The frontend matches the `key-exists`
    /// marker to offer "overwrite" or "pick another name" (never a silent clobber).
    #[error("key-exists: a key file already exists at that path")]
    KeyExists,

    /// "Keep a .bak copy before overwriting" was on, but the copy could not be
    /// made — so the save was **abandoned before touching the target**. Writing
    /// anyway is precisely what the setting exists to prevent, and a green toast
    /// over an unbacked overwrite is worse than a refusal. The frontend matches
    /// the `backup-failed` marker to say so and offer the way out.
    #[error("backup-failed: could not create the .bak copy, nothing was written ({0})")]
    BackupFailed(String),

    /// A sync side (local or remote folder) could not be listed at all — missing,
    /// not a directory, or not readable. Distinct from "the folder is empty": an
    /// empty tree plans "upload everything" on push and, with delete-extraneous,
    /// "delete everything" on the other side. The frontend matches
    /// `sync-dir-unreadable`.
    #[error("sync-dir-unreadable: cannot read folder {0}")]
    SyncDirUnreadable(String),

    /// The server has neither `sha256sum` nor `shasum`, so its tree can't be
    /// hashed. Reported, never mistaken for an empty folder (`hash-tool-missing`).
    #[error("hash-tool-missing: neither sha256sum nor shasum is available on the server")]
    HashToolMissing,

    /// The remote hash listing ended without its completion marker (connection
    /// dropped, command killed). A partial tree is not a smaller tree
    /// (`hash-incomplete`).
    #[error("hash-incomplete: the server's file listing ended early")]
    HashIncomplete,

    /// `sudo` wants a password vterm does not have: a question to ask, not a
    /// failure (`sudo-password`). Says which saved password it already turned
    /// down this session (`nothing`/`saved`/`login`, ADR 0073).
    #[error("sudo-password: {0}")]
    SudoPasswordRequired(crate::sudo::Tried),

    /// `sudo` did not take the password it was given (`sudo-rejected`).
    #[error("sudo-rejected: sudo did not accept the password")]
    SudoPasswordRejected,

    /// `sudo` will not do it, whatever the password: no rights, the command not
    /// allowed, no `sudo`, a `requiretty`… (`sudo-refused: <why>: <what it said>`).
    #[error("sudo-refused: {why}: {said}")]
    SudoRefused {
        why: crate::sudo::Refusal,
        said: String,
    },

    /// `sudo` agrees, but the server has no `sftp-server` program to run under it
    /// (`sftp-server-missing`).
    #[error("sftp-server-missing: no sftp-server program found on the server")]
    SftpServerMissing,

    /// The user stopped a long operation (e.g. hashing a sync tree). Not a failure:
    /// the frontend matches `cancelled` and shows nothing.
    #[error("cancelled: stopped by the user")]
    Cancelled,

    /// A tab could not be moved to another window: that window never took it
    /// over — a new one did not load in time or was closed, an open one was gone,
    /// declined or was busy taking another tab. The tab stays where it was; the
    /// frontend matches `handoff-failed` (ADR 0017, 0018).
    #[error("handoff-failed: the other window did not take the tab over")]
    HandoffNotTaken,

    /// Same outcome, different cause: the terminal printed more than a handoff
    /// may hold while the other window was taking the tab (`handoff-overflow`).
    /// Nothing is lost — the output went to the window that still has the tab.
    #[error("handoff-overflow: the terminal is printing too fast to move it now")]
    HandoffOverflowed,

    /// Another sync run is already applying — in this window or another one. The
    /// rows of a run are keyed by path alone, so two at once would draw each
    /// other's progress (`sync-busy`).
    #[error("sync-busy: another synchronization is already running")]
    SyncBusy,

    /// Any other, message-carrying error (network, I/O, protocol, validation…).
    #[error("{0}")]
    Message(String),
}

pub type AppResult<T> = Result<T, AppError>;

impl From<String> for AppError {
    fn from(s: String) -> Self {
        AppError::Message(s)
    }
}

impl From<&str> for AppError {
    fn from(s: &str) -> Self {
        AppError::Message(s.to_string())
    }
}

impl From<std::io::Error> for AppError {
    fn from(e: std::io::Error) -> Self {
        AppError::Message(e.to_string())
    }
}

impl From<serde_json::Error> for AppError {
    fn from(e: serde_json::Error) -> Self {
        AppError::Message(e.to_string())
    }
}

// Tauri requires command error types to be `Serialize`. Serialize as the message
// string so the frontend keeps receiving a plain string (backward compatible).
impl Serialize for AppError {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_str(&self.to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn markers_are_present_in_display() {
        assert!(AppError::AuthRejected.to_string().contains("auth-rejected"));
        assert!(AppError::SudoPasswordRequired(crate::sudo::Tried::Nothing)
            .to_string()
            .starts_with("sudo-password:"));
        assert!(AppError::SudoPasswordRejected
            .to_string()
            .starts_with("sudo-rejected:"));
        assert_eq!(
            AppError::SudoRefused {
                why: crate::sudo::Refusal::NotAllowed,
                said: "no".into()
            }
            .to_string(),
            "sudo-refused: not-allowed: no"
        );
        assert_eq!(
            AppError::SudoPasswordRequired(crate::sudo::Tried::Login).to_string(),
            "sudo-password: login"
        );
        assert!(AppError::SftpServerMissing
            .to_string()
            .starts_with("sftp-server-missing:"));
        assert!(AppError::HostKeyRejected
            .to_string()
            .contains("host-key-rejected"));
        assert!(AppError::AuthMethodsUnsupported("publickey".into())
            .to_string()
            .starts_with("auth-unsupported:"));
        assert!(AppError::ProxyAuthMethodsUnsupported("publickey".into())
            .to_string()
            .starts_with("proxy-auth-unsupported:"));
        assert!(AppError::AuthCancelled
            .to_string()
            .contains("auth-cancelled"));
        assert!(AppError::ProxyAuthRejected
            .to_string()
            .contains("proxy-auth-rejected"));
        assert!(AppError::FileChangedOnServer
            .to_string()
            .contains("file-changed"));
        assert!(AppError::DestinationExists
            .to_string()
            .contains("dest-exists"));
        assert!(AppError::KeyExists.to_string().contains("key-exists"));
        let dir = AppError::SyncDirUnreadable("/srv/app".into()).to_string();
        assert!(dir.contains("sync-dir-unreadable") && dir.contains("/srv/app"));
        assert!(AppError::HashToolMissing
            .to_string()
            .contains("hash-tool-missing"));
        assert!(AppError::Cancelled.to_string().contains("cancelled"));
        assert!(AppError::HandoffNotTaken
            .to_string()
            .contains("handoff-failed"));
        assert!(AppError::HandoffOverflowed
            .to_string()
            .contains("handoff-overflow"));
        assert!(AppError::SyncBusy.to_string().contains("sync-busy"));
        assert!(AppError::HashIncomplete
            .to_string()
            .contains("hash-incomplete"));
        let backup = AppError::BackupFailed("permission denied".into()).to_string();
        assert!(backup.contains("backup-failed"));
        // The cause travels with it — "couldn't back up" alone is not actionable.
        assert!(backup.contains("permission denied"));
    }

    #[test]
    fn message_passthrough_and_conversions() {
        assert_eq!(AppError::from("boom").to_string(), "boom");
        assert_eq!(AppError::from("x".to_string()).to_string(), "x");
        let io = std::io::Error::new(std::io::ErrorKind::NotFound, "missing");
        assert!(AppError::from(io).to_string().contains("missing"));
    }

    #[test]
    fn serializes_as_plain_string() {
        let json = serde_json::to_string(&AppError::UnknownServer).unwrap();
        assert_eq!(json, "\"unknown server\"");
        let json = serde_json::to_string(&AppError::Message("oops".into())).unwrap();
        assert_eq!(json, "\"oops\"");
    }
}
