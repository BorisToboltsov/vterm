//! Port forwarding over a session's SSH connection (ADR 0088).
//!
//! A server profile carries forwarding rules (`model::ForwardRule`); the rules
//! of the connected host run on its session and die with it — there is no
//! background connection of their own. Three kinds, as `ssh` spells them:
//!
//! - `Local` (−L): `listener.rs` listens on this machine's loopback and every
//!   connection is carried to the rule's destination through the session's
//!   `direct-tcpip` channel, resolved by the server.
//! - `Remote` (−R): the server is asked (via `tcpip_forward`) to listen on the
//!   rule's port; connections it hands back arrive as `forwarded-tcpip`
//!   channels in `ssh.rs`'s `ClientHandler`, which finds their destination in
//!   this session's [`Inbound`] and relays there.
//! - `Dynamic` (−D): `socks5.rs` speaks the SOCKS5 handshake on this machine's
//!   loopback and opens a `direct-tcpip` channel per CONNECT target the
//!   application names.
//!
//! Sockets of the app live in `listener.rs` (the gate allows that one file of
//! `fwd/`), and on this machine they bind only its loopback — see SECURITY.md.

mod listener;
mod socks5;

pub(crate) use listener::relay_inbound;

use crate::appwin::WindowSink;
use crate::locks::Locked;
use crate::model::{ForwardKind, ForwardRule};
use crate::ssh::SshSession;
use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Manager};

/// Event carrying the state of a session's rules: `fwd://state/{sid}`, the
/// whole snapshot each time, to the window that shows the tab (ADR 0088).
pub const EVENT: &str = "fwd://state";

/// The event name of one session's snapshot.
pub fn state_event(session_id: &str) -> String {
    format!("{EVENT}/{session_id}")
}

/// A rule as the panel sees it: what it is, and how it stands right now.
#[derive(Debug, Clone, serde::Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ForwardState {
    pub id: String,
    pub kind: ForwardKind,
    pub enabled: bool,
    pub listen_port: u16,
    pub remote_bind: Option<String>,
    pub dest_host: String,
    pub dest_port: u16,
    /// `active`, `stopped` (never started, or stopped by hand) or `failed`.
    pub state: RuleState,
    /// Why a rule failed, in a kind the panel words: `port-in-use`,
    /// `listen-failed`, `server-refused`.
    pub why: Option<String>,
    /// Connections carried right now.
    pub connections: usize,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "lowercase")]
pub enum RuleState {
    Active,
    Stopped,
    Failed,
}

/// One running (or stopped-by-hand) rule of a session.
struct Running {
    rule: ForwardRule,
    state: RuleState,
    why: Option<String>,
    /// The accept loop of a `Local`/`Dynamic` rule; aborted to stop it.
    task: Option<tokio::task::JoinHandle<()>>,
    conns: Arc<AtomicUsize>,
}

/// The live forwarding rules of every open session, keyed by session id —
/// managed state, torn down with its session (`end_session`).
#[derive(Default)]
pub struct Forwards(Mutex<HashMap<String, HashMap<String, Running>>>);

/// What a `Remote` rule's server-side port leads to on this machine: filled in
/// by [`Forwards::start_rule`], read by the `ClientHandler` when the server
/// hands a connection back. Shared between the handler (which russh owns) and
/// the session, so it is built before the connection and cloned into both.
#[derive(Default)]
pub struct Inbound(Mutex<HashMap<u16, (String, u16)>>);

impl Inbound {
    /// The destination a connection to the server-side `port` is relayed to.
    pub fn dest_for(&self, port: u32) -> Option<(String, u16)> {
        self.0.locked().get(&(port as u16)).cloned()
    }
}

impl Forwards {
    /// The session's rules as the panel sees them: the profile's rules in its
    /// own order, each with its live state — a rule never started reads as
    /// stopped, a rule the registry lost (the session ended) reads the same.
    pub fn merged(&self, session_id: &str, rules: &[ForwardRule]) -> Vec<ForwardState> {
        let all = self.0.locked();
        let live = all.get(session_id);
        rules
            .iter()
            .map(|rule| {
                let running = live.and_then(|l| l.get(&rule.id));
                ForwardState {
                    id: rule.id.clone(),
                    kind: rule.kind,
                    enabled: rule.enabled,
                    listen_port: rule.listen_port,
                    remote_bind: rule.remote_bind.clone(),
                    dest_host: rule.dest_host.clone(),
                    dest_port: rule.dest_port,
                    state: running.map_or(RuleState::Stopped, |r| r.state),
                    why: running.and_then(|r| r.why.clone()),
                    connections: running.map_or(0, |r| r.conns.load(Ordering::Relaxed)),
                }
            })
            .collect()
    }

    /// Raise one rule on a session. Starting a rule that already runs is a
    /// no-op; a failure (the port is taken, the server refuses the forward)
    /// fails the rule, not the session and not the command.
    pub async fn start_rule(
        &self,
        app: &AppHandle,
        session: &Arc<SshSession>,
        session_id: &str,
        rule: &ForwardRule,
        origin: &str,
    ) {
        {
            let mut all = self.0.locked();
            let rules = all.entry(session_id.to_string()).or_default();
            if let Some(running) = rules.get(&rule.id) {
                if running.state == RuleState::Active {
                    return; // already up: starting twice is not an error
                }
            }
        }
        let state;
        let why;
        match rule.kind {
            ForwardKind::Local | ForwardKind::Dynamic => {
                match listener::bind(rule.listen_port).await {
                    Ok(listener) => {
                        let conns = Arc::new(AtomicUsize::new(0));
                        let task = tokio::spawn(listener::serve(
                            rule.clone(),
                            session_id.to_string(),
                            session.clone(),
                            listener,
                            conns.clone(),
                        ));
                        self.0
                            .locked()
                            .entry(session_id.to_string())
                            .or_default()
                            .insert(
                                rule.id.clone(),
                                Running {
                                    rule: rule.clone(),
                                    state: RuleState::Active,
                                    why: None,
                                    task: Some(task),
                                    conns,
                                },
                            );
                        tracing::info!(
                            source = "fwd",
                            code = "fwd-start",
                            sid = session_id,
                            port = rule.listen_port,
                            kind = ?rule.kind,
                            "a forwarding rule is up on this machine's loopback"
                        );
                        emit(
                            app,
                            session_id,
                            origin,
                            &merged_snapshot(app, self, session_id),
                        );
                        return;
                    }
                    Err(err) => {
                        why = Some(listener::bind_kind(&err).to_string());
                        tracing::warn!(
                            source = "fwd",
                            code = "fwd-bind-failed",
                            sid = session_id,
                            port = rule.listen_port,
                            kind = ?rule.kind,
                            error = %err,
                            "a forwarding rule could not listen: the port is taken or closed to us"
                        );
                        state = RuleState::Failed;
                    }
                }
            }
            ForwardKind::Remote => {
                let bind = crate::model::remote_bind_of(rule).to_string();
                match session.forward_listen(&bind, rule.listen_port).await {
                    Ok(()) => {
                        session
                            .inbound()
                            .add(rule.listen_port, &rule.dest_host, rule.dest_port);
                        let conns = Arc::new(AtomicUsize::new(0));
                        self.0
                            .locked()
                            .entry(session_id.to_string())
                            .or_default()
                            .insert(
                                rule.id.clone(),
                                Running {
                                    rule: rule.clone(),
                                    state: RuleState::Active,
                                    why: None,
                                    task: None,
                                    conns,
                                },
                            );
                        tracing::info!(
                            source = "fwd",
                            code = "fwd-start",
                            sid = session_id,
                            port = rule.listen_port,
                            bind = %bind,
                            "a reverse forwarding rule is up on the server"
                        );
                        emit(
                            app,
                            session_id,
                            origin,
                            &merged_snapshot(app, self, session_id),
                        );
                        return;
                    }
                    Err(err) => {
                        why = Some("server-refused".into());
                        tracing::warn!(
                            source = "fwd",
                            code = "fwd-server-refused",
                            sid = session_id,
                            port = rule.listen_port,
                            bind = %bind,
                            error = %err,
                            "the server refused to listen for a reverse rule (AllowTcpForwarding?)"
                        );
                        state = RuleState::Failed;
                    }
                }
            }
        }
        // Only the failure paths reach here.
        self.0
            .locked()
            .entry(session_id.to_string())
            .or_default()
            .insert(
                rule.id.clone(),
                Running {
                    rule: rule.clone(),
                    state,
                    why,
                    task: None,
                    conns: Arc::new(AtomicUsize::new(0)),
                },
            );
        emit(
            app,
            session_id,
            origin,
            &merged_snapshot(app, self, session_id),
        );
    }

    /// Stop one rule: no new connections come through it; the ones it carries
    /// finish on their own (OpenSSH's own semantics for a cancelled forward).
    pub async fn stop_rule(
        &self,
        app: &AppHandle,
        session: &Arc<SshSession>,
        session_id: &str,
        rule_id: &str,
        origin: &str,
    ) {
        // What the registry says under its lock, without holding the lock over
        // the round-trip that follows (a std mutex guard is not for awaiting).
        let port_of;
        let take_back: Option<(String, u16)> = {
            let mut all = self.0.locked();
            let Some(rules) = all.get_mut(session_id) else {
                return;
            };
            let Some(running) = rules.get_mut(rule_id) else {
                return;
            };
            let was_active = running.state == RuleState::Active;
            port_of = running.rule.listen_port;
            if let Some(task) = running.task.take() {
                task.abort();
            }
            running.state = RuleState::Stopped;
            running.why = None;
            (was_active && running.rule.kind == ForwardKind::Remote).then(|| {
                (
                    crate::model::remote_bind_of(&running.rule).to_string(),
                    running.rule.listen_port,
                )
            })
        };
        if let Some((bind, port)) = take_back {
            session.forward_cancel(&bind, port).await;
            session.inbound().remove(port);
        }
        tracing::info!(
            source = "fwd",
            code = "fwd-stop",
            sid = session_id,
            rule = rule_id,
            port = port_of,
            "a forwarding rule stopped: new connections are refused, the live ones finish"
        );
        emit(
            app,
            session_id,
            origin,
            &merged_snapshot(app, self, session_id),
        );
    }

    /// Everything a session's rules held, for `end_session`: the local
    /// listeners stop (the connection they carried is going away with the
    /// session, so asking the server to cancel is moot). Returns how many
    /// rules were live — for the one line that says they went with the session.
    pub fn close_session(&self, session_id: &str) -> usize {
        let Some(rules) = self.0.locked().remove(session_id) else {
            return 0;
        };
        let live = rules
            .values()
            .filter(|r| r.state == RuleState::Active)
            .count();
        for running in rules.values() {
            if let Some(task) = &running.task {
                task.abort();
            }
        }
        live
    }
}

impl Inbound {
    fn add(&self, port: u16, host: &str, dest_port: u16) {
        self.0.locked().insert(port, (host.to_string(), dest_port));
    }

    fn remove(&self, port: u16) {
        self.0.locked().remove(&port);
    }
}

/// Raise a session's enabled rules — the connect path. A rule that fails does
/// not fail the connect: it shows as failed in the panel.
pub async fn start_enabled(
    app: &AppHandle,
    session: &Arc<SshSession>,
    session_id: &str,
    rules: &[ForwardRule],
    origin: &str,
) {
    for rule in rules.iter().filter(|r| r.enabled) {
        app.state::<Forwards>()
            .start_rule(app, session, session_id, rule, origin)
            .await;
    }
}

/// Bring a server's live sessions to its new rules: what left or was switched
/// off stops, what arrived starts, what changed while running restarts, and a
/// rule stopped by hand stays stopped (it is the profile's own business to say
/// it starts again — on the next connect). The connect path and both edit
/// paths (`update_server`, `set_server_forwards`) come here, so every road to
/// the profile ends the same way.
pub async fn sync_server(
    app: &AppHandle,
    state: &crate::AppState,
    server_id: &str,
    rules: &[ForwardRule],
) {
    for (sid, session) in state.sessions_of_server(server_id).await {
        let forwards = app.state::<Forwards>();
        let running: Vec<(String, ForwardRule)> = {
            let all = forwards.0.locked();
            all.get(&sid)
                .map(|live| {
                    live.values()
                        .map(|r| (r.rule.id.clone(), r.rule.clone()))
                        .collect()
                })
                .unwrap_or_default()
        };
        for (id, was) in running {
            match rules.iter().find(|r| r.id == id) {
                None => forwards.stop_rule(app, &session, &sid, &id, "main").await,
                Some(rule) if !rule.enabled => {
                    forwards.stop_rule(app, &session, &sid, &id, "main").await
                }
                Some(rule) if *rule != was => {
                    forwards.stop_rule(app, &session, &sid, &id, "main").await;
                    forwards.start_rule(app, &session, &sid, rule, "main").await;
                }
                _ => {}
            }
        }
        // What arrived enabled and was never heard of starts; a rule this
        // session already knows — running or stopped by hand — keeps its state.
        let known: HashSet<String> = {
            let all = forwards.0.locked();
            all.get(&sid)
                .map(|live| live.keys().cloned().collect())
                .unwrap_or_default()
        };
        for rule in rules.iter().filter(|r| r.enabled) {
            if !known.contains(&rule.id) {
                forwards.start_rule(app, &session, &sid, rule, "main").await;
            }
        }
    }
}

/// The whole snapshot the panel shows: the profile's rules with their live
/// states, in the profile's order.
fn merged_snapshot(app: &AppHandle, forwards: &Forwards, session_id: &str) -> Vec<ForwardState> {
    let rules = app
        .state::<crate::AppState>()
        .session_server(session_id)
        .map(|p| p.forwards)
        .unwrap_or_default();
    forwards.merged(session_id, &rules)
}

fn emit(app: &AppHandle, session_id: &str, origin: &str, snapshot: &[ForwardState]) {
    WindowSink::following(app, session_id, origin).emit(&state_event(session_id), snapshot);
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rule(id: &str, port: u16, state: RuleState) -> (String, Running) {
        (
            id.into(),
            Running {
                rule: crate::model::ForwardRule {
                    id: id.into(),
                    kind: ForwardKind::Local,
                    enabled: true,
                    listen_port: port,
                    remote_bind: None,
                    dest_host: "10.1.30.42".into(),
                    dest_port: 5432,
                },
                state,
                why: None,
                task: None,
                conns: Arc::new(AtomicUsize::new(2)),
            },
        )
    }

    #[test]
    fn the_merged_view_keeps_the_profiles_order_and_carries_live_states() {
        let fw = Forwards::default();
        let session = "s1";
        {
            let mut all = fw.0.locked();
            let live = all.entry(session.into()).or_default();
            for (id, running) in [
                rule("c", 1080, RuleState::Failed),
                rule("a", 5432, RuleState::Active),
            ] {
                live.insert(id, running);
            }
        }
        // The profile's order wins; a rule the registry never heard of reads
        // as stopped; the failed one keeps its state, connections and all.
        let profile = vec![
            crate::model::ForwardRule {
                id: "b".into(),
                kind: ForwardKind::Local,
                enabled: false,
                listen_port: 8080,
                remote_bind: None,
                dest_host: "10.0.0.18".into(),
                dest_port: 6379,
            },
            crate::model::ForwardRule {
                id: "a".into(),
                kind: ForwardKind::Local,
                enabled: true,
                listen_port: 5432,
                remote_bind: None,
                dest_host: "10.1.30.42".into(),
                dest_port: 5432,
            },
        ];
        let snap = fw.merged(session, &profile);
        assert_eq!(
            snap.iter().map(|s| &s.id).collect::<Vec<_>>(),
            vec!["b", "a"],
            "the profile's order, not the registry's"
        );
        assert_eq!(snap[0].state, RuleState::Stopped, "never started");
        assert_eq!(snap[0].connections, 0);
        assert_eq!(snap[1].state, RuleState::Active);
        assert_eq!(snap[1].connections, 2, "the counter travels with the state");
        // A failed rule keeps its state where the profile still carries it.
        let with_failed = [crate::model::ForwardRule {
            id: "c".into(),
            kind: ForwardKind::Local,
            enabled: true,
            listen_port: 1080,
            remote_bind: None,
            dest_host: "10.1.30.42".into(),
            dest_port: 5432,
        }];
        assert_eq!(fw.merged(session, &with_failed)[0].state, RuleState::Failed);
        // A session nobody registered: its rules stand, stopped.
        let unknown = fw.merged("nope", &profile);
        assert_eq!(unknown.len(), 2);
        assert!(unknown.iter().all(|s| s.state == RuleState::Stopped));
    }

    #[test]
    fn closing_a_session_counts_its_live_rules_and_drops_the_rest() {
        let fw = Forwards::default();
        {
            let mut all = fw.0.locked();
            let live = all.entry("s1".into()).or_default();
            for (id, running) in [
                rule("a", 1, RuleState::Active),
                rule("b", 2, RuleState::Active),
                rule("c", 3, RuleState::Stopped),
            ] {
                live.insert(id, running);
            }
        }
        assert_eq!(fw.close_session("s1"), 2, "only what ran counts");
        assert!(
            fw.0.locked().get("s1").is_none(),
            "the registry entry goes with the session"
        );
        assert_eq!(fw.close_session("s1"), 0, "closing twice says nothing more");
    }

    #[test]
    fn the_inbound_map_names_where_a_servers_port_leads() {
        let inbound = Inbound::default();
        assert_eq!(inbound.dest_for(8080), None, "no rule, no destination");
        inbound.add(8080, "127.0.0.1", 3000);
        assert_eq!(inbound.dest_for(8080), Some(("127.0.0.1".into(), 3000)));
        inbound.remove(8080);
        assert_eq!(inbound.dest_for(8080), None, "stopped is gone at once");
    }
}

/// Against a real sshd (`e2e/docker-compose.ssh.yml`, ignored by default): the
/// `Remote` (−R) path end to end — the server listens, hands the connection
/// back, and it lands where the rule said (ADR 0088).
#[cfg(test)]
mod live_remote {
    use super::*;
    use crate::fwd::Inbound;
    use russh::client::{self, Handle};
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    struct Forwarding {
        inbound: Arc<Inbound>,
        sid: String,
    }

    impl client::Handler for Forwarding {
        type Error = russh::Error;
        // Throwaway local container; its host key is regenerated on every `up`.
        async fn check_server_key(
            &mut self,
            _key: &russh::keys::PublicKeyOrCertificate,
        ) -> Result<bool, Self::Error> {
            Ok(true)
        }

        async fn server_channel_open_forwarded_tcpip(
            &mut self,
            channel: russh::Channel<client::Msg>,
            _connected_address: &str,
            connected_port: u32,
            _originator_address: &str,
            _originator_port: u32,
            reply: russh::client::ChannelOpenHandle,
            _session: &mut client::Session,
        ) -> Result<(), Self::Error> {
            if let Some((host, port)) = self.inbound.dest_for(connected_port) {
                reply.accept().await;
                let sid = self.sid.clone();
                tokio::spawn(super::relay_inbound(channel, host, port, sid));
            } else {
                drop(reply);
            }
            Ok(())
        }
    }

    fn env_or(key: &str, fallback: &str) -> String {
        std::env::var(key).unwrap_or_else(|_| fallback.into())
    }

    #[tokio::test]
    #[ignore = "needs the forwarding sshd stand (e2e/docker-compose.fwd.yml)"]
    async fn a_servers_port_lands_where_the_rule_said() {
        // Where the rule's connections end: an echo on this machine.
        let echo = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let echo_port = echo.local_addr().unwrap().port();
        tokio::spawn(async move {
            while let Ok((mut sock, _)) = echo.accept().await {
                tokio::spawn(async move {
                    let mut buf = [0u8; 64];
                    while let Ok(n) = sock.read(&mut buf).await {
                        if n == 0 || sock.write_all(&buf[..n]).await.is_err() {
                            break;
                        }
                    }
                });
            }
        });

        let port: u16 = env_or("VTERM_TEST_FWD_PORT", "2226")
            .parse()
            .unwrap_or(2226);
        let host = env_or("VTERM_TEST_FWD_HOST", "127.0.0.1");
        let inbound = Arc::new(Inbound::default());
        let mut handle: Handle<Forwarding> = client::connect(
            Arc::new(client::Config::default()),
            (host.as_str(), port),
            Forwarding {
                inbound: inbound.clone(),
                sid: "live".into(),
            },
        )
        .await
        .expect("no test SSH server — docker compose -f e2e/docker-compose.ssh.yml up -d");
        assert!(handle
            .authenticate_password(
                &env_or("VTERM_TEST_SSH_USER", "tester"),
                &env_or("VTERM_TEST_SSH_PASS", "testpass")
            )
            .await
            .unwrap()
            .success());

        // The rule: port 18085 on the server leads to the echo on this machine.
        const REMOTE_PORT: u32 = 18085;
        inbound.add(REMOTE_PORT as u16, "127.0.0.1", echo_port);
        handle
            .tcpip_forward("127.0.0.1", REMOTE_PORT)
            .await
            .expect("the server refused to listen (AllowTcpForwarding no?)");

        // A client on the server — ourselves, through a direct-tcpip channel.
        let mut channel = crate::ssh::answered(
            handle.channel_open_direct_tcpip(
                "127.0.0.1".to_string(),
                REMOTE_PORT,
                "127.0.0.1".to_string(),
                0,
            ),
            "the call to the server's forwarded port",
        )
        .await
        .unwrap();
        channel.data(&b"ping"[..]).await.unwrap();
        let said = tokio::time::timeout(std::time::Duration::from_secs(5), channel.wait())
            .await
            .expect("the echo never came back");
        match said {
            Some(russh::ChannelMsg::Data { data }) => assert_eq!(&data[..], b"ping"),
            other => panic!("the echo came back as something else: {other:?}"),
        }

        handle
            .cancel_tcpip_forward("127.0.0.1", REMOTE_PORT)
            .await
            .unwrap();
    }
}
