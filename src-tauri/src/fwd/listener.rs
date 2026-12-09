//! The sockets of a forwarding rule (ADR 0088) — the only files of `fwd/` the
//! app opens sockets in (gate `app_originated_sockets_live_only_in_ssh_netcheck_db_and_fwd`).
//!
//! A `Local` rule: one listening task on this machine's loopback, every
//! accepted connection carried to the rule's destination through the session's
//! `direct-tcpip` channel. A `Dynamic` rule: the same loopback listener, but
//! each connection first speaks the SOCKS5 handshake (`socks5.rs`) and is then
//! carried wherever the client asked. A `Remote` rule listens on the server
//! (`tcpip_forward` asked from `mod.rs`); the connections it hands back arrive
//! as channels in `ssh.rs`'s `ClientHandler` and land in `relay_inbound` below,
//! which reaches the rule's destination on this machine.

use super::socks5::{self, Step};
use crate::diag::Logged;
use crate::ssh::SshSession;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::Duration;
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};

/// How long reaching a rule's destination may take before the attempt is
/// dropped — a hung connect must not pin the relay task forever.
const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);

/// Bind the rule's port on this machine's loopback — never another interface:
/// a listening port is open to every program of this computer as it is
/// (SECURITY.md), and the outside world is not invited.
pub(super) async fn bind(port: u16) -> std::io::Result<TcpListener> {
    TcpListener::bind(("127.0.0.1", port)).await
}

/// Why a rule could not start, in the words the panel shows. `"port-in-use"`
/// and `"listen-failed"` come from the local bind, `"server-refused"` from the
/// server turning `tcpip_forward` down.
pub(super) fn bind_kind(err: &std::io::Error) -> &'static str {
    if matches!(
        err.kind(),
        std::io::ErrorKind::AddrInUse | std::io::ErrorKind::PermissionDenied
    ) {
        "port-in-use"
    } else {
        "listen-failed"
    }
}

/// Accept for as long as the rule runs: the task is aborted when it stops, the
/// listener dies with it, and the connections it already took finish on their
/// own (OpenSSH's own semantics — cancelling a forward stops new ones only).
pub(super) async fn serve(
    rule: crate::model::ForwardRule,
    sid: String,
    session: Arc<SshSession>,
    listener: TcpListener,
    conns: Arc<AtomicUsize>,
) {
    let port = rule.listen_port;
    loop {
        match listener.accept().await {
            Ok((sock, _)) => {
                sock.set_nodelay(true)
                    .log_debug("fwd", "the relay kept Nagle's delay");
                let rule = rule.clone();
                let sid = sid.clone();
                let session = session.clone();
                let conns = conns.clone();
                tokio::spawn(async move {
                    conns.fetch_add(1, Ordering::Relaxed);
                    match rule.kind {
                        crate::model::ForwardKind::Dynamic => {
                            socks_session(sock, session, &sid).await
                        }
                        _ => direct(sock, session, &rule.dest_host, rule.dest_port, &sid).await,
                    }
                    conns.fetch_sub(1, Ordering::Relaxed);
                });
            }
            Err(why) => {
                tracing::debug!(
                    source = "fwd",
                    sid = %sid,
                    port,
                    reason = %why.kind(),
                    "a forwarding listener stopped accepting: the rule lives on, the connections it has have their say"
                );
                // A listener that cannot accept (EMFILE and friends) would spin
                // on the error; stand down for a moment instead.
                tokio::time::sleep(Duration::from_millis(500)).await;
            }
        }
    }
}

/// One plain connection: open the channel to the destination and carry bytes
/// both ways until either side ends. The destination resolves on the server,
/// as with `ssh -L`.
async fn direct(mut sock: TcpStream, session: Arc<SshSession>, host: &str, port: u16, sid: &str) {
    match session.direct_tcpip(host, port).await {
        Ok(channel) => carry(&mut sock, channel.into_stream()).await,
        Err(why) => {
            tracing::debug!(
                source = "fwd",
                sid,
                host,
                port,
                error = %why,
                "a tunnel connection was refused: the client sees the port close"
            );
        }
    }
}

/// One SOCKS5 session: the handshake from `socks5.rs`, then the connection the
/// client asked for, through the session's channel like any `Dynamic` target.
async fn socks_session(mut sock: TcpStream, session: Arc<SshSession>, sid: &str) {
    let mut buf: Vec<u8> = Vec::new();
    let mut chunk = [0u8; 512];
    // The greeting: the client names its auth methods, no-auth is the only one
    // spoken here. Bytes behind it (a pipelined request) stay in `buf`.
    loop {
        match socks5::greeting(&mut buf) {
            Step::Ready(()) => {
                if sock.write_all(&socks5::METHOD_OK).await.is_err() {
                    return;
                }
                break;
            }
            Step::Refuse(reply) => {
                if let Some(reply) = reply {
                    sock.write_all(&reply)
                        .await
                        .log_debug("fwd", "the refusal reply was not sent: the client had gone");
                }
                tracing::debug!(
                    source = "fwd",
                    sid,
                    "a SOCKS5 client was refused: not SOCKS5, or wanted what is not served"
                );
                return;
            }
            Step::Need => {
                let n = match sock.read(&mut chunk).await {
                    Ok(0) | Err(_) => return,
                    Ok(n) => n,
                };
                buf.extend_from_slice(&chunk[..n]);
            }
        }
    }
    // The request: one CONNECT target, refused with a reply if it is anything
    // else. On success the reply says "connected" and the bytes flow.
    loop {
        match socks5::request(&mut buf) {
            Step::Ready(target) => {
                match session.direct_tcpip(&target.host, target.port).await {
                    Ok(channel) => {
                        if sock.write_all(&socks5::connected()).await.is_err() {
                            return;
                        }
                        carry(&mut sock, channel.into_stream()).await;
                    }
                    Err(_) => {
                        sock.write_all(&socks5::refused()).await.log_debug(
                            "fwd",
                            "the refusal reply was not sent: the client had gone",
                        );
                    }
                }
                return;
            }
            Step::Refuse(reply) => {
                if let Some(reply) = reply {
                    sock.write_all(&reply)
                        .await
                        .log_debug("fwd", "the refusal reply was not sent: the client had gone");
                }
                return;
            }
            Step::Need => {
                let n = match sock.read(&mut chunk).await {
                    Ok(0) | Err(_) => return,
                    Ok(n) => n,
                };
                buf.extend_from_slice(&chunk[..n]);
            }
        }
    }
}

/// A connection the server handed back (`forwarded-tcpip`, a `Remote` rule):
/// reach the rule's destination on this machine and carry the bytes.
pub(crate) async fn relay_inbound(
    channel: russh::Channel<russh::client::Msg>,
    host: String,
    port: u16,
    sid: String,
) {
    let sock = match tokio::time::timeout(
        CONNECT_TIMEOUT,
        TcpStream::connect((host.as_str(), port)),
    )
    .await
    {
        Ok(Ok(sock)) => {
            sock.set_nodelay(true)
                .log_debug("fwd", "the relay kept Nagle's delay");
            sock
        }
        Ok(Err(why)) => {
            tracing::debug!(
                source = "fwd",
                sid,
                host,
                port,
                reason = %why.kind(),
                "a reverse tunnel connection found nobody to talk to: the server side sees the channel close"
            );
            return;
        }
        Err(_) => {
            tracing::debug!(
                source = "fwd",
                sid,
                host,
                port,
                "a reverse tunnel connection reached nobody in time: the server side sees the channel close"
            );
            return;
        }
    };
    let mut sock = sock;
    carry(&mut sock, channel.into_stream()).await;
}

/// Bytes both ways until either side ends — the same carry as the database
/// relay's (ADR 0080), one stream of it per connection.
async fn carry<S>(sock: &mut TcpStream, mut stream: S)
where
    S: AsyncRead + AsyncWrite + Unpin,
{
    tokio::io::copy_bidirectional(sock, &mut stream)
        .await
        .log_debug(
            "fwd",
            "a tunnel connection ended with an error: both sides see it close",
        );
}
