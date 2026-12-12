// The Redis commands that read (ADR 0098): one list, held by the window and by
// the backend — `rediscmds.cases.json` (written by `rediscmds.test.ts`) keeps
// the two one, and a Rust test reads it back. A command in the list runs
// without a question; anything else — known or not — asks before it runs,
// because read-only here is this list alone: the server has no mode to hold,
// and the real boundary is the user's permissions.
//
// The two question groups are the window's own: they ask on any server, before
// read-only is even considered.

/** The commands that read, with their reading subcommands where they differ
 *  (`OBJECT ENCODING` reads; the verb alone does not). Same words as the
 *  backend's `db/rediscmd.rs`. */
export const REDIS_READS: readonly string[] = [
  // Keys
  "DBSIZE", "EXISTS", "TYPE", "TTL", "PTTL", "EXPIRETIME", "PEXPIRETIME", "RANDOMKEY", "SCAN",
  "DUMP", "SORT_RO", "LCS", "KEYS", "OBJECT ENCODING", "OBJECT REFCOUNT", "OBJECT IDLETIME",
  "OBJECT FREQ", "OBJECT HELP",
  // Strings and bits
  "GET", "GETRANGE", "STRLEN", "MGET", "SUBSTR", "BITCOUNT", "BITPOS", "BITFIELD_RO",
  // Hash
  "HGET", "HMGET", "HGETALL", "HKEYS", "HLEN", "HVALS", "HSCAN", "HSTRLEN", "HRANDFIELD",
  // Lists
  "LINDEX", "LLEN", "LPOS", "LRANGE",
  // Sets
  "SCARD", "SDIFF", "SINTER", "SINTERCARD", "SMEMBERS", "SMISMEMBER", "SISMEMBER", "SRANDMEMBER",
  "SSCAN", "SUNION",
  // Sorted sets
  "ZCARD", "ZCOUNT", "ZLEXCOUNT", "ZMSCORE", "ZRANDMEMBER", "ZRANGE", "ZRANGEBYSCORE",
  "ZRANGEBYLEX", "ZRANK", "ZREVRANGE", "ZREVRANGEBYSCORE", "ZREVRANGEBYLEX", "ZREVRANK", "ZSCAN",
  "ZSCORE", "ZDIFF", "ZINTER", "ZUNION",
  // Streams, HyperLogLog, geo
  "XLEN", "XRANGE", "XREVRANGE", "XINFO", "PFCOUNT",
  "GEODIST", "GEOHASH", "GEOPOS", "GEOSEARCH",
  // Server
  "INFO", "COMMAND", "COMMAND COUNT", "COMMAND INFO", "COMMAND DOCS", "COMMAND GETKEYS",
  "TIME", "PING", "ECHO", "LASTSAVE",
  "SLOWLOG GET", "SLOWLOG LEN", "SLOWLOG HELP",
  "CONFIG GET", "CONFIG STATS", "CONFIG HELP",
  "CLIENT ID", "CLIENT GETNAME", "CLIENT LIST", "CLIENT INFO", "CLIENT HELP",
  "ACL WHOAMI", "ACL GETUSER", "ACL LIST", "ACL CAT", "ACL USERS", "ACL HELP",
  "MEMORY USAGE", "MEMORY STATS", "MEMORY DOCTOR", "MEMORY HELP",
  "CLUSTER INFO", "CLUSTER NODES", "CLUSTER SLOTS", "CLUSTER KEYSLOT",
  "CLUSTER COUNTKEYSINSLOT", "CLUSTER GETKEYSINSLOT", "CLUSTER MYID", "CLUSTER SHARDS",
  "CLUSTER LINKS", "CLUSTER HELP",
  "LATENCY LATEST", "LATENCY HISTORY", "LATENCY GRAPH", "LATENCY HISTOGRAM",
  "LATENCY DOCTOR", "LATENCY HELP",
];

/** The commands that ask on any server, whatever their reading: they walk or
 *  erase everything the database holds. */
export type RedisAsk = "flush" | "keys";

/** What a command of one of the question groups is asked with. */
export const REDIS_ASKS: Readonly<Record<RedisAsk, readonly string[]>> = {
  flush: ["FLUSHDB", "FLUSHALL"],
  keys: ["KEYS"],
};

/** The commands that do not run at all (the backend refuses them,
 *  `db-redis-state`): they change the state of this connection — a
 *  transaction, the protocol, a subscription or a reset. */
export const REDIS_STATE: readonly string[] = [
  "MULTI", "EXEC", "DISCARD", "WATCH", "UNWATCH", "HELLO", "RESET", "SUBSCRIBE", "PSUBSCRIBE",
  "SSUBSCRIBE",
];

/** The first argument stands under the verb where subcommands differ, as the
 *  backend judges the same words. */
export function saidRedis(upper: readonly string[]): string {
  if (upper.length < 2) return upper[0] ?? "";
  const joined = `${upper[0]} ${upper[1]}`;
  return REDIS_READS.includes(joined) ? joined : upper[0];
}
