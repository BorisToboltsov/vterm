//! The SOCKS5 server of a `Dynamic` (−D) forwarding rule (ADR 0088).
//!
//! The smallest RFC 1928 server `ssh -D` itself implements: no authentication,
//! CONNECT only (BIND and UDP ASSOCIATE are refused), the target may arrive as
//! an IPv4/IPv6 address or a domain name — the domain goes to the session's
//! `direct-tcpip` channel as a string and resolves on the server. The parser is
//! a pure push-down state machine so it can be tested at every byte split; the
//! socket side lives in `listener.rs`'s accept loop of the rule.
