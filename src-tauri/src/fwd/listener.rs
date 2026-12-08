//! The listening side of a `Local` (−L) forwarding rule (ADR 0088).
//!
//! One task per running rule: bind this machine's loopback (`127.0.0.1`, never
//! another interface) at the rule's port, accept for as long as the session
//! lives, and carry every accepted connection to the rule's destination through
//! the session's `direct-tcpip` channel — the address resolves on the server,
//! as with `ssh -L`. A bind that comes back busy fails the rule with a reason,
//! not the session.
