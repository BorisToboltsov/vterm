// The commands a key document's edits become (ADR 0099), and the key's value
// as the grid's Outcome. A value is written in double quotes with `\xHH` for
// the signs a command line cannot hold — the same rules the backend's argv
// reader follows, so what is shown is what runs. Hash fields and a string's
// value alone are edited; the other types read only.

import type { DbOutcome, RedisKey } from "../types";

/** A value as one quoted word of a Redis command. */
export function quoteRedis(value: string): string {
  let out = '"';
  for (const ch of value) {
    if (ch === '"' || ch === "\\") out += `\\x${ch.charCodeAt(0).toString(16).padStart(2, "0")}`;
    else if (ch === "\n") out += "\\n";
    else if (ch === "\r") out += "\\r";
    else out += ch;
  }
  return `${out}"`;
}

/** A hash field's edit: set to a value, or (null) deleted. */
export function hashEdit(key: string, field: string, value: string | null): string {
  if (value === null) return `HDEL ${quoteRedis(key)} ${quoteRedis(field)}`;
  return `HSET ${quoteRedis(key)} ${quoteRedis(field)} ${quoteRedis(value)}`;
}

/** A string's value, its TTL kept. */
export function stringEdit(key: string, value: string): string {
  return `SET ${quoteRedis(key)} ${quoteRedis(value)} KEEPTTL`;
}

/** The console's read of a key of this kind (the tree's «To the console»). */
export function keyRead(kind: string, key: string): string {
  const k = quoteRedis(key);
  switch (kind) {
    case "hash":
      return `HGETALL ${k}`;
    case "list":
      return `LRANGE ${k} 0 -1`;
    case "set":
      return `SMEMBERS ${k}`;
    case "zset":
      return `ZRANGE ${k} 0 -1 WITHSCORES`;
    case "stream":
      return `XRANGE ${k} - +`;
    default:
      return `GET ${k}`;
  }
}

/** A key's value as the grid's Outcome: the page it holds, its columns named. */
export function keyOutcome(k: RedisKey): DbOutcome {
  if (k.text !== null) {
    return {
      columns: [{ name: "value", typeName: "text", numeric: false, table: null, column: null, key: false }],
      rows: [[k.text]],
      cut: [],
      truncated: !k.whole,
      affected: null,
      elapsedMs: 0,
      notices: [],
      error: k.error,
      read: true,
      tx: "none",
      backslashEscapes: false,
    };
  }
  return {
    columns: k.columns.map((name) => ({
      name,
      typeName: name === "score" || name === "index" ? "integer" : "text",
      numeric: name === "score" || name === "index",
      table: null,
      column: null,
      key: name === "field" || name === "member" || name === "id",
    })),
    rows: k.rows,
    cut: [],
    truncated: !k.whole,
    affected: null,
    elapsedMs: 0,
    notices: [],
    error: k.error,
    read: true,
    tx: "none",
    backslashEscapes: false,
  };
}
