//! What a Redis command is, judged where it runs (ADR 0098).
//!
//! The window splits and classifies to ask its question before a run; whether a
//! command may run without the lock lifted is decided here, over the same list
//! the window holds (`rediscmds.cases.json` keeps the two one). Read-only is a
//! list of command names, not a mode of the server's: Redis has none, and the
//! real boundary is the user's permissions. What the list does not know is a
//! change — it asks.
//!
//! Ten commands change the state of this connection itself (a transaction, the
//! protocol, a subscription, a reset); they do not run at all, consent or not.
//!
//! The recording's line comes from here too: the verb and the key's prefix —
//! up to its last colon, with a `*` — never the value, which a key name must
//! not stand for either (INVARIANTS: a name can be a user's identifier).

use crate::db::sql::{Checked, Effect};
use crate::model::DbKind;

/// The commands that read: each name (and, for the ones with subcommands, the
/// first argument) says so. Incomplete by design — unknown asks. `KEYS` reads
/// but walks every key: the window asks about it on any server.
const READING: &[&str] = &[
    // Keys
    "DBSIZE",
    "EXISTS",
    "TYPE",
    "TTL",
    "PTTL",
    "EXPIRETIME",
    "PEXPIRETIME",
    "RANDOMKEY",
    "SCAN",
    "DUMP",
    "SORT_RO",
    "LCS",
    "KEYS",
    "OBJECT ENCODING",
    "OBJECT REFCOUNT",
    "OBJECT IDLETIME",
    "OBJECT FREQ",
    "OBJECT HELP",
    // Strings and bits
    "GET",
    "GETRANGE",
    "STRLEN",
    "MGET",
    "SUBSTR",
    "BITCOUNT",
    "BITPOS",
    "BITFIELD_RO",
    // Hash
    "HGET",
    "HMGET",
    "HGETALL",
    "HKEYS",
    "HLEN",
    "HVALS",
    "HSCAN",
    "HSTRLEN",
    "HRANDFIELD",
    // Lists
    "LINDEX",
    "LLEN",
    "LPOS",
    "LRANGE",
    // Sets
    "SCARD",
    "SDIFF",
    "SINTER",
    "SINTERCARD",
    "SMEMBERS",
    "SMISMEMBER",
    "SISMEMBER",
    "SRANDMEMBER",
    "SSCAN",
    "SUNION",
    // Sorted sets
    "ZCARD",
    "ZCOUNT",
    "ZLEXCOUNT",
    "ZMSCORE",
    "ZRANDMEMBER",
    "ZRANGE",
    "ZRANGEBYSCORE",
    "ZRANGEBYLEX",
    "ZRANK",
    "ZREVRANGE",
    "ZREVRANGEBYSCORE",
    "ZREVRANGEBYLEX",
    "ZREVRANK",
    "ZSCAN",
    "ZSCORE",
    "ZDIFF",
    "ZINTER",
    "ZUNION",
    // Streams, HyperLogLog, geo
    "XLEN",
    "XRANGE",
    "XREVRANGE",
    "XINFO",
    "PFCOUNT",
    "GEODIST",
    "GEOHASH",
    "GEOPOS",
    "GEOSEARCH",
    // Server
    "INFO",
    "COMMAND",
    "COMMAND COUNT",
    "COMMAND INFO",
    "COMMAND DOCS",
    "COMMAND GETKEYS",
    "TIME",
    "PING",
    "ECHO",
    "LASTSAVE",
    "SLOWLOG GET",
    "SLOWLOG LEN",
    "SLOWLOG HELP",
    "CONFIG GET",
    "CONFIG STATS",
    "CONFIG HELP",
    "CLIENT ID",
    "CLIENT GETNAME",
    "CLIENT LIST",
    "CLIENT INFO",
    "CLIENT HELP",
    "ACL WHOAMI",
    "ACL GETUSER",
    "ACL LIST",
    "ACL CAT",
    "ACL USERS",
    "ACL HELP",
    "MEMORY USAGE",
    "MEMORY STATS",
    "MEMORY DOCTOR",
    "MEMORY HELP",
    "CLUSTER INFO",
    "CLUSTER NODES",
    "CLUSTER SLOTS",
    "CLUSTER KEYSLOT",
    "CLUSTER COUNTKEYSINSLOT",
    "CLUSTER GETKEYSINSLOT",
    "CLUSTER MYID",
    "CLUSTER SHARDS",
    "CLUSTER LINKS",
    "CLUSTER HELP",
    "LATENCY LATEST",
    "LATENCY HISTORY",
    "LATENCY GRAPH",
    "LATENCY HISTOGRAM",
    "LATENCY DOCTOR",
    "LATENCY HELP",
];

/// The commands that change the state of this connection itself (ADR 0098):
/// a transaction's queue, the protocol's handshake and reset, a subscription's
/// answer format. None of them runs, consent or not — the connection's state
/// is ours to keep, or nothing after it can be read reliably.
pub const STATE: &[&str] = &[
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
];

/// The first argument stands under the verb for the commands whose subcommands
/// differ: the `OBJECT` subcommands the plan names read, the rest does not.
fn said(upper: &[String]) -> String {
    if upper.len() < 2 {
        return upper.first().cloned().unwrap_or_default();
    }
    let joined = format!("{} {}", upper[0], upper[1]);
    if READING.iter().any(|r| *r == joined) {
        joined
    } else {
        upper[0].clone()
    }
}

/// The name of a state command the text begins with, if it does.
pub fn state_command(upper: &[String]) -> Option<String> {
    let head = upper.first()?;
    STATE.iter().find(|s| **s == head).map(|s| (*s).to_string())
}

/// The commands whose key is not their first argument: the verb and one more
/// word stand before it (`OBJECT <sub> <key>`, `MEMORY USAGE <key>`,
/// `XINFO <sub> <key>`, `SINTERCARD <numkeys> <key…>`, `LMPOP/ZMPOP <numkeys>
/// <key…>`).
const KEY_LATER: &[&str] = &["OBJECT", "MEMORY", "XINFO", "SINTERCARD", "LMPOP", "ZMPOP"];
/// The commands whose arguments are code, not keys.
const NO_KEY: &[&str] = &[
    "EVAL",
    "EVALSHA",
    "FCALL",
    "INFO",
    "CONFIG",
    "CLIENT",
    "FLUSHALL",
    "FLUSHDB",
    "DBSIZE",
    "PING",
    "ECHO",
    "SCAN",
    "SLOWLOG",
    "SELECT",
    "AUTH",
    "WAIT",
    "TIME",
    "LASTSAVE",
    "SAVE",
    "BGSAVE",
    "BGREWRITEAOF",
    "COMMAND",
    "SHUTDOWN",
    "SWAPDB",
    "CLUSTER",
    "SENTINEL",
];

/// The recording's line: the verb, and the key's prefix when there is one — up
/// to its last colon, with a `*`. A key name can be a user's identifier
/// (`session:9f3a…`, `rate:limit:203.0.113.7`); the prefix says what was
/// touched without saying to whom. The value never appears.
pub fn audit_of(upper: &[String], argv: &[String]) -> String {
    let mut verb = upper.first().cloned().unwrap_or_default();
    let key = if verb.is_empty() || NO_KEY.contains(&verb.as_str()) {
        None
    } else if KEY_LATER.contains(&verb.as_str()) {
        // The key stands third: after the verb, a subcommand or a count, and
        // the line says both of them — `OBJECT ENCODING session:*`.
        if let Some(sub) = upper
            .get(1)
            .filter(|s| !s.chars().all(|c| c.is_ascii_digit()))
        {
            verb = format!("{verb} {sub}");
        }
        (upper.len() >= 3).then(|| argv.get(2).cloned()).flatten()
    } else {
        argv.get(1).cloned()
    };
    match key {
        Some(key) if key.contains(':') => {
            let to = key.rfind(':').expect("a colon") + 1;
            format!("{verb} {}*", &key[..to])
        }
        Some(key) if !key.is_empty() => format!("{verb} {key}"),
        _ => verb,
    }
}

/// One command of the window's console line, as argv — the words redis-cli
/// would make of it (`sdssplitargs`): words split on spaces, tabs and newlines;
/// inside `"…"` a `\xHH`, `\n`, `\r`, `\t`, `\a`, `\b` and a `\` before any
/// other sign gives that sign; inside `'…'` only `\'`; a bare word keeps its
/// backslashes as they are. A newline outside quotes ends the command.
pub fn argv(text: &str) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    let mut current = String::new();
    let mut quoted = false; // inside "…"
    let mut single = false; // inside '…'
    let chars: Vec<char> = text.chars().collect();
    let mut i = 0;
    let ended = |current: &mut String, out: &mut Vec<String>| {
        if !current.is_empty() {
            // The sentinel of an opened-then-closed empty pair goes: the word
            // stands, an empty one included.
            if let Some(stripped) = current.strip_prefix('\u{0}') {
                out.push(stripped.to_string());
                current.clear();
            } else {
                out.push(std::mem::take(current));
            }
        }
    };
    while i < chars.len() {
        let c = chars[i];
        if !quoted && !single && (c == ' ' || c == '\t' || c == '\r') {
            ended(&mut current, &mut out);
            i += 1;
            continue;
        }
        if !quoted && !single && c == '\n' {
            // A newline outside quotes ends the command: the next line is
            // another one, never a word of this.
            ended(&mut current, &mut out);
            break;
        }
        if !quoted && !single && c == '#' && current.is_empty() {
            // redis-cli: a `#` at the start of a word is a comment to the end
            // of the line.
            while i < chars.len() && chars[i] != '\n' {
                i += 1;
            }
            continue;
        }
        if !quoted && !single && c == '"' {
            quoted = true;
            // An empty pair is an empty argument — kept by a sentinel below.
            if current.is_empty() {
                current.push('\u{0}');
            }
            i += 1;
            continue;
        }
        if !quoted && !single && c == '\'' {
            single = true;
            if current.is_empty() {
                current.push('\u{0}');
            }
            i += 1;
            continue;
        }
        if quoted && c == '"' {
            quoted = false;
            i += 1;
            continue;
        }
        if single && c == '\'' {
            single = false;
            i += 1;
            continue;
        }
        if quoted && c == '\\' {
            let next = chars.get(i + 1).copied();
            match next {
                Some('n') => {
                    current.push('\n');
                    i += 2;
                }
                Some('r') => {
                    current.push('\r');
                    i += 2;
                }
                Some('t') => {
                    current.push('\t');
                    i += 2;
                }
                Some('a') => {
                    current.push('\u{7}');
                    i += 2;
                }
                Some('b') => {
                    current.push('\u{8}');
                    i += 2;
                }
                Some('x') => {
                    let hex: String = chars[i + 2..]
                        .iter()
                        .take_while(|c| c.is_ascii_hexdigit())
                        .take(2)
                        .collect();
                    if hex.len() == 2 {
                        if let Some(b) = u8::from_str_radix(&hex, 16)
                            .ok()
                            .and_then(|b| char::from_u32(b as u32))
                        {
                            current.push(b);
                        }
                        i += 2 + hex.len();
                    } else {
                        current.push('\\');
                        i += 1;
                    }
                }
                Some(other) => {
                    // `\"` and any other escaped sign give that sign.
                    current.push(other);
                    i += 2;
                }
                None => {
                    current.push('\\');
                    i += 1;
                }
            }
            continue;
        }
        if single && c == '\\' && chars.get(i + 1) == Some(&'\'') {
            current.push('\'');
            i += 2;
            continue;
        }
        current.push(c);
        i += 1;
    }
    ended(&mut current, &mut out);
    // The sentinel of an empty quoted argument back to an empty word.
    out.iter_mut().for_each(|w| {
        if w == "\u{0}" {
            w.clear();
        }
    });
    out
}

/// What the backend needs to know of a command before it runs: the [`Checked`]
/// SQL already uses, with what a Redis command makes of it. `count` — commands
/// in the text (one a line); `read` and `safe` — the name (and its first
/// argument, for the commands with subcommands) is in the list of reading
/// commands; the rest is false, `Effect::Keep` and no edits (stage 2). The
/// recording's line — the verb and the key's prefix.
pub fn check(kind: DbKind, text: &str) -> Checked {
    debug_assert_eq!(kind, DbKind::Redis);
    let argvs: Vec<Vec<String>> = command_lines(text)
        .into_iter()
        .filter(|line| !line.trim().is_empty() && !line.trim_start().starts_with('#'))
        .map(|line| argv(&line))
        .filter(|a| !a.is_empty())
        .collect();
    let count = argvs.len();
    let mut edit = false;
    let (read, safe, audit) = match argvs.as_slice() {
        [one] => {
            let upper: Vec<String> = one.iter().map(|w| w.to_ascii_uppercase()).collect();
            let name = said(&upper);
            let safe = READING.iter().any(|r| *r == name);
            // The forms a key document's edits take (ADR 0099), and nothing
            // else: exact argument counts, judged before anything runs.
            edit = match (upper[0].as_str(), one.len()) {
                ("HSET", 4) => true,
                ("HDEL", 3) => true,
                ("SET", 4) => one[3].eq_ignore_ascii_case("KEEPTTL"),
                _ => false,
            };
            (safe, safe, audit_of(&upper, one))
        }
        _ => (false, false, String::new()),
    };
    Checked {
        count,
        read,
        safe,
        outlasts: false,
        remode: false,
        effect: Effect::Keep,
        edit,
        audit,
    }
}

/// The command lines of the text: a newline inside quotes is a value's own,
/// as `argv` reads it and the window's splitter does.
fn command_lines(text: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut line = String::new();
    let mut quoted = false;
    let mut single = false;
    let mut escaped = false;
    for c in text.chars() {
        match c {
            _ if escaped => {
                line.push(c);
                escaped = false;
            }
            '\\' if quoted => {
                line.push(c);
                escaped = true;
            }
            '"' if !single => {
                quoted = !quoted;
                line.push(c);
            }
            '\'' if !quoted => {
                single = !single;
                line.push(c);
            }
            '\n' if !quoted && !single => out.push(std::mem::take(&mut line)),
            _ => line.push(c),
        }
    }
    out.push(line);
    out
}

/// The argv of a command with its verbs upper-cased, for matching.
pub fn upper_argv(text: &str) -> Vec<String> {
    argv(text)
        .into_iter()
        .map(|w| w.to_ascii_uppercase())
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn judged(text: &str) -> Checked {
        check(DbKind::Redis, text)
    }

    #[test]
    fn words_split_like_redis_cli_splits_them() {
        assert_eq!(argv("SET key hello"), vec!["SET", "key", "hello"]);
        assert_eq!(argv("  SET\tkey\r\nGET key "), vec!["SET", "key"]);
        assert_eq!(argv("SET k \"two words\""), vec!["SET", "k", "two words"]);
        assert_eq!(argv("SET k \"a\\nb\""), vec!["SET", "k", "a\nb"]);
        assert_eq!(argv("SET k \"\\x41\\x42\""), vec!["SET", "k", "AB"]);
        assert_eq!(
            argv("SET k \"quote\\\"there\""),
            vec!["SET", "k", "quote\"there"]
        );
        assert_eq!(argv("SET k 'two words'"), vec!["SET", "k", "two words"]);
        assert_eq!(argv("SET k 'it\\'s'"), vec!["SET", "k", "it's"]);
        // A backslash in a bare word is an ordinary character.
        assert_eq!(argv("SET k C:\\path"), vec!["SET", "k", "C:\\path"]);
        assert_eq!(argv("SET k 'a\\nb'"), vec!["SET", "k", "a\\nb"]);
        // An empty pair of quotes is an empty argument.
        assert_eq!(argv("SET k \"\""), vec!["SET", "k", ""]);
        // A newline outside quotes ends the command; inside quotes it is a value.
        assert_eq!(argv("SET k \"two\nlines\""), vec!["SET", "k", "two\nlines"]);
        // A comment to the end of its line.
        assert_eq!(argv("GET k # the key\nSET k 1"), vec!["GET", "k"]);
    }

    #[test]
    fn the_reading_list_reads_without_a_question_and_the_rest_asks() {
        for name in [
            "GET",
            "GET key",
            "HGETALL k",
            "SCAN 0",
            "INFO",
            "DBSIZE",
            "KEYS *",
            "OBJECT ENCODING k",
            "OBJECT HELP",
            "OBJECT FREQ k",
            "OBJECT IDLETIME k",
            "OBJECT REFCOUNT k",
            "SLOWLOG GET 10",
            "CONFIG GET maxmemory",
            "CLIENT LIST",
            "MEMORY USAGE k",
            "XINFO STREAM k",
            "CLUSTER INFO",
            "PING",
        ] {
            let c = judged(name);
            assert!(c.safe && c.read && c.count == 1, "{name}: {:?}", c);
        }
        for name in [
            "SET k v",
            "DEL k",
            "FLUSHALL",
            "FLUSHDB",
            "HSET k f v",
            "EXPIRE k 60",
            "JSON.GET k",
            "SOMETHINGNEW",
        ] {
            let c = judged(name);
            assert!(!c.safe && !c.read, "{name}: {:?}", c);
        }
        // A subcommand the list does not know asks, whichever verb it rides on.
        let c = judged("OBJECT UNKOWNSUB k");
        assert!(!c.safe, "an unknown subcommand asks");
    }

    #[test]
    fn two_commands_in_the_text_count_two() {
        let c = judged("GET a\nSET a 1");
        assert_eq!(c.count, 2);
        let one = judged("GET \"a\nb\"");
        assert_eq!(one.count, 1, "a newline inside quotes is a value");
        assert_eq!(judged("").count, 0);
        assert_eq!(judged("# just a comment\n").count, 0);
    }

    #[test]
    fn each_of_the_ten_state_commands_is_named() {
        for name in STATE {
            assert_eq!(
                state_command(&upper_argv(&format!("{name} arg"))),
                Some(name.to_string())
            );
        }
        assert_eq!(state_command(&upper_argv("GET k")), None);
        assert_eq!(state_command(&upper_argv("")), None);
    }

    #[test]
    fn the_recordings_line_holds_the_verb_and_the_keys_prefix_never_the_value() {
        let of = |text: &str| judged(text).audit;
        assert_eq!(of("SET session:9f3a v"), "SET session:*");
        assert_eq!(of("DEL rate:limit:203.0.113.7"), "DEL rate:limit:*");
        assert_eq!(of("GET plainkey"), "GET plainkey");
        assert_eq!(of("HSET h f value-with-colon:1"), "HSET h");
        assert_eq!(
            of("OBJECT ENCODING session:9f3a"),
            "OBJECT ENCODING session:*"
        );
        assert_eq!(of("MEMORY USAGE big:hash"), "MEMORY USAGE big:*");
        assert_eq!(of("XINFO STREAM jobs:stream"), "XINFO STREAM jobs:*");
        assert_eq!(of("INFO server"), "INFO");
        assert_eq!(of("CONFIG GET maxmemory"), "CONFIG");
        assert_eq!(of("CLIENT KILL ID 1"), "CLIENT");
        assert_eq!(of("FLUSHALL"), "FLUSHALL");
        assert_eq!(of("EVAL \"return 1\" 0 secretvalue"), "EVAL");
        let never = of("SET k LEAKMARK-value");
        assert!(!never.contains("LEAKMARK-value"), "{never}");
    }

    /// The window holds the same list (`rediscmds.cases.json`, written by
    /// `rediscmds.test.ts`): every name in the file is a safe read here, and
    /// no name here is missing from the file.
    #[test]
    fn the_reading_list_is_the_windows_list() {
        #[derive(serde::Deserialize)]
        struct Cases {
            reads: Vec<String>,
        }
        let theirs: Cases =
            serde_json::from_str(include_str!("../../../src/lib/db/rediscmds.cases.json"))
                .expect("the cases");
        let mine: std::collections::HashSet<&str> = READING.iter().copied().collect();
        for name in &theirs.reads {
            assert!(
                mine.contains(name.as_str()),
                "the window says `{name}` reads, the backend does not"
            );
        }
        for name in &mine {
            assert!(
                theirs.reads.iter().any(|r| r == name),
                "the backend says `{name}` reads, the window does not"
            );
        }
    }
}
