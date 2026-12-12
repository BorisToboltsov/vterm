//! Redis over RESP2 (ADR 0098): the same channel a database of a server or of
//! this computer already travels — `net::Target` — spoken to with a codec of
//! our own, in the style of `pg` and `my`. No `HELLO 3`: RESP2 is what a
//! server speaks before it is asked for anything, and the ready-made Redis
//! crates are not proven over a stream that is not theirs.
//!
//! One command at a time, and no stopping one: a Redis command runs to its end
//! on the server whatever the window does. Closing the document with a command
//! running closes the connection — the server finishes without us. Answers
//! past the row cap are read to their end and dropped: a half-read reply would
//! leave the next answer starting in the middle of this one.
//!
//! The reply's words never reach the diagnostics: an error is an answer
//! (`SqlError`), and the connection ending is a refusal by its code alone.

use crate::db::net::{Io, Target};
use crate::db::{text_of, Column, NotOpened, Outcome, Rows, SqlError, Tx};
use crate::error::{AppError, AppResult};
use crate::model::DbProfile;
use std::time::Instant;
use tokio::io::{AsyncReadExt, AsyncWriteExt};

/// One RESP2 value.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum Value {
    Simple(String),
    Error(String),
    Int(i64),
    Bulk(Vec<u8>),
    /// `$-1` or `*-1`.
    Nil,
    Array(Vec<Value>),
}

/// A command as the wire carries it: `*N` and one `$len` a word.
pub(crate) fn encode(argv: &[String]) -> Vec<u8> {
    let mut out = format!("*{}\r\n", argv.len()).into_bytes();
    for word in argv {
        out.extend_from_slice(format!("${}\r\n", word.len()).as_bytes());
        out.extend_from_slice(word.as_bytes());
        out.extend_from_slice(b"\r\n");
    }
    out
}

/// What the stream said when it cannot be a value: it ended, or what it sent
/// is not the protocol. The connection is gone either way.
#[derive(Debug, PartialEq, Eq)]
pub(crate) struct NotAValue;

/// Read one value, whole. What is read waits in `buf` until the value is
/// complete; what a value leaves behind stays for the next one.
async fn take_value(io: &mut Io, buf: &mut Vec<u8>) -> Result<Value, NotAValue> {
    loop {
        if let Some((taken, used)) = value_at(buf)? {
            buf.drain(..used);
            return Ok(taken);
        }
        let mut more = [0u8; 8192];
        let read = io.read(&mut more).await.map_err(|_| NotAValue)?;
        if read == 0 {
            return Err(NotAValue);
        }
        buf.extend_from_slice(&more[..read]);
    }
}

/// One value off the front of `bytes`: the value and how many bytes it took,
/// `None` — not whole yet. `take_value` refills and looks again; nothing is
/// taken from `bytes`, so a value that arrives in parts — an array whose
/// children come one after another — keeps the children it already read.
fn value_at(bytes: &[u8]) -> Result<Option<(Value, usize)>, NotAValue> {
    let Some(&kind) = bytes.first() else {
        return Ok(None);
    };
    if !matches!(kind, b'+' | b'-' | b':' | b'$' | b'*') {
        return Err(NotAValue);
    }
    let Some(at) = bytes.windows(2).position(|w| w == b"\r\n") else {
        return Ok(None);
    };
    let line = String::from_utf8_lossy(&bytes[1..at]).into_owned();
    let number = line.parse::<i64>();
    let whole = at + 2;
    match kind {
        b'+' => Ok(Some((Value::Simple(line), whole))),
        b'-' => Ok(Some((Value::Error(line), whole))),
        b':' => match number {
            Ok(n) => Ok(Some((Value::Int(n), whole))),
            Err(_) => Err(NotAValue),
        },
        b'$' => {
            let n = number.map_err(|_| NotAValue)?;
            if n < 0 {
                return Ok(Some((Value::Nil, whole)));
            }
            let len = n as usize;
            let end = whole + len;
            if bytes.len() < end + 2 {
                return Ok(None);
            }
            if &bytes[end..end + 2] != b"\r\n" {
                return Err(NotAValue);
            }
            Ok(Some((Value::Bulk(bytes[whole..end].to_vec()), end + 2)))
        }
        _ => {
            let n = number.map_err(|_| NotAValue)?;
            if n < 0 {
                return Ok(Some((Value::Nil, whole)));
            }
            let mut items = Vec::new();
            let mut used = whole;
            for _ in 0..n {
                match value_at(&bytes[used..])? {
                    Some((v, took)) => {
                        items.push(v);
                        used += took;
                    }
                    None => return Ok(None),
                }
            }
            Ok(Some((Value::Array(items), used)))
        }
    }
}

/// The error of a `-ERR …` reply, as the window sees it: the code is the first
/// word of capitals (`WRONGTYPE`, `ERR`, `MOVED`), the message the rest.
pub(crate) fn refused(text: &str) -> SqlError {
    let mut parts = text.splitn(2, ' ');
    let head = parts.next().unwrap_or_default();
    let rest = parts.next().unwrap_or_default().trim();
    let coded = !head.is_empty()
        && head
            .chars()
            .all(|c| c.is_ascii_uppercase() || c.is_ascii_digit())
        && head.chars().any(|c| c.is_ascii_uppercase());
    SqlError {
        message: if coded && !rest.is_empty() {
            rest.to_string()
        } else {
            text.to_string()
        },
        detail: None,
        hint: None,
        code: if coded {
            head.to_string()
        } else {
            String::new()
        },
        position: None,
    }
}

/// A Redis connection. `buf` holds what a reply left behind — a pipelined
/// server may send the next answer's first bytes with this one's last.
pub struct Redis {
    io: Io,
    buf: Vec<u8>,
    broken: bool,
    /// The logical database the connection stands on (the profile's number).
    pub db: u8,
}

/// A connection made: its driver and the server's version.
pub struct Opened {
    pub redis: Redis,
    pub version: String,
}

/// The commands that answer in pairs: `HGETALL` in field and value, and every
/// command run with `WITHSCORES` in member and score.
fn pairs(upper: &[String]) -> Option<(&'static str, &'static str)> {
    if upper.first().is_some_and(|v| v == "HGETALL") {
        return Some(("field", "value"));
    }
    if upper
        .last()
        .is_some_and(|v| v == "WITHSCORES" || v == "WITHSCORE")
    {
        return Some(("member", "score"));
    }
    None
}

impl Redis {
    fn usable(&self) -> AppResult<()> {
        if self.broken {
            Err(AppError::DbClosed)
        } else {
            Ok(())
        }
    }

    fn ended(&mut self) -> AppError {
        self.broken = true;
        tracing::debug!(
            source = "db",
            code = "db-stream-closed",
            "a Redis connection ended (stream closed, protocol error)"
        );
        AppError::DbClosed
    }

    /// One command, and its answer as the window sees it. `read` — the
    /// backend's judgement of it (a simple string of a read is a value, of a
    /// change it is "OK"). The answer is read to its whole whatever the cap:
    /// rows past it are dropped, and the connection stays in step.
    pub(crate) async fn run(
        &mut self,
        argv: &[String],
        cap: usize,
        read: bool,
    ) -> AppResult<Outcome> {
        self.usable()?;
        let started = Instant::now();
        let upper: Vec<String> = argv.iter().map(|w| w.to_ascii_uppercase()).collect();
        let hint = pairs(&upper);
        if self.io.write_all(&encode(argv)).await.is_err() {
            return Err(self.ended());
        }
        let value = take_value(&mut self.io, &mut self.buf)
            .await
            .map_err(|_| self.ended())?;
        Ok(outcome_of(value, cap, read, hint, started))
    }

    /// A command asked during the handshake: its answer, or the stream's end.
    async fn ask(&mut self, argv: &[&str]) -> Result<Value, NotAValue> {
        let words: Vec<String> = argv.iter().map(|w| (*w).to_string()).collect();
        if self.io.write_all(&encode(&words)).await.is_err() {
            return Err(NotAValue);
        }
        take_value(&mut self.io, &mut self.buf).await
    }

    /// One typed round of the app's own (ADR 0099): the answer as it came, the
    /// server's refusal inside it. The caller builds the argv — a key goes as
    /// its own word, never into a command's text.
    pub(crate) async fn typed(&mut self, argv: &[String]) -> Result<Value, AppError> {
        self.usable()?;
        if self.io.write_all(&encode(argv)).await.is_err() {
            return Err(self.ended());
        }
        take_value(&mut self.io, &mut self.buf)
            .await
            .map_err(|_| self.ended())
    }
}

/// A reply as the window sees it (ADR 0098, appendix Б).
fn outcome_of(
    value: Value,
    cap: usize,
    read: bool,
    hint: Option<(&'static str, &'static str)>,
    started: Instant,
) -> Outcome {
    let column = |name: &str, type_name: &str, numeric: bool| Column {
        name: name.into(),
        type_name: type_name.into(),
        numeric,
        table: None,
        column: None,
        key: false,
    };
    let value_column = column("value", "text", false);
    match value {
        Value::Error(text) => Outcome::failed(refused(&text), started),
        Value::Simple(s) if read => {
            let mut rows = Rows::new(1);
            rows.push([Some(text_of(s.as_bytes()))]);
            Outcome {
                columns: vec![value_column],
                rows: rows.rows,
                cut: rows.cut,
                truncated: rows.truncated,
                elapsed_ms: started.elapsed().as_millis() as u64,
                ..Outcome::default()
            }
        }
        Value::Simple(_) => Outcome {
            affected: Some(1),
            elapsed_ms: started.elapsed().as_millis() as u64,
            ..Outcome::default()
        },
        Value::Int(n) => {
            let mut rows = Rows::new(1);
            rows.push([Some(std::borrow::Cow::Owned(n.to_string()))]);
            Outcome {
                columns: vec![column("value", "integer", true)],
                rows: rows.rows,
                cut: rows.cut,
                truncated: rows.truncated,
                elapsed_ms: started.elapsed().as_millis() as u64,
                ..Outcome::default()
            }
        }
        Value::Nil => {
            let mut rows = Rows::new(1);
            rows.push([None]);
            Outcome {
                columns: vec![value_column],
                rows: rows.rows,
                cut: rows.cut,
                truncated: rows.truncated,
                elapsed_ms: started.elapsed().as_millis() as u64,
                ..Outcome::default()
            }
        }
        Value::Bulk(bytes) => {
            // A value longer than a cell is cut and named by `Rows` itself.
            let mut rows = Rows::new(1);
            rows.push([Some(text_of(&bytes))]);
            Outcome {
                columns: vec![value_column],
                rows: rows.rows,
                cut: rows.cut,
                truncated: rows.truncated,
                elapsed_ms: started.elapsed().as_millis() as u64,
                ..Outcome::default()
            }
        }
        Value::Array(items) if items.is_empty() => Outcome {
            elapsed_ms: started.elapsed().as_millis() as u64,
            ..Outcome::default()
        },
        Value::Array(items) => {
            let mut rows = Rows::new(cap);
            let all_bulk = items
                .iter()
                .all(|v| matches!(v, Value::Bulk(_) | Value::Nil));
            if all_bulk {
                if let Some((first, second)) = hint {
                    // `HGETALL`, `… WITHSCORES`: a row a pair.
                    for pair in items.chunks(2) {
                        let cells: Vec<Option<std::borrow::Cow<'_, str>>> = pair
                            .iter()
                            .map(|v| match v {
                                Value::Bulk(b) => Some(text_of(b)),
                                _ => None,
                            })
                            .collect();
                        rows.push(cells);
                    }
                    let mut out = outcome_rows(rows, started);
                    out.columns = vec![column(first, "text", false), column(second, "text", false)];
                    return out;
                }
                for item in &items {
                    let cell = match item {
                        Value::Bulk(b) => Some(text_of(b)),
                        _ => None,
                    };
                    rows.push([cell]);
                }
                let mut out = outcome_rows(rows, started);
                out.columns = vec![value_column];
                return out;
            }
            // An array of arrays (and the mixed ones, SCAN's among them): a row
            // an element, an element's own items its columns.
            let mut width = 0;
            let mut flat: Vec<Vec<Option<std::borrow::Cow<'_, str>>>> = Vec::new();
            for item in &items {
                let cells: Vec<Option<std::borrow::Cow<'_, str>>> = match item {
                    Value::Array(own) => own
                        .iter()
                        .map(|v| match v {
                            Value::Bulk(b) => Some(text_of(b)),
                            Value::Int(n) => Some(std::borrow::Cow::Owned(n.to_string())),
                            Value::Simple(s) => Some(std::borrow::Cow::Owned(s.clone())),
                            _ => None,
                        })
                        .collect(),
                    Value::Bulk(b) => vec![Some(text_of(b))],
                    Value::Int(n) => vec![Some(std::borrow::Cow::Owned(n.to_string()))],
                    Value::Simple(s) => vec![Some(std::borrow::Cow::Owned(s.clone()))],
                    _ => vec![None],
                };
                width = width.max(cells.len());
                flat.push(cells);
            }
            for mut cells in flat {
                cells.resize(width, None);
                rows.push(cells);
            }
            let mut out = outcome_rows(rows, started);
            out.columns = (1..=width)
                .map(|i| column(&format!("c{i}"), "text", false))
                .collect();
            out
        }
    }
}

/// What every shape's rows share.
fn outcome_rows(rows: Rows, started: Instant) -> Outcome {
    Outcome {
        rows: rows.rows,
        cut: rows.cut,
        truncated: rows.truncated,
        elapsed_ms: started.elapsed().as_millis() as u64,
        tx: Tx::None,
        ..Outcome::default()
    }
}

/// Open a connection: a Redis server says nothing until asked — `AUTH` with
/// the password, a `PING`, the profile's logical database, a name for
/// `CLIENT LIST`, and the version off `INFO server`.
pub async fn connect(
    target: &Target,
    profile: &DbProfile,
    password: Option<&str>,
) -> Result<Opened, NotOpened> {
    let io = target.open().await?;
    let db: u8 = profile.database.trim().parse().unwrap_or(0);
    let mut redis = Redis {
        io,
        buf: Vec::new(),
        broken: false,
        db,
    };
    let handshake = async {
        if let Some(pw) = password {
            // Redis 6 takes `AUTH user pass`; before it, `AUTH pass` alone.
            match redis.ask(&["AUTH", profile.user.as_str(), pw]).await {
                Ok(Value::Error(text)) => {
                    let lower = text.to_ascii_lowercase();
                    if lower.contains("no password is set") {
                        // The server wants none: on we go.
                    } else if lower.contains("wrong number of arguments") {
                        match redis.ask(&["AUTH", pw]).await {
                            Ok(Value::Error(text)) => {
                                let lower = text.to_ascii_lowercase();
                                if lower.contains("wrongpass") || lower.contains("invalid password")
                                {
                                    return Err(NotOpened::App(AppError::DbAuthRejected));
                                }
                            }
                            Ok(_) => {}
                            Err(_) => return Err(stream()),
                        }
                    } else if lower.contains("wrongpass")
                        || lower.contains("invalid password")
                        || lower.contains("invalid username-password pair")
                        || lower.contains("noauth")
                    {
                        return Err(NotOpened::App(AppError::DbAuthRejected));
                    }
                }
                Ok(_) => {}
                Err(_) => return Err(stream()),
            }
        }
        match redis.ask(&["PING"]).await {
            Ok(Value::Simple(_)) => {}
            // A server that wants a password we did not bring: the question,
            // not a failure.
            Ok(Value::Error(text)) if text.to_ascii_lowercase().contains("noauth") => {
                return Err(NotOpened::App(AppError::DbAuthRejected))
            }
            Ok(Value::Error(_)) => {}
            Ok(_) => {}
            Err(_) => return Err(stream()),
        }
        let db = profile.database.trim();
        if db != "0" && !db.is_empty() {
            match redis.ask(&["SELECT", db]).await {
                Ok(Value::Simple(_)) => {}
                Ok(Value::Error(text)) => return Err(NotOpened::Refused(refused(&text))),
                Ok(_) => {}
                Err(_) => return Err(stream()),
            }
        }
        // Ours to spot in `CLIENT LIST`; a server that refuses it loses nothing.
        drop(redis.ask(&["CLIENT", "SETNAME", "vterm"]).await);
        let version = match redis.ask(&["INFO", "server"]).await {
            Ok(Value::Bulk(bytes)) => String::from_utf8_lossy(&bytes)
                .lines()
                .find_map(|l| l.trim().strip_prefix("redis_version:"))
                .map(|v| format!("Redis {v}"))
                .unwrap_or_default(),
            _ => String::new(),
        };
        Ok(Opened { redis, version })
    };
    match tokio::time::timeout(crate::db::net::OPEN_TIMEOUT, handshake).await {
        Ok(done) => done,
        Err(_) => Err(NotOpened::App(crate::db::no_answer())),
    }
}

fn stream() -> NotOpened {
    tracing::debug!(
        source = "db",
        code = "db-stream-closed",
        "a Redis connection ended (stream closed, protocol error)"
    );
    NotOpened::App(AppError::DbClosed)
}

#[cfg(test)]
mod tests {
    use super::*;

    async fn answer_of(bytes: &[u8]) -> Value {
        let (near, mut far) = tokio::io::duplex(4096);
        let mut io: Io = Box::new(near);
        far.write_all(bytes).await.expect("write");
        let mut buf = Vec::new();
        take_value(&mut io, &mut buf).await.expect("a value")
    }

    #[tokio::test]
    async fn every_shape_of_answer_reads() {
        assert_eq!(answer_of(b"+OK\r\n").await, Value::Simple("OK".into()));
        assert_eq!(
            answer_of(b"-WRONGTYPE Operation against\r\n").await,
            Value::Error("WRONGTYPE Operation against".into())
        );
        assert_eq!(answer_of(b":1000\r\n").await, Value::Int(1000));
        assert_eq!(
            answer_of(b"$5\r\nhello\r\n").await,
            Value::Bulk(b"hello".to_vec())
        );
        assert_eq!(answer_of(b"$-1\r\n").await, Value::Nil);
        assert_eq!(answer_of(b"*-1\r\n").await, Value::Nil);
        assert_eq!(
            answer_of(b"*2\r\n$3\r\nfoo\r\n$3\r\nbar\r\n").await,
            Value::Array(vec![
                Value::Bulk(b"foo".to_vec()),
                Value::Bulk(b"bar".to_vec())
            ])
        );
        assert_eq!(
            answer_of(b"*2\r\n*1\r\n:1\r\n*2\r\n:2\r\n:3\r\n").await,
            Value::Array(vec![
                Value::Array(vec![Value::Int(1)]),
                Value::Array(vec![Value::Int(2), Value::Int(3)]),
            ])
        );
        // A lone `$` with no length yet is not the end of anything.
        let (near, mut far) = tokio::io::duplex(4096);
        let mut io: Io = Box::new(near);
        let mut buf = Vec::new();
        let reading = tokio::spawn(async move { take_value(&mut io, &mut buf).await });
        far.write_all(b"$5\r\nhel").await.expect("write");
        tokio::time::sleep(std::time::Duration::from_millis(10)).await;
        far.write_all(b"lo\r\n").await.expect("write");
        assert_eq!(
            reading.await.expect("joined").expect("a value"),
            Value::Bulk(b"hello".to_vec())
        );
    }

    #[tokio::test]
    async fn what_is_not_the_protocol_is_not_a_value() {
        let (near, mut far) = tokio::io::duplex(4096);
        let mut io: Io = Box::new(near);
        far.write_all(b"!what\r\n").await.expect("write");
        let mut buf = Vec::new();
        assert_eq!(take_value(&mut io, &mut buf).await, Err(NotAValue));
        // The stream ending mid-value is the same refusal.
        let (near, mut far) = tokio::io::duplex(4096);
        let mut io: Io = Box::new(near);
        far.write_all(b"$5\r\nhel").await.expect("write");
        drop(far);
        let mut buf = Vec::new();
        assert_eq!(take_value(&mut io, &mut buf).await, Err(NotAValue));
    }

    #[tokio::test]
    async fn an_answer_that_comes_in_parts_reads_the_same() {
        let (near, mut far) = tokio::io::duplex(16);
        let mut io: Io = Box::new(near);
        let reading = tokio::spawn(async move {
            let mut buf = Vec::new();
            take_value(&mut io, &mut buf).await
        });
        let whole = b"*2\r\n$3\r\nfoo\r\n$3\r\nbar\r\n";
        for byte in whole {
            far.write_all(&[*byte]).await.expect("write");
            tokio::time::sleep(std::time::Duration::from_millis(1)).await;
        }
        assert_eq!(
            reading.await.expect("joined").expect("a value"),
            Value::Array(vec![
                Value::Bulk(b"foo".to_vec()),
                Value::Bulk(b"bar".to_vec())
            ])
        );
    }

    #[tokio::test]
    async fn a_command_is_encoded_as_resp2_arrays() {
        assert_eq!(
            encode(&["SET".into(), "k".into(), "a b".into()]),
            b"*3\r\n$3\r\nSET\r\n$1\r\nk\r\n$3\r\na b\r\n".to_vec()
        );
    }

    #[test]
    fn an_error_reply_is_a_code_and_the_rest() {
        let e = refused("WRONGTYPE Operation against a key holding the wrong kind of value");
        assert_eq!(e.code, "WRONGTYPE");
        assert_eq!(
            e.message,
            "Operation against a key holding the wrong kind of value"
        );
        let e = refused("ERR unknown command 'FOO'");
        assert_eq!(e.code, "ERR");
        let e = refused("no code here");
        assert_eq!(e.code, "");
        assert_eq!(e.message, "no code here");
        let e = refused("MOVED 3999 127.0.0.1:6381");
        assert_eq!(e.code, "MOVED");
    }

    #[tokio::test]
    async fn answers_become_tables_by_their_shape() {
        let now = Instant::now();
        let read = |v: Value| outcome_of(v, 10, true, None, now);
        fn rows(o: &Outcome) -> Vec<Vec<Option<&str>>> {
            o.rows
                .iter()
                .map(|r| r.iter().map(|c| c.as_deref()).collect())
                .collect()
        }
        // A bulk string, an integer, a nil.
        assert_eq!(
            rows(&read(Value::Bulk(b"hello".to_vec()))),
            vec![vec![Some("hello")]]
        );
        assert_eq!(rows(&read(Value::Int(7))), vec![vec![Some("7")]]);
        assert!(read(Value::Int(7)).columns[0].numeric);
        assert_eq!(rows(&read(Value::Nil)), vec![vec![None]]);
        // A scalar array: a row an item.
        assert_eq!(
            rows(&read(Value::Array(vec![
                Value::Bulk(b"a".to_vec()),
                Value::Nil,
                Value::Bulk(b"c".to_vec()),
            ]))),
            vec![vec![Some("a")], vec![None], vec![Some("c")]]
        );
        // Pairs: `HGETALL` in field and value, `WITHSCORES` in member and score.
        let hgetall = outcome_of(
            Value::Array(vec![
                Value::Bulk(b"f1".to_vec()),
                Value::Bulk(b"v1".to_vec()),
                Value::Bulk(b"f2".to_vec()),
                Value::Bulk(b"v2".to_vec()),
            ]),
            10,
            true,
            pairs(&["HGETALL".to_string(), "k".to_string()]),
            now,
        );
        let names: Vec<&str> = hgetall.columns.iter().map(|c| c.name.as_str()).collect();
        assert_eq!(names, ["field", "value"]);
        assert_eq!(rows(&hgetall).len(), 2);
        // An array of arrays: a row an element, the widest names the columns.
        let mixed = read(Value::Array(vec![
            Value::Array(vec![
                Value::Bulk(b"0".to_vec()),
                Value::Array(vec![
                    Value::Bulk(b"k1".to_vec()),
                    Value::Bulk(b"k2".to_vec()),
                ]),
            ]),
            Value::Simple("done".into()),
        ]));
        let names: Vec<&str> = mixed.columns.iter().map(|c| c.name.as_str()).collect();
        assert_eq!(names, ["c1", "c2"]);
        // An empty array: no rows, no columns.
        let empty = read(Value::Array(vec![]));
        assert!(empty.rows.is_empty() && empty.columns.is_empty());
        // A change's simple string says what it changed; a read's is a value.
        let changed = outcome_of(Value::Simple("OK".into()), 10, false, None, now);
        assert_eq!(changed.affected, Some(1));
        assert!(changed.rows.is_empty());
        assert_eq!(
            rows(&read(Value::Simple("PONG".into()))),
            vec![vec![Some("PONG")]]
        );
        // Binary bytes read as hex.
        assert_eq!(
            rows(&read(Value::Bulk(vec![0xff, 0x10]))),
            vec![vec![Some("0xff10")]]
        );
        // Past the cap the rows are dropped and the answer says so.
        let many: Vec<Value> = (0..20)
            .map(|i| Value::Bulk(i.to_string().into_bytes()))
            .collect();
        let cut = read(Value::Array(many));
        assert_eq!(cut.rows.len(), 10);
        assert!(cut.truncated);
    }

    #[tokio::test]
    async fn a_long_bulk_string_is_cut_and_named() {
        const MAX_CELL: usize = crate::db::MAX_CELL;
        let long = vec![b'x'; MAX_CELL + 10];
        let out = outcome_of(Value::Bulk(long), 10, true, None, Instant::now());
        assert_eq!(out.cut, vec![[0, 0]]);
        assert_eq!(out.rows[0][0].as_ref().map(|v| v.len()), Some(MAX_CELL));
    }
}
