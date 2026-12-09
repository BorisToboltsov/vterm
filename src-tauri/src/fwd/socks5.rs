//! The SOCKS5 server of a `Dynamic` (−D) forwarding rule (ADR 0088).
//!
//! The smallest RFC 1928 server `ssh -D` itself implements: no authentication,
//! CONNECT only (BIND and UDP ASSOCIATE are refused), the target may arrive as
//! an IPv4/IPv6 address or a domain name — the domain goes to the session's
//! `direct-tcpip` channel as a string and resolves on the server. This file is
//! the pure protocol half: parsers and reply bytes, no sockets — the I/O lives
//! in `listener.rs`, which feeds bytes in as they come (a client may pipeline
//! the request behind the greeting in one segment, so each parser takes only
//! what its phase needs and leaves the rest).

/// Where a `Dynamic` rule sends the connection it was asked for.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Target {
    /// A domain name (as the client wrote it) or a literal IP, in text form.
    pub host: String,
    pub port: u16,
}

/// What a phase of the handshake decided about the bytes fed in so far.
///
/// `Refuse` carries the reply to send before closing (None — wrong protocol
/// version: the RFC has no reply for a client that is not SOCKS5).
#[derive(Debug, PartialEq, Eq)]
pub enum Step<T> {
    /// Not enough bytes yet; feed more.
    Need,
    /// The phase is over — `T` says what to do next.
    Ready(T),
    /// Refuse: send the reply, then close the connection.
    Refuse(Option<Vec<u8>>),
}

/// The method-negotiation reply when the client offered "no authentication".
pub const METHOD_OK: [u8; 2] = [0x05, 0x00];
/// The method-negotiation reply when it did not (no auth is all we speak).
pub const METHOD_NO: [u8; 2] = [0x05, 0xFF];

/// The first phase: VER, NMETHODS, METHODS. The client speaks SOCKS5 and
/// offers method 0x00, or there is nothing to talk about. Consumes only the
/// greeting's bytes; anything behind it (a pipelined request) stays in `buf`.
pub fn greeting(buf: &mut Vec<u8>) -> Step<()> {
    if buf.len() < 2 {
        return Step::Need;
    }
    if buf[0] != 0x05 {
        return Step::Refuse(None);
    }
    let methods = buf[1] as usize;
    if buf.len() < 2 + methods {
        return Step::Need;
    }
    let has_no_auth = buf[2..2 + methods].contains(&0x00);
    buf.drain(..2 + methods);
    if has_no_auth {
        Step::Ready(())
    } else {
        Step::Refuse(Some(METHOD_NO.to_vec()))
    }
}

/// The second phase: VER, CMD, RSV, ATYP, DST.ADDR, DST.PORT. Only CONNECT
/// (CMD 1) is served — as with `ssh -D`, there is no BIND and no UDP. Consumes
/// only the request's bytes.
pub fn request(buf: &mut Vec<u8>) -> Step<Target> {
    if buf.len() < 4 {
        return Step::Need;
    }
    if buf[0] != 0x05 {
        return Step::Refuse(None);
    }
    let refused = |code: u8| Step::Refuse(Some(vec![0x05, code, 0x00, 0x01, 0, 0, 0, 0, 0, 0]));
    if buf[1] != 0x01 {
        // Command not supported (BIND, UDP ASSOCIATE).
        return refused(0x07);
    }
    let addr_len = match buf[3] {
        0x01 => 4,  // IPv4
        0x04 => 16, // IPv6
        0x03 => {
            // A domain's length byte may not have arrived with the header.
            if buf.len() < 5 {
                return Step::Need;
            }
            buf[4] as usize + 1 // the length byte plus the name
        }
        _ => return refused(0x08), // address type not supported
    };
    if buf.len() < 4 + addr_len + 2 {
        return Step::Need;
    }
    let host = match buf[3] {
        0x01 => {
            let b = &buf[4..8];
            std::net::Ipv4Addr::new(b[0], b[1], b[2], b[3]).to_string()
        }
        0x04 => {
            let mut b = [0u8; 16];
            b.copy_from_slice(&buf[4..20]);
            std::net::Ipv6Addr::from(b).to_string()
        }
        _ => {
            let name = &buf[5..4 + addr_len];
            match std::str::from_utf8(name) {
                Ok(s) if !s.is_empty() && s.len() <= 253 => s.to_string(),
                _ => return refused(0x01), // a "general" failure: not a name
            }
        }
    };
    let port = u16::from_be_bytes([buf[4 + addr_len], buf[4 + addr_len + 1]]);
    buf.drain(..4 + addr_len + 2);
    Step::Ready(Target { host, port })
}

/// The reply that says "connected": success, the bound address is zeroes —
/// what OpenSSH answers a `ssh -D` client with.
pub fn connected() -> Vec<u8> {
    vec![0x05, 0x00, 0x00, 0x01, 0, 0, 0, 0, 0, 0]
}

/// The reply that says the tunnel behind the proxy failed: general failure —
/// the server's own reason (refused channel, timeout) is not the client's
/// protocol's business.
pub fn refused() -> Vec<u8> {
    vec![0x05, 0x01, 0x00, 0x01, 0, 0, 0, 0, 0, 0]
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Byte-by-byte at a cut: the prefix alone must still ask for more, and
    /// the rest must complete the same verdict as one write (a segment
    /// boundary can fall anywhere — no bytes lost, none read twice).
    fn split_verdict<T>(parse: fn(&mut Vec<u8>) -> Step<T>, bytes: &[u8], at: usize) -> Step<T> {
        let mut buf = bytes[..at].to_vec();
        let partial = parse(&mut buf);
        assert!(
            matches!(partial, Step::Need),
            "an unfinished phase must keep asking for bytes (cut at {at})"
        );
        buf.extend_from_slice(&bytes[at..]);
        parse(&mut buf)
    }

    #[test]
    fn the_greeting_takes_no_auth_and_leaves_the_rest() {
        let mut buf = vec![0x05, 0x01, 0x00];
        assert!(matches!(greeting(&mut buf), Step::Ready(())));
        assert!(buf.is_empty());
        // A pipelined request behind the greeting stays in the buffer.
        let mut buf = vec![0x05, 0x01, 0x00, 0x05, 0x01, 0x00];
        assert!(matches!(greeting(&mut buf), Step::Ready(())));
        assert_eq!(buf, vec![0x05, 0x01, 0x00]);
    }

    #[test]
    fn a_client_without_no_auth_or_not_socks5_is_refused() {
        let mut buf = vec![0x05, 0x01, 0x02];
        match greeting(&mut buf) {
            Step::Refuse(Some(reply)) => assert_eq!(reply, vec![0x05, 0xFF]),
            other => panic!("refused: {other:?}"),
        }
        let mut buf = vec![0x04, 0x01, 0x00];
        assert!(matches!(greeting(&mut buf), Step::Refuse(None)));
    }

    #[test]
    fn a_request_names_its_target_by_domain_or_address() {
        // Domain: the name, then the port.
        let mut buf = vec![0x05, 0x01, 0x00, 0x03, 0x07];
        buf.extend_from_slice(b"example");
        buf.extend_from_slice(&80u16.to_be_bytes());
        match request(&mut buf) {
            Step::Ready(t) => assert_eq!(
                t,
                Target {
                    host: "example".into(),
                    port: 80
                }
            ),
            other => panic!("ready: {other:?}"),
        }
        let mut buf = vec![0x05, 0x01, 0x00, 0x01, 10, 1, 30, 42];
        buf.extend_from_slice(&5432u16.to_be_bytes());
        match request(&mut buf) {
            Step::Ready(t) => assert_eq!(t.host, "10.1.30.42"),
            other => panic!("ready: {other:?}"),
        }
        let mut buf = vec![0x05, 0x01, 0x00, 0x04];
        buf.extend_from_slice(&[
            0x20, 0x01, 0x0d, 0xb8, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0x01,
        ]);
        buf.extend_from_slice(&443u16.to_be_bytes());
        match request(&mut buf) {
            Step::Ready(t) => assert_eq!(t.host, "2001:db8::1"),
            other => panic!("ready: {other:?}"),
        }
    }

    #[test]
    fn bind_udp_and_unknown_address_types_are_refused_with_a_reply() {
        // BIND (2) and UDP ASSOCIATE (3) are not `ssh -D`'s to serve.
        for cmd in [0x02u8, 0x03] {
            let mut buf = vec![0x05, cmd, 0x00, 0x01, 0, 0, 0, 0, 0, 0];
            match request(&mut buf) {
                Step::Refuse(Some(reply)) => assert_eq!(&reply[..2], &[0x05, 0x07]),
                other => panic!("refused: {other:?}"),
            }
        }
        let mut buf = vec![0x05, 0x01, 0x00, 0x09];
        buf.extend_from_slice(&443u16.to_be_bytes());
        assert!(matches!(request(&mut buf), Step::Refuse(Some(_))));
    }

    #[test]
    fn every_cut_of_the_stream_reaches_the_same_target() {
        let mut bytes = vec![0x05, 0x01, 0x00, 0x03, 0x0b];
        bytes.extend_from_slice(b"example.com");
        bytes.extend_from_slice(&8080u16.to_be_bytes());
        let want = Target {
            host: "example.com".into(),
            port: 8080,
        };
        for at in 1..bytes.len() {
            match split_verdict(request, &bytes, at) {
                Step::Ready(t) => assert_eq!(t, want, "cut at {at}"),
                other => panic!("cut at {at}: {other:?}"),
            }
        }
        // Same for the greeting, refused flavor: no-auth is not among the
        // offered methods (one method, and it is not 0x00).
        let greet = [0x05u8, 0x01, 0x02];
        for at in 1..greet.len() {
            assert!(
                matches!(split_verdict(greeting, &greet, at), Step::Refuse(Some(_))),
                "cut at {at}"
            );
        }
    }

    #[test]
    fn replies_are_what_a_socks5_client_expects() {
        assert_eq!(connected(), vec![0x05, 0x00, 0x00, 0x01, 0, 0, 0, 0, 0, 0]);
        assert_eq!(refused()[1], 0x01);
    }
}
