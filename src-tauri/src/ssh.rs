//! SSH session handling on top of `russh` (Phase 1).
//!
//! Flow: connect → password auth → open a session channel → request a PTY and a
//! shell → split the channel. The read half is driven by a background task that
//! forwards bytes to the frontend via Tauri events; the write half is kept in
//! the session registry so commands can send keystrokes and window resizes.

use crate::diag::Logged;
use crate::error::{AppError, AppResult};
use crate::fileuser::{self, FileUser, ShellUser};
use crate::kbdauth;
use crate::locks::Locked;
use crate::outgate::OutputGate;
use crate::store;
use async_http_proxy::{http_connect_tokio, http_connect_tokio_with_basic_auth};
use russh::client::{self, AuthResult, Handle, KeyboardInteractiveAuthResponse, Msg};
use russh::keys::{load_secret_key, PrivateKeyWithHashAlg, PublicKeyOrCertificate};
use russh::{ChannelMsg, ChannelWriteHalf, MethodKind, MethodSet};
use russh_sftp::client::SftpSession;
use std::sync::Arc;
use std::time::Duration;
use tauri::{AppHandle, Emitter};
use tokio::net::TcpStream;
use tokio::sync::Mutex;
use tokio::task::JoinHandle;
use tokio::time::timeout;
use tokio_socks::tcp::Socks5Stream;
use zeroize::Zeroizing;

/// After `KEEPALIVE_MAX` unanswered keepalives the connection is dropped
/// (so dead links — sleeping server, lost Wi-Fi — are detected).
const KEEPALIVE_MAX: usize = 3;

/// How long one step of opening a channel may take — the channel itself, the
/// command or subsystem it is asked for, the SFTP handshake. On a live link it
/// is a round trip; on a dead one russh waits until keepalive gives up (up to a
/// minute), and every command, poll and file call behind it waited with it: a
/// dropped link used to end in a burst of the same error from all of them.
pub const CHANNEL_STEP_TIMEOUT: Duration = Duration::from_secs(10);

/// A step of opening a channel, or an error named `what`: its own, or that the
/// server did not answer within [`CHANNEL_STEP_TIMEOUT`]. Every channel the app
/// opens goes through it (`every_channel_open_is_answered_in_time`).
pub(crate) async fn answered<T, E: std::fmt::Display>(
    step: impl std::future::Future<Output = Result<T, E>>,
    what: &str,
) -> AppResult<T> {
    answered_within(CHANNEL_STEP_TIMEOUT, step, what).await
}

async fn answered_within<T, E: std::fmt::Display>(
    limit: Duration,
    step: impl std::future::Future<Output = Result<T, E>>,
    what: &str,
) -> AppResult<T> {
    match timeout(limit, step).await {
        Ok(Ok(value)) => Ok(value),
        Ok(Err(e)) => Err(AppError::Message(format!("{what}: {e}"))),
        Err(_) => Err(AppError::Message(format!(
            "{what}: the server did not answer in {} s",
            limit.as_secs()
        ))),
    }
}

/// How vterm decides whether to trust a server's host key.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum HostKeyPolicy {
    /// Trust only a key already recorded for this host (reject unknown/changed).
    Strict,
    /// Trust-on-first-use: record an unknown key, but reject a changed one.
    TofuReject,
    /// Trust any key (insecure — original Phase 1 behavior).
    AcceptAny,
}

impl HostKeyPolicy {
    pub fn from_str(s: &str) -> Self {
        match s {
            "strict" => HostKeyPolicy::Strict,
            "accept" => HostKeyPolicy::AcceptAny,
            _ => HostKeyPolicy::TofuReject,
        }
    }
}

// Credential-rejection and host-key-rejection are typed as AppError::AuthRejected
// / AppError::HostKeyRejected (see error.rs); their Display strings carry the
// `auth-rejected` / `host-key-rejected` markers the frontend matches on.

/// Event name carrying live output chunks of a server-tool install (Phase 20.14).
/// Payload is a UTF-8 string chunk; the frontend appends it to the install dialog's
/// streaming console so a long `apt install` shows progress instead of a dead button.
pub fn install_output_event(session_id: &str) -> String {
    format!("install://out/{session_id}")
}

/// Event name carrying connection-phase progress for the connecting overlay.
/// Payloads mirror the sequential stages of [`connect`], so the UI shows a real
/// (not faux) step indicator. When a proxy is configured its own sub-phases are
/// emitted first: jump host → `"proxyConnecting"`, `"proxyAuthenticating"`,
/// `"proxyTunnel"`; SOCKS5/HTTP → `"proxyConnecting"`, `"proxyHandshake"`. Then
/// the target: `"connecting"` (TCP + SSH handshake), `"authenticating"`,
/// `"session"` (opening the channel / PTY / shell).
/// What the host key check decided, in words for the diagnostics: `known`,
/// `new, remembered`, `accepted (any)`, `rejected: changed`, `rejected: unknown`.
fn host_key_verdict(policy: HostKeyPolicy, known: Option<&str>, fingerprint: &str) -> &'static str {
    match (policy, known) {
        (HostKeyPolicy::AcceptAny, _) => "accepted (any)",
        (_, Some(k)) if k == fingerprint => "known",
        (_, Some(_)) => "rejected: changed",
        (HostKeyPolicy::TofuReject, None) => "new, remembered",
        (HostKeyPolicy::Strict, None) => "rejected: unknown",
    }
}

/// The proxy a connect goes through, as the diagnostics name it.
fn proxy_kind(proxy: &Option<Proxy>) -> &'static str {
    match proxy {
        None => "none",
        Some(Proxy::Jump(_)) => "jump",
        Some(Proxy::Socks5 { .. }) => "socks5",
        Some(Proxy::Http { .. }) => "http",
    }
}

pub fn phase_event(session_id: &str) -> String {
    format!("term://phase/{session_id}")
}

/// Client handler that verifies the server host key against vterm's own
/// `known_hosts.json` according to the configured policy.
struct ClientHandler {
    host: String,
    port: u16,
    policy: HostKeyPolicy,
    /// Where a `Remote` forwarding rule's server-side connections go (ADR
    /// 0088); `None` on a jump host's handler — it forwards nothing. Built
    /// before the connection, shared with the session it becomes.
    fwd: Option<Arc<crate::fwd::Inbound>>,
    /// The session this handler's connection becomes — names its diag events.
    fwd_sid: String,
}

/// Fingerprint to pin for a presented host key, or `None` to reject it.
///
/// A host *certificate* is rejected: trusting one means trusting its CA, and
/// vterm has no notion of trusted authorities. Pinning the key inside it would
/// silently skip the signature, validity and principal checks a certificate is
/// for. We never advertise certificate algorithms (`host_key_certificates` is
/// empty by default), so a conforming server does not send one.
fn host_key_fingerprint(presented: &PublicKeyOrCertificate) -> Option<String> {
    match presented {
        PublicKeyOrCertificate::PublicKey { key, .. } => {
            Some(key.fingerprint(Default::default()).to_string())
        }
        PublicKeyOrCertificate::Certificate(_) => None,
    }
}

impl client::Handler for ClientHandler {
    type Error = russh::Error;

    async fn check_server_key(
        &mut self,
        server_public_key: &PublicKeyOrCertificate,
    ) -> Result<bool, Self::Error> {
        let Some(fingerprint) = host_key_fingerprint(server_public_key) else {
            return Ok(false);
        };
        let id = format!("{}:{}", self.host, self.port);
        let known = store::known_host_key(&id);
        let verdict = host_key_verdict(self.policy, known.as_deref(), &fingerprint);
        match verdict {
            "rejected: changed" => tracing::warn!(
                source = "connection",
                code = "host-key-changed",
                host = %id,
                fingerprint = %fingerprint,
                "host key {verdict}: it is not the key this server had"
            ),
            "rejected: unknown" => tracing::warn!(
                source = "connection",
                code = "host-key-unknown",
                host = %id,
                fingerprint = %fingerprint,
                "host key {verdict}: strict checking accepts only a known key"
            ),
            _ => tracing::debug!(source = "connection", host = %id, "host key {verdict}"),
        }
        let trusted = match self.policy {
            HostKeyPolicy::AcceptAny => {
                store::remember_host_key(&id, &fingerprint);
                true
            }
            HostKeyPolicy::Strict => known.as_deref() == Some(fingerprint.as_str()),
            HostKeyPolicy::TofuReject => match known {
                None => {
                    store::remember_host_key(&id, &fingerprint);
                    true
                }
                Some(existing) => existing == fingerprint,
            },
        };
        Ok(trusted)
    }

    /// A connection the server handed back through a `Remote` forwarding rule
    /// (ADR 0088): its destination is where that rule said, and the relay goes
    /// to it on this machine. A port no rule owns is declined — dropping the
    /// reply is russh's "administratively prohibited".
    async fn server_channel_open_forwarded_tcpip(
        &mut self,
        channel: russh::Channel<Msg>,
        connected_address: &str,
        connected_port: u32,
        originator_address: &str,
        _originator_port: u32,
        reply: russh::client::ChannelOpenHandle,
        _session: &mut client::Session,
    ) -> Result<(), Self::Error> {
        let sid = self.fwd_sid.clone();
        match self
            .fwd
            .as_ref()
            .and_then(|inbound| inbound.dest_for(connected_port))
        {
            Some((host, port)) => {
                reply.accept().await;
                tracing::debug!(
                    source = "fwd",
                    sid,
                    port = connected_port,
                    from = originator_address,
                    "a reverse rule's connection came back from the server"
                );
                tokio::spawn(crate::fwd::relay_inbound(channel, host, port, sid));
            }
            None => {
                tracing::debug!(
                    source = "fwd",
                    sid,
                    port = connected_port,
                    bound = connected_address,
                    "the server handed back a connection no rule owns: declined"
                );
                drop(reply);
            }
        }
        Ok(())
    }
}

/// A live SSH session: the channel write half plus the handles that must stay
/// alive for the connection and the reader task to keep running.
pub struct SshSession {
    write: ChannelWriteHalf<Msg>,
    handle: Handle<ClientHandler>,
    reader: JoinHandle<()>,
    /// Lazily-opened SFTP subsystem on the same SSH connection.
    sftp: Mutex<Option<Arc<SftpSession>>>,
    /// Whom that SFTP works as, when not the login user (`sudo`, ADR 0047).
    file_user: std::sync::Mutex<Option<FileUser>>,
    /// What sudo took on this connection and which saved passwords it turned
    /// down (ADR 0073): dies with the session, and the window never holds it.
    sudo: Mutex<crate::sudo::SudoMemo>,
    /// Active session recorder, if recording (shared with the reader task).
    recorder: Arc<std::sync::Mutex<Option<crate::recording::Recorder>>>,
    /// Where the shell's output goes — the windows, or a handoff's hold (ADR 0017).
    gate: Arc<OutputGate>,
    /// The proxy/jump host connection, when this session is tunneled through one.
    /// Held only to keep it alive — dropping it closes the underlying tunnel.
    _proxy_handle: Option<Handle<ClientHandler>>,
    /// Where this session's `Remote` rules' server-side connections go (ADR
    /// 0088) — the same map its `ClientHandler` holds.
    inbound: Arc<crate::fwd::Inbound>,
}

impl SshSession {
    /// The gate this session's terminal output goes through.
    pub fn gate(&self) -> &Arc<OutputGate> {
        &self.gate
    }

    /// Send user keystrokes to the remote shell (recording input first if active).
    pub async fn write_input(&self, data: Vec<u8>) -> AppResult<()> {
        if let Some(r) = self.recorder.locked().as_mut() {
            r.input(&data);
        }
        self.write
            .data_bytes(data)
            .await
            .map_err(|e| format!("write failed: {e}").into())
    }

    /// Begin recording on this session.
    pub fn begin_recording(&self, rec: crate::recording::Recorder) {
        *self.recorder.locked() = Some(rec);
    }

    /// Stop recording; returns the file path if a recording was active.
    pub fn end_recording(&self) -> Option<std::path::PathBuf> {
        self.recorder
            .locked()
            .take()
            .map(|r| r.path().to_path_buf())
    }

    /// Pause or resume the active recording (no-op if not recording).
    pub fn set_recording_paused(&self, paused: bool) {
        if let Some(rec) = self.recorder.locked().as_mut() {
            rec.set_paused(paused);
        }
    }

    /// Write an audit annotation into the active recording (no-op if not recording).
    pub fn annotate_recording(&self, text: &str) {
        if let Some(rec) = self.recorder.locked().as_mut() {
            rec.annotate(text);
        }
    }

    /// Inform the remote PTY of a new terminal size.
    pub async fn resize(&self, cols: u32, rows: u32) -> AppResult<()> {
        self.write
            .window_change(cols, rows, 0, 0)
            .await
            .map_err(|e| format!("resize failed: {e}").into())
    }

    /// Get (opening on first use) the SFTP session over this connection.
    pub async fn sftp(&self) -> AppResult<Arc<SftpSession>> {
        let mut guard = self.sftp.lock().await;
        if let Some(s) = guard.as_ref() {
            return Ok(s.clone());
        }
        let channel = answered(
            self.handle.channel_open_session(),
            "could not open SFTP channel",
        )
        .await?;
        answered(
            channel.request_subsystem(true, "sftp"),
            "SFTP subsystem request failed",
        )
        .await?;
        let session = answered(SftpSession::new(channel.into_stream()), "SFTP init failed").await?;
        let arc = Arc::new(session);
        *guard = Some(arc.clone());
        Ok(arc)
    }

    /// Who the terminal is now and whom the file panel works as (ADR 0047).
    pub async fn shell_user(&self) -> AppResult<ShellUser> {
        let probe = self.exec_captured(fileuser::TREE_PROBE, 10).await?;
        let files = self.file_user.locked().as_ref().map(|u| u.user.clone());
        Ok(fileuser::report(&probe.stdout, files))
    }

    /// From now on the file panel works as `user`, through `sudo`. Refused, it stays
    /// as it was; a job already running goes on as whom it started under, holding
    /// its own session.
    pub async fn sftp_as(&self, user: &str, password: Option<Zeroizing<String>>) -> AppResult<()> {
        let mut guard = self.sftp.lock().await;
        let opened =
            fileuser::open_as(&self.handle, user, password.as_deref().map(String::as_str)).await?;
        *self.file_user.locked() = Some(FileUser {
            user: user.to_string(),
            password,
        });
        *guard = Some(Arc::new(opened));
        Ok(())
    }

    /// What is known of sudo here before any password is tried (ADR 0073).
    /// `saved` says whether a saved sudo and a saved login password exist.
    pub async fn sudo_route(
        &self,
        saved: impl FnOnce() -> (bool, bool),
    ) -> AppResult<crate::sudo::Route> {
        crate::sudo::route(&self.handle, &self.sudo, saved).await
    }

    /// The password sudo takes here — typed, remembered or saved — or why none.
    pub async fn sudo_resolve(
        &self,
        saved: impl FnOnce() -> crate::sudo::Saved,
        typed: Option<Zeroizing<String>>,
    ) -> AppResult<(Option<Zeroizing<String>>, crate::sudo::Via)> {
        crate::sudo::resolve(&self.handle, &self.sudo, saved, typed).await
    }

    /// The credential sudo took this session, without asking anything.
    pub async fn sudo_taken(&self) -> Option<(Option<Zeroizing<String>>, crate::sudo::Via)> {
        self.sudo.lock().await.taken()
    }

    /// sudo turned the remembered credential down: forget it.
    pub async fn sudo_drop_taken(&self) {
        self.sudo.lock().await.drop_taken();
    }

    /// Back to the login user: the next use opens the `sftp` subsystem again.
    pub async fn sftp_as_login_user(&self) {
        let mut guard = self.sftp.lock().await;
        *self.file_user.locked() = None;
        *guard = None;
    }

    /// A file command as whom the file panel works as, and what goes on its stdin.
    fn file_command(&self, command: &str) -> (String, Zeroizing<Vec<u8>>) {
        match self.file_user.locked().as_ref() {
            Some(user) => (user.command(command), user.stdin()),
            None => (command.to_string(), Zeroizing::new(Vec::new())),
        }
    }

    /// [`run_command`](Self::run_command) for what the file panel does as a command
    /// rather than over SFTP: it must see what the panel sees.
    pub async fn run_file_command(&self, command: &str) -> AppResult<String> {
        let (command, stdin) = self.file_command(command);
        self.run_command_stdin(&command, &stdin).await
    }

    /// [`run_command_streaming`](Self::run_command_streaming), the same way.
    pub async fn run_file_command_streaming(
        &self,
        command: &str,
        on_data: impl FnMut(&[u8]),
    ) -> AppResult<()> {
        let (command, stdin) = self.file_command(command);
        self.run_command_stdin_only_stdout(&command, &stdin, on_data)
            .await
    }

    /// [`exec_captured`](Self::exec_captured), the same way.
    pub async fn exec_file_captured(
        &self,
        command: &str,
        timeout_secs: u64,
    ) -> AppResult<ExecOutcome> {
        let (command, stdin) = self.file_command(command);
        self.exec_captured_stdin(&command, &stdin, timeout_secs)
            .await
    }

    /// Run a one-shot command on a dedicated exec channel and return its stdout.
    /// Used for lightweight metric polling without disturbing the interactive shell.
    pub async fn run_command(&self, command: &str) -> AppResult<String> {
        let mut out: Vec<u8> = Vec::new();
        self.run_command_streaming(command, |chunk| out.extend_from_slice(chunk))
            .await?;
        Ok(String::from_utf8_lossy(&out).into_owned())
    }

    /// [`run_command`](Self::run_command), handing each stdout chunk to `on_data`
    /// as it arrives — for a long command whose progress the UI shows (hashing a
    /// sync tree counts output lines). Chunks split lines arbitrarily.
    pub async fn run_command_streaming(
        &self,
        command: &str,
        on_data: impl FnMut(&[u8]),
    ) -> AppResult<()> {
        self.run_command_stdin_only_stdout(command, &[], on_data)
            .await
    }

    /// The body of [`run_command_streaming`](Self::run_command_streaming), with
    /// `stdin` written first (then EOF) when there is any. Only stdout is handed on.
    async fn run_command_stdin_only_stdout(
        &self,
        command: &str,
        stdin: &[u8],
        mut on_data: impl FnMut(&[u8]),
    ) -> AppResult<()> {
        let mut channel =
            answered(self.handle.channel_open_session(), "exec channel failed").await?;
        answered(channel.exec(true, command.as_bytes()), "exec failed").await?;
        if !stdin.is_empty() {
            channel
                .data(stdin)
                .await
                .map_err(|e| format!("stdin write failed: {e}"))?;
            channel
                .eof()
                .await
                .log_debug("connection", "the end of input was not sent to the server");
        }
        loop {
            match channel.wait().await {
                Some(ChannelMsg::Data { data }) => on_data(&data),
                Some(ChannelMsg::Eof) | Some(ChannelMsg::Close) | None => break,
                _ => {}
            }
        }
        Ok(())
    }

    /// Like [`run_command`](Self::run_command) but writes `stdin` to the command
    /// first (then EOF). Used to feed a `sudo -S` password without it appearing in
    /// the process list. Only stdout is collected.
    pub async fn run_command_stdin(&self, command: &str, stdin: &[u8]) -> AppResult<String> {
        let mut channel =
            answered(self.handle.channel_open_session(), "exec channel failed").await?;
        answered(channel.exec(true, command.as_bytes()), "exec failed").await?;
        if !stdin.is_empty() {
            channel
                .data(stdin)
                .await
                .map_err(|e| format!("stdin write failed: {e}"))?;
            channel
                .eof()
                .await
                .log_debug("connection", "the end of input was not sent to the server");
        }
        let mut out: Vec<u8> = Vec::new();
        loop {
            match channel.wait().await {
                Some(ChannelMsg::Data { data }) => out.extend_from_slice(&data),
                Some(ChannelMsg::Eof) | Some(ChannelMsg::Close) | None => break,
                _ => {}
            }
        }
        Ok(String::from_utf8_lossy(&out).into_owned())
    }

    /// Like [`run_command_stdin`](Self::run_command_stdin) but invokes `on_chunk`
    /// with each output chunk as it arrives, so callers can stream progress live
    /// (server-tool install console, Phase 20.14). Still accumulates and returns the
    /// full output so the one-shot contract is preserved. The command is expected to
    /// merge stderr into stdout (`2>&1`); `ExtendedData` is folded in for safety.
    pub async fn run_command_stdin_streaming<F: FnMut(&[u8])>(
        &self,
        command: &str,
        stdin: &[u8],
        mut on_chunk: F,
    ) -> AppResult<String> {
        let mut channel =
            answered(self.handle.channel_open_session(), "exec channel failed").await?;
        answered(channel.exec(true, command.as_bytes()), "exec failed").await?;
        if !stdin.is_empty() {
            channel
                .data(stdin)
                .await
                .map_err(|e| format!("stdin write failed: {e}"))?;
            channel
                .eof()
                .await
                .log_debug("connection", "the end of input was not sent to the server");
        }
        let mut out: Vec<u8> = Vec::new();
        loop {
            match channel.wait().await {
                Some(ChannelMsg::Data { data }) | Some(ChannelMsg::ExtendedData { data, .. }) => {
                    on_chunk(&data);
                    out.extend_from_slice(&data);
                }
                Some(ChannelMsg::Eof) | Some(ChannelMsg::Close) | None => break,
                _ => {}
            }
        }
        Ok(String::from_utf8_lossy(&out).into_owned())
    }

    /// Run a command on a dedicated exec channel, capturing stdout, stderr and the
    /// exit code, bounded by `timeout_secs`. Used by the AI dialog/agent loop
    /// (17.8): a clean, deterministic result to feed back to the model. Stateless
    /// between calls (its own shell — no shared cwd/env with the interactive PTY).
    pub async fn exec_captured(&self, command: &str, timeout_secs: u64) -> AppResult<ExecOutcome> {
        self.exec_captured_until(command, timeout_secs, None).await
    }

    /// [`exec_captured`](Self::exec_captured) that the user can stop (ADR 0032):
    /// once `cancel` is set the remote command gets `SIGTERM` and its channel is
    /// closed — a stopped subnet sweep must not keep connecting from the server —
    /// and the call returns [`AppError::Cancelled`] without waiting for it.
    pub async fn exec_captured_until(
        &self,
        command: &str,
        timeout_secs: u64,
        cancel: Option<&std::sync::atomic::AtomicBool>,
    ) -> AppResult<ExecOutcome> {
        exec_on(&self.handle, command, &[], timeout_secs, cancel).await
    }

    /// Like [`exec_captured`](Self::exec_captured) but writes `stdin` to the
    /// command first (then EOF). Used for `docker login --password-stdin` (Phase
    /// 36) so the registry password reaches docker over the encrypted channel
    /// without ever appearing on a command line, while still capturing
    /// stdout/stderr/exit so login success/failure is known.
    pub async fn exec_captured_stdin(
        &self,
        command: &str,
        stdin: &[u8],
        timeout_secs: u64,
    ) -> AppResult<ExecOutcome> {
        exec_on(&self.handle, command, stdin, timeout_secs, None).await
    }

    /// [`exec_captured_stdin`](Self::exec_captured_stdin) the user can stop, like
    /// [`exec_captured_until`](Self::exec_captured_until): a recipe run on a
    /// server (ADR 0071) gets its script on stdin and a stop button.
    pub async fn exec_captured_stdin_until(
        &self,
        command: &str,
        stdin: &[u8],
        timeout_secs: u64,
        cancel: &std::sync::atomic::AtomicBool,
    ) -> AppResult<ExecOutcome> {
        exec_on(&self.handle, command, stdin, timeout_secs, Some(cancel)).await
    }

    /// A long-lived exec channel running `command` (a language server, ADR 0079):
    /// the caller splits it, writes requests to its stdin and reads its stdout
    /// until it ends. Opened under the same deadline as every other channel.
    pub async fn exec_channel(&self, command: &str) -> AppResult<russh::Channel<client::Msg>> {
        let channel = answered(self.handle.channel_open_session(), "exec channel failed").await?;
        answered(channel.exec(true, command.as_bytes()), "exec failed").await?;
        Ok(channel)
    }

    /// A channel to `host:port` as the server sees it (`direct-tcpip`, ADR 0080):
    /// a database the server reaches, spoken to through this connection — no
    /// socket opens on this computer.
    pub async fn direct_tcpip(
        &self,
        host: &str,
        port: u16,
    ) -> AppResult<russh::Channel<client::Msg>> {
        answered(
            self.handle.channel_open_direct_tcpip(
                host.to_string(),
                u32::from(port),
                "127.0.0.1",
                0,
            ),
            &format!("{host}:{port}"),
        )
        .await
    }

    /// A channel to a unix socket on the server (`direct-streamlocal@openssh.com`,
    /// ADR 0080): a database listening on a socket file there.
    pub async fn direct_streamlocal(&self, path: &str) -> AppResult<russh::Channel<client::Msg>> {
        answered(
            self.handle
                .channel_open_direct_streamlocal(path.to_string()),
            path,
        )
        .await
    }

    /// Push bytes into the active recording as output (no-op if not recording).
    /// Used to mirror AI-executed commands into the session recording (17.8).
    pub fn record_output(&self, data: &[u8]) {
        if let Some(r) = self.recorder.locked().as_mut() {
            r.output(data);
        }
    }

    /// The `Remote` rules' destinations on this machine (ADR 0088): where the
    /// `ClientHandler` sends the connections the server hands back.
    pub fn inbound(&self) -> &Arc<crate::fwd::Inbound> {
        &self.inbound
    }

    /// Ask the server to listen for a `Remote` rule (`tcpip-forward`, ADR
    /// 0088). Answered in time like every channel step; a refusal carries the
    /// rule's failure, not the session's.
    pub(crate) async fn forward_listen(&self, bind: &str, port: u16) -> AppResult<()> {
        answered(
            self.handle.tcpip_forward(bind.to_string(), u32::from(port)),
            &format!("forward {bind}:{port} refused"),
        )
        .await
        .map(|_| ())
    }

    /// Take the server's listener for a `Remote` rule back (`cancel-tcpip-forward`).
    /// Its failure is only said: the connection is going or gone anyway.
    pub(crate) async fn forward_cancel(&self, bind: &str, port: u16) {
        answered(
            self.handle
                .cancel_tcpip_forward(bind.to_string(), u32::from(port)),
            &format!("forward {bind}:{port} was not cancelled"),
        )
        .await
        .map(|_| ())
        .log_debug("fwd", "cancelling the server's listener said no");
    }
}

/// The body of [`SshSession::exec_captured_until`] and
/// [`SshSession::exec_captured_stdin`] (`stdin` written first, then EOF), over a
/// bare client handle so the live tests can drive it against a real sshd.
pub(crate) async fn exec_on<H: client::Handler>(
    handle: &Handle<H>,
    command: &str,
    stdin: &[u8],
    timeout_secs: u64,
    cancel: Option<&std::sync::atomic::AtomicBool>,
) -> AppResult<ExecOutcome> {
    let mut channel = answered(handle.channel_open_session(), "exec channel failed").await?;
    answered(channel.exec(true, command.as_bytes()), "exec failed").await?;
    if !stdin.is_empty() {
        channel
            .data(stdin)
            .await
            .map_err(|e| format!("stdin write failed: {e}"))?;
        channel
            .eof()
            .await
            .log_debug("connection", "the end of input was not sent to the server");
    }

    let mut out: Vec<u8> = Vec::new();
    let mut err: Vec<u8> = Vec::new();
    let mut code: Option<i32> = None;
    let mut stopped = false;
    let stop = |c: Option<&std::sync::atomic::AtomicBool>| {
        c.is_some_and(|f| f.load(std::sync::atomic::Ordering::Relaxed))
    };
    let collect = async {
        // OpenSSH sends EOF, then the exit status, then CLOSE: stopping at EOF
        // lost the exit code about half the time (it read -1). After EOF the
        // output is whole; the code is waited for briefly, not forever — a
        // server that never sends it still answers within the grace.
        let mut eof_at: Option<tokio::time::Instant> = None;
        loop {
            let grace = async {
                match eof_at {
                    Some(at) => tokio::time::sleep_until(at + EXIT_STATUS_GRACE).await,
                    None => std::future::pending().await,
                }
            };
            let msg = tokio::select! {
                m = channel.wait() => m,
                _ = grace => break,
                _ = tokio::time::sleep(Duration::from_millis(100)), if cancel.is_some() => {
                    if stop(cancel) {
                        stopped = true;
                        break;
                    }
                    continue;
                }
            };
            match msg {
                Some(ChannelMsg::Data { data }) => out.extend_from_slice(&data),
                Some(ChannelMsg::ExtendedData { data, ext }) => {
                    // ext == 1 is stderr; anything else joins stdout.
                    if ext == 1 {
                        err.extend_from_slice(&data);
                    } else {
                        out.extend_from_slice(&data);
                    }
                }
                Some(ChannelMsg::ExitStatus { exit_status }) => {
                    code = Some(exit_status as i32);
                    if eof_at.is_some() {
                        break;
                    }
                }
                Some(ChannelMsg::Eof) => {
                    if code.is_some() {
                        break;
                    }
                    eof_at = Some(tokio::time::Instant::now());
                }
                Some(ChannelMsg::Close) | None => break,
                _ => {}
            }
        }
    };

    let timed_out = timeout(Duration::from_secs(timeout_secs.max(1)), collect)
        .await
        .is_err();
    if stopped {
        // Best effort: an sshd without signal support still closes the pipes,
        // and the script dies on its next write.
        channel
            .signal(russh::Sig::TERM)
            .await
            .log_debug("connection", "the stop signal was not sent to the server");
        channel
            .close()
            .await
            .log_debug("connection", "the channel was not closed cleanly");
        return Err(AppError::Cancelled);
    }
    if timed_out {
        channel
            .close()
            .await
            .log_debug("connection", "the channel was not closed cleanly");
    }
    Ok(ExecOutcome {
        stdout: String::from_utf8_lossy(&out).into_owned(),
        stderr: String::from_utf8_lossy(&err).into_owned(),
        exit_code: code.unwrap_or(-1),
        timed_out,
    })
}

/// How long [`exec_on`] waits for the exit status once the output has ended.
const EXIT_STATUS_GRACE: Duration = Duration::from_secs(2);

/// Result of [`SshSession::exec_captured`].
pub struct ExecOutcome {
    pub stdout: String,
    pub stderr: String,
    pub exit_code: i32,
    pub timed_out: bool,
}

impl Drop for SshSession {
    fn drop(&mut self) {
        // Stop the reader task; dropping `_handle` closes the SSH connection.
        self.reader.abort();
        self.gate.shut();
    }
}

/// Best-effort check whether a private key file is passphrase-protected
/// (so the UI knows whether to prompt). A missing/invalid file also returns
/// `true`, letting the real error surface at connect time.
pub fn key_is_encrypted(path: &str) -> bool {
    load_secret_key(path, None).is_err()
}

/// Standard OpenSSH private-key filenames, in the order `ssh(1)` itself tries
/// them (most modern/preferred first). Lives under `~/.ssh/` on every platform —
/// macOS/Linux use `$HOME/.ssh`, Windows OpenSSH uses `%USERPROFILE%\.ssh`.
const DEFAULT_KEY_NAMES: &[&str] = &[
    "id_ed25519",
    "id_ecdsa_sk",
    "id_ed25519_sk",
    "id_ecdsa",
    "id_rsa",
    "id_dsa",
];

/// First existing private key inside `ssh_dir`, by OpenSSH preference order.
/// Split out from [`default_key_path`] so it can be unit-tested against a tmp dir.
fn find_default_key(ssh_dir: &std::path::Path) -> Option<String> {
    DEFAULT_KEY_NAMES
        .iter()
        .map(|name| ssh_dir.join(name))
        .find(|p| p.is_file())
        .and_then(|p| p.to_str().map(str::to_string))
}

/// Locate a default private key in the user's `~/.ssh/` directory, used when a
/// server is set to key auth but has no explicit key path. `None` if there is no
/// home directory or `~/.ssh` holds no recognized key.
pub fn default_key_path() -> Option<String> {
    let home = directories::UserDirs::new()?.home_dir().to_path_buf();
    find_default_key(&home.join(".ssh"))
}

/// Decide which key file to authenticate with: the explicit per-server path when
/// set (and non-blank), otherwise a default discovered via `fallback`.
fn pick_key_path(
    explicit: Option<&str>,
    fallback: impl FnOnce() -> Option<String>,
) -> Option<String> {
    match explicit {
        Some(p) if !p.trim().is_empty() => Some(p.to_string()),
        _ => fallback(),
    }
}

/// Resolve the key path for a server: explicit path if present, else a default
/// from `~/.ssh/`.
pub fn resolve_key_path(explicit: Option<&str>) -> Option<String> {
    pick_key_path(explicit, default_key_path)
}

/// What to authenticate with. Secret material is wrapped in `Zeroizing` so
/// vterm's in-memory copy is wiped when the credential is dropped.
pub enum Credential {
    Password(Zeroizing<String>),
    Key {
        path: String,
        passphrase: Option<Zeroizing<String>>,
    },
}

/// A jump host to tunnel the real connection through (SSH ProxyJump). vterm first
/// connects and authenticates here, then opens a `direct-tcpip` channel to the
/// target and runs the real SSH session over it.
pub struct ProxyJump {
    pub host: String,
    pub port: u16,
    pub username: String,
    pub cred: Credential,
}

/// Optional basic auth for a "dumb" TCP proxy (SOCKS5 / HTTP CONNECT): a
/// username with an optional password. `None` username → connect without auth.
pub struct ProxyTcpAuth {
    pub username: Option<String>,
    pub password: Option<Zeroizing<String>>,
}

/// A proxy to reach the target server through. `Jump` tunnels via an intermediate
/// SSH server (`direct-tcpip`); `Socks5`/`Http` route the target TCP connection
/// through a generic proxy. All three produce a byte stream the real SSH session
/// then runs over via `connect_stream`.
pub enum Proxy {
    Jump(ProxyJump),
    Socks5 {
        host: String,
        port: u16,
        auth: ProxyTcpAuth,
    },
    Http {
        host: String,
        port: u16,
        auth: ProxyTcpAuth,
    },
}

/// Tunables passed from the frontend Settings panel, plus the initial PTY size.
pub struct ConnectOptions {
    pub term_type: String,
    pub connect_timeout: Duration,
    pub keepalive_interval: Duration,
    pub host_key_policy: HostKeyPolicy,
    /// Initial terminal size for the shell's PTY request.
    pub cols: u32,
    pub rows: u32,
    /// Optional proxy to reach the server through (None → connect directly).
    pub proxy: Option<Proxy>,
}

/// The generic "connection timed out" error, shared by direct and proxied paths.
fn conn_timeout(d: Duration) -> AppError {
    AppError::Message(format!("connection timed out after {}s", d.as_secs()))
}

/// Open a plain TCP connection to a SOCKS5/HTTP proxy. Kept separate from the
/// proxy handshake so each is its own observable phase (`proxyConnecting` then
/// `proxyHandshake`) — the connecting overlay shows real, not faux, sub-steps.
async fn proxy_tcp_connect(host: &str, port: u16, timeout_dur: Duration) -> AppResult<TcpStream> {
    timeout(timeout_dur, TcpStream::connect((host, port)))
        .await
        .map_err(|_| {
            AppError::Message(format!(
                "proxy connection timed out after {}s",
                timeout_dur.as_secs()
            ))
        })?
        .map_err(|e| AppError::Message(format!("proxy connection failed: {e}")))
}

/// SOCKS5 negotiation over an already-connected `socket` (optional user/pass
/// auth). The returned stream is what the SSH session runs over.
async fn socks5_negotiate(
    socket: TcpStream,
    target_host: &str,
    target_port: u16,
    auth: &ProxyTcpAuth,
    timeout_dur: Duration,
) -> AppResult<Socks5Stream<TcpStream>> {
    let target = (target_host, target_port);
    let negotiate = async {
        match &auth.username {
            Some(user) => {
                let pass = auth.password.as_deref().map(|p| p.as_str()).unwrap_or("");
                Socks5Stream::connect_with_password_and_socket(socket, target, user, pass).await
            }
            None => Socks5Stream::connect_with_socket(socket, target).await,
        }
    };
    timeout(timeout_dur, negotiate)
        .await
        .map_err(|_| {
            AppError::Message(format!(
                "SOCKS5 handshake timed out after {}s",
                timeout_dur.as_secs()
            ))
        })?
        .map_err(|e| AppError::Message(format!("SOCKS5 proxy failed: {e}")))
}

/// HTTP CONNECT handshake over an already-connected `socket` (optional basic
/// auth). The returned stream is what the SSH session runs over.
async fn http_negotiate(
    mut socket: TcpStream,
    target_host: &str,
    target_port: u16,
    auth: &ProxyTcpAuth,
    timeout_dur: Duration,
) -> AppResult<TcpStream> {
    let negotiate = async {
        match &auth.username {
            Some(user) => {
                let pass = auth.password.as_deref().map(|p| p.as_str()).unwrap_or("");
                http_connect_tokio_with_basic_auth(
                    &mut socket,
                    target_host,
                    target_port,
                    user,
                    pass,
                )
                .await
            }
            None => http_connect_tokio(&mut socket, target_host, target_port).await,
        }
        .map_err(|e| AppError::Message(format!("HTTP CONNECT failed: {e}")))?;
        Ok::<TcpStream, AppError>(socket)
    };
    timeout(timeout_dur, negotiate).await.map_err(|_| {
        AppError::Message(format!(
            "HTTP CONNECT timed out after {}s",
            timeout_dur.as_secs()
        ))
    })?
}

/// Map a russh handshake error to a typed `AppError`, recognizing a rejected host
/// key (russh reports it as a generic handshake error).
fn map_handshake_err(e: russh::Error) -> AppError {
    let msg = e.to_string();
    if msg.contains("UnknownKey") || msg.to_lowercase().contains("key") {
        AppError::HostKeyRejected
    } else {
        AppError::Message(format!("connection failed: {e}"))
    }
}

/// Who is logging in, for the keyboard-interactive questions shown to the user.
struct AuthCtx<'a, A: kbdauth::Asker> {
    /// "server" (the target) or "proxy" (the jump host).
    stage: &'static str,
    host: &'a str,
    asker: &'a A,
}

/// How a login ended short of success.
#[derive(Debug, PartialEq, Eq)]
enum AuthOutcome {
    Success,
    /// The credential (or an answer) was refused.
    Rejected,
    /// Nothing vterm can log in with is offered; the server's methods, listed.
    Unsupported(String),
}

fn method_names(methods: &MethodSet) -> String {
    let names: Vec<&str> = methods.iter().map(<&str>::from).collect();
    if names.is_empty() {
        "none".into()
    } else {
        names.join(", ")
    }
}

/// Authenticate an open SSH transport with a password or public key, falling
/// back to `keyboard-interactive` where the server asks for it (v1.0.38):
///
/// * a password the server won't take as `password` (the method is off — UniFi,
///   many PAM setups) is given as the answer to its password question instead;
/// * a login the server accepts only partially (`partial_success`: key or
///   password, then a one-time code) continues with its questions, answered by
///   the user — the password is never sent a second time;
/// * a server that offers nothing usable is `Unsupported`, not "wrong password".
///
/// Shared by the target connection and the proxy/jump host so both honour the
/// same timeout, key handling and questions.
async fn authenticate<H: client::Handler, A: kbdauth::Asker>(
    handle: &mut Handle<H>,
    username: &str,
    cred: Credential,
    timeout_dur: Duration,
    ctx: &AuthCtx<'_, A>,
) -> AppResult<AuthOutcome> {
    let (first, password) = match cred {
        Credential::Password(password) => {
            let res = timeout(
                timeout_dur,
                handle.authenticate_password(username, password.to_string()),
            )
            .await
            .map_err(|_| "authentication timed out".to_string())?
            .map_err(|e| format!("authentication error: {e}"))?;
            (res, Some(password))
        }

        Credential::Key { path, passphrase } => {
            let key = load_secret_key(&path, passphrase.as_ref().map(|p| p.as_str()))
                .map_err(|e| format!("could not load key {path}: {e}"))?;
            // RSA needs a modern signature hash; the server tells us which it accepts.
            let hash_alg = if key.algorithm().is_rsa() {
                handle
                    .best_supported_rsa_hash()
                    .await
                    .ok()
                    .flatten()
                    .flatten()
            } else {
                None
            };
            let key = PrivateKeyWithHashAlg::new(Arc::new(key), hash_alg);
            let res = timeout(timeout_dur, handle.authenticate_publickey(username, key))
                .await
                .map_err(|_| "authentication timed out".to_string())?
                .map_err(|e| format!("authentication error: {e}"))?;
            (res, None)
        }
    };
    let (remaining, partial) = match first {
        AuthResult::Success => return Ok(AuthOutcome::Success),
        AuthResult::Failure {
            remaining_methods,
            partial_success,
        } => (remaining_methods, partial_success),
    };
    match kbdauth::after_first(&remaining, partial, password.is_some()) {
        kbdauth::AfterFirst::Questions => {
            keyboard_interactive(handle, username, None, timeout_dur, ctx).await
        }
        kbdauth::AfterFirst::QuestionsWithPassword => {
            keyboard_interactive(handle, username, password, timeout_dur, ctx).await
        }
        kbdauth::AfterFirst::Rejected => Ok(AuthOutcome::Rejected),
        kbdauth::AfterFirst::Unsupported => Ok(AuthOutcome::Unsupported(method_names(&remaining))),
    }
}

/// The `keyboard-interactive` exchange: rounds of questions until the server
/// says yes or no. Who answers what is [`kbdauth::plan`]; what the user is asked
/// goes through [`kbdauth::ask`] (no timeout on that wait — see kbdauth.rs).
async fn keyboard_interactive<H: client::Handler, A: kbdauth::Asker>(
    handle: &mut Handle<H>,
    username: &str,
    password: Option<Zeroizing<String>>,
    timeout_dur: Duration,
    ctx: &AuthCtx<'_, A>,
) -> AppResult<AuthOutcome> {
    let server_err = |e: russh::Error| AppError::Message(format!("authentication error: {e}"));
    let slow = |_| AppError::Message("authentication timed out".into());
    let mut resp = timeout(
        timeout_dur,
        handle.authenticate_keyboard_interactive_start(username, None::<String>),
    )
    .await
    .map_err(slow)?
    .map_err(server_err)?;
    let mut password_used = false;
    for _ in 0..kbdauth::MAX_ROUNDS {
        let (name, instructions, prompts) = match resp {
            KeyboardInteractiveAuthResponse::Success => return Ok(AuthOutcome::Success),
            KeyboardInteractiveAuthResponse::Failure {
                remaining_methods,
                partial_success,
            } => {
                if partial_success && remaining_methods.contains(&MethodKind::KeyboardInteractive) {
                    // Accepted so far, another stage follows (e.g. PAM, then OTP).
                    resp = timeout(
                        timeout_dur,
                        handle.authenticate_keyboard_interactive_start(username, None::<String>),
                    )
                    .await
                    .map_err(slow)?
                    .map_err(server_err)?;
                    continue;
                }
                return Ok(AuthOutcome::Rejected);
            }
            KeyboardInteractiveAuthResponse::InfoRequest {
                name,
                instructions,
                prompts,
            } => (name, instructions, prompts),
        };
        let views: Vec<kbdauth::PromptView> = prompts
            .into_iter()
            .map(|p| kbdauth::PromptView {
                prompt: p.prompt,
                echo: p.echo,
            })
            .collect();
        let slots = match kbdauth::plan(&views, password.is_some(), password_used) {
            Ok(slots) => slots,
            Err(kbdauth::PlanStop::PasswordRejected) => return Ok(AuthOutcome::Rejected),
        };
        let asked: Vec<kbdauth::PromptView> = views
            .iter()
            .zip(&slots)
            .filter(|(_, s)| **s == kbdauth::Slot::Ask)
            .map(|(v, _)| v.clone())
            .collect();
        // Servers send empty rounds too (informational, or a nudge); answer those
        // without bothering the user.
        let user = if asked.is_empty() {
            Vec::new()
        } else {
            let req = kbdauth::AuthRequest {
                stage: ctx.stage,
                host: ctx.host.to_string(),
                username: username.to_string(),
                name,
                instructions,
                prompts: asked,
            };
            ctx.asker.ask(req).await.ok_or(AppError::AuthCancelled)?
        };
        let pw = password.as_ref().map(|p| p.as_str());
        let answers = kbdauth::merge(&slots, pw, &user).ok_or_else(|| {
            AppError::Message("answers don't match the server's questions".into())
        })?;
        if slots.contains(&kbdauth::Slot::Password) {
            password_used = true;
        }
        resp = timeout(
            timeout_dur,
            handle.authenticate_keyboard_interactive_respond(answers),
        )
        .await
        .map_err(slow)?
        .map_err(server_err)?;
    }
    Err(AppError::Message(
        "the server kept asking login questions — giving up".into(),
    ))
}

/// Open a connection, authenticate, and start an interactive shell.
pub async fn connect(
    app: AppHandle,
    session_id: String,
    host: &str,
    port: u16,
    username: &str,
    cred: Credential,
    opts: ConnectOptions,
) -> AppResult<SshSession> {
    let connect_timeout = opts.connect_timeout;
    let config = Arc::new(client::Config {
        keepalive_interval: Some(opts.keepalive_interval),
        keepalive_max: KEEPALIVE_MAX,
        ..Default::default()
    });

    // Built before the connection so the handler (which russh owns from here
    // on) and the session it becomes share one map of where a `Remote` rule's
    // server-side connections go (ADR 0088).
    let inbound = Arc::new(crate::fwd::Inbound::default());
    let handler = ClientHandler {
        host: host.to_string(),
        port,
        policy: opts.host_key_policy,
        fwd: Some(inbound.clone()),
        fwd_sid: session_id.clone(),
    };
    tracing::info!(
        source = "connection",
        code = "connecting",
        host,
        port,
        user = username,
        proxy = proxy_kind(&opts.proxy),
        policy = ?opts.host_key_policy,
        "connecting"
    );
    let started = std::time::Instant::now();

    // Phase 1: reach the target's SSH transport (host-key check), optionally via a
    // proxy. Each branch yields the target `Handle`. The jump host emits its own
    // `proxy` phase first and its SSH `Handle` is kept alive for the session's
    // lifetime (dropping it tears down the `direct-tcpip` tunnel); SOCKS5/HTTP
    // hand ownership of their stream to `connect_stream`, so nothing extra to keep.
    let mut proxy_handle: Option<Handle<ClientHandler>> = None;
    let mut handle = match opts.proxy {
        None => {
            app.emit(&phase_event(&session_id), "connecting")
                .log_debug("connection", "the window was not told the connection step");
            timeout(
                connect_timeout,
                client::connect(config, (host, port), handler),
            )
            .await
            .map_err(|_| conn_timeout(connect_timeout))?
            .map_err(map_handshake_err)?
        }
        Some(Proxy::Jump(p)) => {
            // Jump host mirrors a full SSH connect: its own connect → auth →
            // tunnel sub-phases, each a real emitted stage.
            app.emit(&phase_event(&session_id), "proxyConnecting")
                .log_debug("connection", "the window was not told the connection step");
            let jump_handler = ClientHandler {
                host: p.host.clone(),
                port: p.port,
                policy: opts.host_key_policy,
                fwd: None, // the jump host forwards nothing of its own
                fwd_sid: String::new(),
            };
            let mut jump = timeout(
                connect_timeout,
                client::connect(config.clone(), (p.host.as_str(), p.port), jump_handler),
            )
            .await
            .map_err(|_| conn_timeout(connect_timeout))?
            .map_err(map_handshake_err)?;
            app.emit(&phase_event(&session_id), "proxyAuthenticating")
                .log_debug("connection", "the window was not told the connection step");
            let asker = kbdauth::UiAsker {
                app: &app,
                session_id: &session_id,
            };
            let ctx = AuthCtx {
                stage: "proxy",
                host: &p.host,
                asker: &asker,
            };
            match authenticate(&mut jump, &p.username, p.cred, connect_timeout, &ctx).await? {
                AuthOutcome::Success => {}
                AuthOutcome::Rejected => return Err(AppError::ProxyAuthRejected),
                AuthOutcome::Unsupported(m) => {
                    return Err(AppError::ProxyAuthMethodsUnsupported(m))
                }
            }
            app.emit(&phase_event(&session_id), "proxyTunnel")
                .log_debug("connection", "the window was not told the connection step");
            let channel = jump
                .channel_open_direct_tcpip(host.to_string(), port as u32, "127.0.0.1", 0)
                .await
                .map_err(|e| format!("proxy tunnel to {host}:{port} failed: {e}"))?;
            proxy_handle = Some(jump);
            app.emit(&phase_event(&session_id), "connecting")
                .log_debug("connection", "the window was not told the connection step");
            timeout(
                connect_timeout,
                client::connect_stream(config, channel.into_stream(), handler),
            )
            .await
            .map_err(|_| conn_timeout(connect_timeout))?
            .map_err(map_handshake_err)?
        }
        Some(Proxy::Socks5 {
            host: phost,
            port: pport,
            auth,
        }) => {
            // TCP connect and SOCKS negotiation are separate awaits → separate
            // `proxyConnecting` / `proxyHandshake` sub-phases.
            app.emit(&phase_event(&session_id), "proxyConnecting")
                .log_debug("connection", "the window was not told the connection step");
            let socket = proxy_tcp_connect(&phost, pport, connect_timeout).await?;
            app.emit(&phase_event(&session_id), "proxyHandshake")
                .log_debug("connection", "the window was not told the connection step");
            let stream = socks5_negotiate(socket, host, port, &auth, connect_timeout).await?;
            app.emit(&phase_event(&session_id), "connecting")
                .log_debug("connection", "the window was not told the connection step");
            timeout(
                connect_timeout,
                client::connect_stream(config, stream, handler),
            )
            .await
            .map_err(|_| conn_timeout(connect_timeout))?
            .map_err(map_handshake_err)?
        }
        Some(Proxy::Http {
            host: phost,
            port: pport,
            auth,
        }) => {
            app.emit(&phase_event(&session_id), "proxyConnecting")
                .log_debug("connection", "the window was not told the connection step");
            let socket = proxy_tcp_connect(&phost, pport, connect_timeout).await?;
            app.emit(&phase_event(&session_id), "proxyHandshake")
                .log_debug("connection", "the window was not told the connection step");
            let stream = http_negotiate(socket, host, port, &auth, connect_timeout).await?;
            app.emit(&phase_event(&session_id), "connecting")
                .log_debug("connection", "the window was not told the connection step");
            timeout(
                connect_timeout,
                client::connect_stream(config, stream, handler),
            )
            .await
            .map_err(|_| conn_timeout(connect_timeout))?
            .map_err(map_handshake_err)?
        }
    };

    tracing::debug!(
        source = "connection",
        ms = started.elapsed().as_millis() as u64,
        "transport up, host key accepted"
    );

    // Phase 2: authentication (password or public key).
    app.emit(&phase_event(&session_id), "authenticating")
        .log_debug("connection", "the window was not told the connection step");
    let asker = kbdauth::UiAsker {
        app: &app,
        session_id: &session_id,
    };
    let ctx = AuthCtx {
        stage: "server",
        host,
        asker: &asker,
    };
    match authenticate(&mut handle, username, cred, connect_timeout, &ctx).await? {
        AuthOutcome::Success => {}
        // Recognizable marker so the UI can offer to re-enter the secret
        // (distinct from network/timeout errors above).
        AuthOutcome::Rejected => return Err(AppError::AuthRejected),
        AuthOutcome::Unsupported(m) => return Err(AppError::AuthMethodsUnsupported(m)),
    }

    tracing::debug!(
        source = "connection",
        ms = started.elapsed().as_millis() as u64,
        "logged in"
    );

    // Phase 3: open the session channel, request a PTY and start the shell.
    app.emit(&phase_event(&session_id), "session")
        .log_debug("connection", "the window was not told the connection step");
    let channel = answered(handle.channel_open_session(), "could not open channel").await?;
    answered(
        channel.request_pty(true, &opts.term_type, opts.cols, opts.rows, 0, 0, &[]),
        "pty request failed",
    )
    .await?;
    answered(channel.request_shell(true), "shell request failed").await?;

    let (mut read, write) = channel.split();

    let gate = OutputGate::for_session(app, &session_id);
    let gate_for_reader = gate.clone();
    let recorder: Arc<std::sync::Mutex<Option<crate::recording::Recorder>>> =
        Arc::new(std::sync::Mutex::new(None));
    let rec_for_reader = recorder.clone();
    let reader = tokio::spawn(async move {
        loop {
            match read.wait().await {
                Some(ChannelMsg::Data { data }) | Some(ChannelMsg::ExtendedData { data, .. }) => {
                    let bytes = data.to_vec();
                    if let Some(r) = rec_for_reader.locked().as_mut() {
                        r.output(&bytes);
                    }
                    gate_for_reader.output(bytes);
                }
                Some(ChannelMsg::Eof) | Some(ChannelMsg::Close) | None => {
                    tracing::info!(
                        source = "connection",
                        code = "server-closed",
                        "the server closed the session"
                    );
                    gate_for_reader.closed();
                    break;
                }
                _ => {}
            }
        }
    });

    Ok(SshSession {
        write,
        handle,
        reader,
        sftp: Mutex::new(None),
        file_user: std::sync::Mutex::new(None),
        sudo: Mutex::new(crate::sudo::SudoMemo::default()),
        recorder,
        gate,
        _proxy_handle: proxy_handle,
        inbound,
    })
}

#[cfg(test)]
mod tests {
    #[test]
    fn the_host_key_verdict_names_every_decision() {
        use super::{host_key_verdict, HostKeyPolicy::*};
        assert_eq!(
            host_key_verdict(AcceptAny, Some("other"), "fp"),
            "accepted (any)"
        );
        assert_eq!(host_key_verdict(Strict, Some("fp"), "fp"), "known");
        assert_eq!(host_key_verdict(TofuReject, Some("fp"), "fp"), "known");
        assert_eq!(
            host_key_verdict(TofuReject, Some("old"), "fp"),
            "rejected: changed"
        );
        assert_eq!(
            host_key_verdict(Strict, Some("old"), "fp"),
            "rejected: changed"
        );
        assert_eq!(host_key_verdict(TofuReject, None, "fp"), "new, remembered");
        assert_eq!(host_key_verdict(Strict, None, "fp"), "rejected: unknown");
    }

    use super::*;

    #[tokio::test]
    async fn a_channel_step_the_server_never_answers_ends_in_a_named_error() {
        let silent = std::future::pending::<Result<(), String>>();
        let err = answered_within(Duration::from_millis(20), silent, "exec channel failed")
            .await
            .unwrap_err()
            .to_string();
        assert!(
            err.starts_with("exec channel failed: the server did not answer in"),
            "{err}"
        );
        assert_eq!(CHANNEL_STEP_TIMEOUT, Duration::from_secs(10));
        let refused = async { Err::<(), _>("administratively prohibited") };
        let err = answered(refused, "exec channel failed")
            .await
            .unwrap_err()
            .to_string();
        assert_eq!(err, "exec channel failed: administratively prohibited");
        let fine = async { Ok::<_, String>(7) };
        assert_eq!(answered(fine, "x").await.unwrap(), 7);
    }

    /// How many `channel_open_session()` calls in `src` — outside its tests —
    /// are not inside an `answered(…)`.
    fn unanswered_opens(src: &str) -> usize {
        let code = crate::srcscan::shipped_code(src);
        code.match_indices("channel_open_session()")
            .filter(|(at, _)| {
                let before = &code[at.saturating_sub(60)..*at];
                !before.contains("answered(")
            })
            .count()
    }

    #[test]
    fn every_channel_open_is_answered_in_time() {
        // Gate: a channel the app opens on a dead link fails within
        // CHANNEL_STEP_TIMEOUT instead of waiting out the keepalive, with every
        // poll and file call queued behind it.
        for (name, src) in [
            ("ssh.rs", include_str!("ssh.rs")),
            ("fileuser.rs", include_str!("fileuser.rs")),
            ("sftp.rs", include_str!("sftp.rs")),
        ] {
            assert_eq!(
                unanswered_opens(src),
                0,
                "{name} opens a channel without a deadline"
            );
        }
        // …and the check sees an open without one.
        let bare = "let ch = handle\n        .channel_open_session()\n        .await?;";
        assert_eq!(unanswered_opens(bare), 1);
        let held = "let ch = answered(handle.channel_open_session(), \"x\").await?;";
        assert_eq!(unanswered_opens(held), 0);
    }
    use russh::keys::ssh_key::{certificate, Algorithm, PrivateKey};

    #[test]
    fn host_key_fingerprint_pins_a_bare_key() {
        let key = PrivateKey::random(&mut rand::rng(), Algorithm::Ed25519).unwrap();
        let public = key.public_key().clone();
        let expected = public.fingerprint(Default::default()).to_string();
        assert_eq!(
            host_key_fingerprint(&PublicKeyOrCertificate::from(public)),
            Some(expected)
        );
    }

    #[test]
    fn host_key_fingerprint_rejects_a_certificate() {
        // A validly signed host certificate is still refused: vterm trusts no CA,
        // and pinning the embedded key would skip the checks a certificate exists for.
        let mut rng = rand::rng();
        let ca = PrivateKey::random(&mut rng, Algorithm::Ed25519).unwrap();
        let host = PrivateKey::random(&mut rng, Algorithm::Ed25519).unwrap();
        let mut builder =
            certificate::Builder::new_with_random_nonce(&mut rng, host.public_key(), 0, u64::MAX)
                .unwrap();
        builder.cert_type(certificate::CertType::Host).unwrap();
        builder.valid_principal("example.com").unwrap();
        let cert = builder.sign(&ca).unwrap();
        assert_eq!(
            host_key_fingerprint(&PublicKeyOrCertificate::from(cert)),
            None
        );
    }

    #[test]
    fn host_key_policy_from_str() {
        assert!(matches!(
            HostKeyPolicy::from_str("strict"),
            HostKeyPolicy::Strict
        ));
        assert!(matches!(
            HostKeyPolicy::from_str("accept"),
            HostKeyPolicy::AcceptAny
        ));
        assert!(matches!(
            HostKeyPolicy::from_str("ask"),
            HostKeyPolicy::TofuReject
        ));
        // Unknown values fall back to the safe trust-on-first-use default.
        assert!(matches!(
            HostKeyPolicy::from_str("nonsense"),
            HostKeyPolicy::TofuReject
        ));
    }

    #[test]
    fn event_names() {
        assert_eq!(phase_event("abc"), "term://phase/abc");
    }

    #[test]
    fn key_is_encrypted_missing_file_is_true() {
        // A missing/unreadable key can't be loaded, so we treat it as encrypted
        // (and let the real error surface at connect time).
        assert!(key_is_encrypted("/no/such/key/file"));
    }

    /// Generate a key with ssh-keygen; returns the private-key path, or None when
    /// ssh-keygen is unavailable (so the test skips rather than failing).
    fn gen_key(dir: &std::path::Path, name: &str, passphrase: &str) -> Option<String> {
        let path = dir.join(name);
        let status = std::process::Command::new("ssh-keygen")
            .args([
                "-q",
                "-t",
                "ed25519",
                "-N",
                passphrase,
                "-f",
                path.to_str().unwrap(),
            ])
            .status()
            .ok()?;
        status
            .success()
            .then(|| path.to_string_lossy().into_owned())
    }

    #[test]
    fn key_is_encrypted_detects_passphrase() {
        let dir = tempfile::tempdir().unwrap();
        let Some(plain) = gen_key(dir.path(), "plain", "") else {
            eprintln!("ssh-keygen unavailable — skipping key_is_encrypted fixture test");
            return;
        };
        let encrypted = gen_key(dir.path(), "enc", "s3cret").unwrap();
        assert!(
            !key_is_encrypted(&plain),
            "unencrypted key should not need a passphrase"
        );
        assert!(
            key_is_encrypted(&encrypted),
            "encrypted key should need a passphrase"
        );
    }

    #[test]
    fn find_default_key_empty_dir_is_none() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(find_default_key(dir.path()), None);
    }

    #[test]
    fn find_default_key_prefers_ssh_order() {
        let dir = tempfile::tempdir().unwrap();
        // Create two keys; id_ed25519 must win over id_rsa regardless of fs order.
        std::fs::write(dir.path().join("id_rsa"), b"x").unwrap();
        std::fs::write(dir.path().join("id_ed25519"), b"x").unwrap();
        let found = find_default_key(dir.path()).unwrap();
        assert!(found.ends_with("id_ed25519"), "got {found}");

        // With only id_rsa present, it is selected.
        let dir2 = tempfile::tempdir().unwrap();
        std::fs::write(dir2.path().join("id_rsa"), b"x").unwrap();
        assert!(find_default_key(dir2.path()).unwrap().ends_with("id_rsa"));
    }

    #[test]
    fn find_default_key_ignores_directories() {
        let dir = tempfile::tempdir().unwrap();
        // A directory named like a key must not be picked (only real files count).
        std::fs::create_dir(dir.path().join("id_ed25519")).unwrap();
        assert_eq!(find_default_key(dir.path()), None);
    }

    #[test]
    fn pick_key_path_prefers_explicit() {
        assert_eq!(
            pick_key_path(Some("/keys/mine"), || Some("fallback".into())),
            Some("/keys/mine".to_string())
        );
    }

    #[test]
    fn pick_key_path_falls_back_when_blank_or_absent() {
        assert_eq!(
            pick_key_path(None, || Some("fallback".into())),
            Some("fallback".to_string())
        );
        assert_eq!(
            pick_key_path(Some("   "), || Some("fallback".into())),
            Some("fallback".to_string())
        );
        // No explicit path and no default key → None.
        assert_eq!(pick_key_path(None, || None), None);
    }
}

/// Live keyboard-interactive logins against a real PAM sshd with the `password`
/// method off (e2e/kbdint — the UniFi shape). Ignored so `cargo test` stays
/// hermetic; run with the container up:
///
/// ```sh
/// docker compose -f e2e/docker-compose.kbdint.yml up -d --build
/// cargo test --manifest-path src-tauri/Cargo.toml --lib live_kbdint -- --ignored
/// docker compose -f e2e/docker-compose.kbdint.yml down
/// ```
#[cfg(test)]
mod live_kbdint {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};

    struct AnyKey;

    impl client::Handler for AnyKey {
        type Error = russh::Error;
        // Throwaway local container; its host key is new on every build.
        async fn check_server_key(
            &mut self,
            _key: &PublicKeyOrCertificate,
        ) -> Result<bool, Self::Error> {
            Ok(true)
        }
    }

    /// Answers rounds from a script (None = the user cancels) and records what
    /// it was asked.
    struct Script {
        answers: Vec<Option<Vec<&'static str>>>,
        next: AtomicUsize,
        asked: std::sync::Mutex<Vec<kbdauth::AuthRequest>>,
    }

    impl Script {
        fn new(answers: Vec<Option<Vec<&'static str>>>) -> Self {
            Script {
                answers,
                next: AtomicUsize::new(0),
                asked: std::sync::Mutex::new(Vec::new()),
            }
        }
        fn asked(&self) -> Vec<kbdauth::AuthRequest> {
            self.asked.lock().unwrap().clone()
        }
    }

    impl kbdauth::Asker for Script {
        async fn ask(&self, req: kbdauth::AuthRequest) -> kbdauth::Answer {
            self.asked.lock().unwrap().push(req);
            let i = self.next.fetch_add(1, Ordering::SeqCst);
            self.answers.get(i).cloned().flatten().map(|v| {
                v.into_iter()
                    .map(|a| Zeroizing::new(a.to_string()))
                    .collect()
            })
        }
    }

    fn port() -> u16 {
        std::env::var("VTERM_TEST_KBDINT_PORT")
            .ok()
            .and_then(|p| p.parse().ok())
            .unwrap_or(2223)
    }

    async fn open() -> Handle<AnyKey> {
        client::connect(
            Arc::new(client::Config::default()),
            ("127.0.0.1", port()),
            AnyKey,
        )
        .await
        .expect("no kbdint sshd — docker compose -f e2e/docker-compose.kbdint.yml up -d --build")
    }

    async fn login(user: &str, pass: &str, script: &Script) -> AppResult<AuthOutcome> {
        let mut handle = open().await;
        let ctx = AuthCtx {
            stage: "server",
            host: "127.0.0.1",
            asker: script,
        };
        authenticate(
            &mut handle,
            user,
            Credential::Password(Zeroizing::new(pass.into())),
            Duration::from_secs(10),
            &ctx,
        )
        .await
    }

    #[tokio::test]
    #[ignore = "needs the kbdint sshd container"]
    async fn the_server_really_refuses_the_password_method() {
        // Sanity: this is the case being fixed — a bare password login fails
        // even with the right password, and `password` isn't offered.
        let mut handle = open().await;
        let res = handle
            .authenticate_password("kbd", "kbdpass")
            .await
            .unwrap();
        match res {
            AuthResult::Failure {
                remaining_methods, ..
            } => {
                assert!(!remaining_methods.contains(&MethodKind::Password));
                assert!(remaining_methods.contains(&MethodKind::KeyboardInteractive));
            }
            AuthResult::Success => panic!("the test server accepts `password` — it must not"),
        }
    }

    #[tokio::test]
    #[ignore = "needs the kbdint sshd container"]
    async fn a_password_given_as_the_answer_logs_in_without_asking() {
        let script = Script::new(vec![]);
        assert_eq!(
            login("kbd", "kbdpass", &script).await.unwrap(),
            AuthOutcome::Success
        );
        assert!(
            script.asked().is_empty(),
            "the stored password answered PAM itself"
        );
    }

    #[tokio::test]
    #[ignore = "needs the kbdint sshd container"]
    async fn a_wrong_password_is_rejected_not_asked_again() {
        let script = Script::new(vec![]);
        assert_eq!(
            login("kbd", "nope", &script).await.unwrap(),
            AuthOutcome::Rejected
        );
        assert!(
            script.asked().is_empty(),
            "never ask the user to retype it here"
        );
    }

    #[tokio::test]
    #[ignore = "needs the kbdint sshd container"]
    async fn a_second_factor_is_asked_and_the_password_never_goes_there() {
        let script = Script::new(vec![Some(vec!["11111111"])]);
        assert_eq!(
            login("otp", "otppass", &script).await.unwrap(),
            AuthOutcome::Success
        );
        let asked = script.asked();
        assert_eq!(asked.len(), 1);
        assert_eq!(asked[0].prompts.len(), 1);
        assert!(asked[0].prompts[0].prompt.contains("Verification code"));
        assert!(!asked[0].prompts[0].echo);
        assert_eq!(asked[0].stage, "server");
    }

    #[tokio::test]
    #[ignore = "needs the kbdint sshd container"]
    async fn cancelling_the_question_ends_the_login() {
        // Each second-factor test logs in as its own user: the PAM module rewrites
        // the user's code file on every attempt and refuses a login it can't
        // record, so two tests on one account raced into a rejection (CI, v1.0.38).
        let script = Script::new(vec![None]);
        let err = login("otpcancel", "otppass", &script).await.unwrap_err();
        assert!(err.to_string().contains("auth-cancelled"), "{err}");
    }

    #[tokio::test]
    #[ignore = "needs the kbdint sshd container"]
    async fn a_wrong_code_is_rejected() {
        let script = Script::new(vec![Some(vec!["00000000"])]);
        assert_eq!(
            login("otpbad", "otppass", &script).await.unwrap(),
            AuthOutcome::Rejected
        );
    }
}

/// Against a real sshd (`e2e/docker-compose.ssh.yml`, ignored by default): what a
/// stop does to a command already running on the server (ADR 0032).
#[cfg(test)]
mod live_exec {
    use super::*;
    use std::sync::atomic::{AtomicBool, Ordering};

    struct AcceptAnyKey;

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

    fn env_or(key: &str, fallback: &str) -> String {
        std::env::var(key).unwrap_or_else(|_| fallback.into())
    }

    async fn connect() -> Handle<AcceptAnyKey> {
        let port: u16 = env_or("VTERM_TEST_SSH_PORT", "2222")
            .parse()
            .unwrap_or(2222);
        let host = env_or("VTERM_TEST_SSH_HOST", "127.0.0.1");
        let mut handle = client::connect(
            Arc::new(client::Config::default()),
            (host, port),
            AcceptAnyKey,
        )
        .await
        .expect("no test SSH server — docker compose -f e2e/docker-compose.ssh.yml up -d");
        let (user, pass) = (
            env_or("VTERM_TEST_SSH_USER", "tester"),
            env_or("VTERM_TEST_SSH_PASS", "testpass"),
        );
        assert!(handle
            .authenticate_password(&user, &pass)
            .await
            .unwrap()
            .success());
        handle
    }

    async fn lines(h: &Handle<AcceptAnyKey>, file: &str) -> u32 {
        let out = exec_on(h, &format!("wc -l < {file}"), &[], 5, None)
            .await
            .unwrap();
        out.stdout.trim().parse().unwrap()
    }

    #[tokio::test]
    #[ignore]
    async fn a_stop_ends_the_command_on_the_server() {
        let handle = connect().await;
        let mark = format!("/tmp/vterm-stop-{}", std::process::id());
        // Appends a line every 100 ms until something ends it — a sweep that
        // keeps starting connects is the same shape.
        let cmd = format!("rm -f {mark}; while :; do echo x >> {mark}; sleep 0.1; done");
        let flag = Arc::new(AtomicBool::new(false));
        let f2 = flag.clone();
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(600)).await;
            f2.store(true, Ordering::Relaxed);
        });
        let started = std::time::Instant::now();
        let res = exec_on(&handle, &cmd, &[], 30, Some(&flag)).await;
        assert!(matches!(res, Err(AppError::Cancelled)), "{:?}", res.err());
        assert!(
            started.elapsed() < Duration::from_secs(2),
            "{:?}",
            started.elapsed()
        );

        tokio::time::sleep(Duration::from_millis(300)).await;
        let a = lines(&handle, &mark).await;
        tokio::time::sleep(Duration::from_millis(800)).await;
        let b = lines(&handle, &mark).await;
        assert!(a > 0, "the command never ran");
        assert_eq!(
            a, b,
            "the command kept running on the server after the stop"
        );
        if let Err(e) = exec_on(&handle, &format!("rm -f {mark}"), &[], 5, None).await {
            eprintln!("cleanup: {e}");
        }
    }

    #[tokio::test]
    #[ignore]
    async fn without_a_stop_the_output_is_whole() {
        let handle = connect().await;
        let flag = AtomicBool::new(false);
        let out = exec_on(
            &handle,
            "printf 'a\\nb\\n'; echo err >&2; exit 3",
            &[],
            10,
            Some(&flag),
        )
        .await
        .unwrap();
        assert_eq!(out.stdout, "a\nb\n");
        assert_eq!(out.stderr.trim(), "err");
        assert_eq!(out.exit_code, 3);
        assert!(!out.timed_out);
    }

    #[tokio::test]
    #[ignore]
    async fn stdin_reaches_the_command_and_its_code_comes_back() {
        let handle = connect().await;
        let out = exec_on(
            &handle,
            "read v; echo got:$v; exit 4",
            b"secret\n",
            10,
            None,
        )
        .await
        .unwrap();
        assert_eq!(out.stdout, "got:secret\n");
        assert_eq!(out.exit_code, 4);
    }

    #[tokio::test]
    #[ignore]
    async fn the_exit_code_survives_an_eof_that_comes_first() {
        // The server sends EOF before the exit status as often as not: stopping
        // at EOF read -1 about every other run. Twenty runs make a miss certain.
        let handle = connect().await;
        for i in 0..20 {
            let out = exec_on(&handle, "echo out; exit 7", &[], 10, None)
                .await
                .unwrap();
            assert_eq!(out.exit_code, 7, "run {i}");
            assert_eq!(out.stdout, "out\n", "run {i}");
        }
    }
}
