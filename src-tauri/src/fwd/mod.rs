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
//!   channels in `ssh.rs`'s `ClientHandler` and are relayed to the rule's
//!   destination on this machine.
//! - `Dynamic` (−D): `socks5.rs` speaks the SOCKS5 handshake on this machine's
//!   loopback and opens a `direct-tcpip` channel per CONNECT target the
//!   application names.
//!
//! Sockets of the app live here (the gate allows this module's files), and on
//! this machine they bind only its loopback — see SECURITY.md.

mod listener;
mod socks5;
