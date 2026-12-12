// The Redis overview's own judgement (ADR 0100): pure thresholds over the
// answer, the same numbers whatever draws them. What the server refused to
// tell is null — «unavailable», never counted as zero.

import type { RedisOverview } from "../types";

/** Memory at this share of the limit with `noeviction` asks for attention. */
export const MEMORY_ATTN = 0.8;
/** Connections at this share of the limit ask for attention. */
export const CONNS_ATTN = 0.9;
/** A slow command of the last minute is counted this late after it ran. */
export const SLOW_WINDOW_S = 60;

export interface RedisProblem {
  kind: "memory" | "slow" | "conns";
  /** The share for `memory`/`conns`, the count for `slow`. */
  value: number;
  level: "warn" | "bad";
}

/** What asks for attention on a Redis server: memory near its limit with no
 *  eviction to free it (writes then fail), slow commands of the last minute,
 *  connections near their limit. */
export function overviewProblems(o: RedisOverview, now: number = Date.now()): RedisProblem[] {
  const out: RedisProblem[] = [];
  if (o.memory !== null && o.maxMemory !== null && o.maxMemory > 0 && o.policy === "noeviction") {
    const share = o.memory / o.maxMemory;
    if (share >= 0.95) out.push({ kind: "memory", value: share, level: "bad" });
    else if (share >= MEMORY_ATTN) out.push({ kind: "memory", value: share, level: "warn" });
  }
  const lastMinute = o.slow.filter((e) => now / 1000 - e.at <= SLOW_WINDOW_S).length;
  if (lastMinute > 0) out.push({ kind: "slow", value: lastMinute, level: "warn" });
  if (o.conns !== null && o.maxConns !== null && o.maxConns > 0) {
    const share = o.conns / o.maxConns;
    if (share >= CONNS_ATTN) out.push({ kind: "conns", value: share, level: share >= 0.97 ? "bad" : "warn" });
  }
  return out;
}

/** The cache hit share, 0…100 — null when the server did not tell. */
export function hitPct(o: RedisOverview): number | null {
  if (o.hits === null || o.misses === null) return null;
  const all = o.hits + o.misses;
  return all === 0 ? null : Math.round((100 * o.hits) / all);
}
