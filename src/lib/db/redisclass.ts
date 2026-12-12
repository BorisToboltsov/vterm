// What a Redis command does (ADR 0098), for the question the console asks
// before a run. The window has no list of writing commands — it cannot know
// one — so it knows only three verdicts: a read off the list, a question group
// (`FLUSHDB`/`FLUSHALL`, `KEYS`), and everything else, which asks on a
// read-only connection and runs as it is on any other. What runs without the
// lock lifted is the backend's judgement (db/rediscmd.rs), the same list.

import type { Classified, SqlClass } from "./sqlclass";
import { REDIS_ASKS, REDIS_READS, saidRedis, type RedisAsk } from "./rediscmds";

/** What one Redis command does. */
export function classifyRedis(text: string): Classified {
  const upper = text.trim().split(/\s+/).filter(Boolean).map((w) => w.toUpperCase());
  const verb = upper[0] ?? "?";
  const ask = (Object.keys(REDIS_ASKS) as RedisAsk[]).find((group) =>
    REDIS_ASKS[group].includes(verb),
  );
  const cls: SqlClass = ask ? "admin" : REDIS_READS.includes(saidRedis(upper)) ? "read" : "other";
  return {
    cls,
    verb,
    tables: [],
    confirm: ask ?? null,
    explainable: false,
    analyzable: false,
  };
}
