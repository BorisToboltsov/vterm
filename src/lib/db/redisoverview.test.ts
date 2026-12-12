import { describe, expect, it } from "vitest";
import type { RedisOverview } from "../types";
import { hitPct, overviewProblems, CONNS_ATTN, MEMORY_ATTN } from "./redisoverview";

// The overview's own judgement (ADR 0100): thresholds over the answer — memory
// near its limit with nothing to evict, slow commands of the last minute,
// connections near their limit — and what the server refused to tell never
// counts as zero.
const overview = (over: Partial<RedisOverview> = {}): RedisOverview => ({
  error: null,
  memory: null,
  maxMemory: null,
  policy: null,
  maxConns: null,
  keys: null,
  ops: null,
  hits: null,
  misses: null,
  conns: null,
  slow: [],
  clients: [],
  ...over,
});

const NOW = Date.now();

describe("overview problems", () => {
  it("says nothing of a healthy server", () => {
    expect(overviewProblems(overview({ memory: 100, maxMemory: 1000, policy: "allkeys-lru", conns: 5, maxConns: 100 }), NOW)).toEqual([]);
    expect(overviewProblems(overview({ memory: 990, maxMemory: 1000, policy: "allkeys-lru" }), NOW)).toEqual([]);
  });

  it("memory at the limit with nothing to evict, in two steps", () => {
    const withPolicy = (share: number) => overview({ memory: share, maxMemory: 100, policy: "noeviction" });
    expect(overviewProblems(withPolicy(79), NOW)).toEqual([]);
    expect(overviewProblems(withPolicy(MEMORY_ATTN * 100), NOW)).toEqual([{ kind: "memory", value: expect.any(Number), level: "warn" }]);
    expect(overviewProblems(withPolicy(96), NOW)).toEqual([{ kind: "memory", value: expect.any(Number), level: "bad" }]);
    // No limit told — no share to judge.
    expect(overviewProblems(overview({ memory: 9, maxMemory: 0, policy: "noeviction" }), NOW)).toEqual([]);
    expect(overviewProblems(overview({ memory: 9, policy: "noeviction" }), NOW)).toEqual([]);
  });

  it("slow commands count only those of the last minute", () => {
    const now = 1_000_000;
    const o = overview({ slow: [
      { id: 1, at: now - 30, us: 1000, command: "KEYS *" },
      { id: 2, at: now - 120, us: 1000, command: "GET k" },
    ] });
    expect(overviewProblems(o, now * 1000)).toEqual([{ kind: "slow", value: 1, level: "warn" }]);
    expect(overviewProblems(overview({ slow: [{ id: 3, at: now - 600, us: 1, command: "GET k" }] }), now * 1000)).toEqual([]);
  });

  it("connections near their limit", () => {
    expect(overviewProblems(overview({ conns: 89, maxConns: 100 }), NOW)).toEqual([]);
    expect(overviewProblems(overview({ conns: CONNS_ATTN * 100, maxConns: 100 }), NOW)).toEqual([{ kind: "conns", value: expect.any(Number), level: "warn" }]);
    expect(overviewProblems(overview({ conns: 98, maxConns: 100 }), NOW)).toEqual([{ kind: "conns", value: expect.any(Number), level: "bad" }]);
    expect(overviewProblems(overview({ conns: 98, maxConns: 0 }), NOW)).toEqual([]);
  });
});

describe("cache hits", () => {
  it("is the share of all lookups, null when the server did not tell", () => {
    expect(hitPct(overview({ hits: 75, misses: 25 }))).toBe(75);
    expect(hitPct(overview({ hits: 0, misses: 0 }))).toBeNull();
    expect(hitPct(overview({ hits: 10 }))).toBeNull();
    expect(hitPct(overview())).toBeNull();
  });
});
