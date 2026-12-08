import { describe, expect, it } from "vitest";
import { completionStatsFor, recordCompletionStat, resetCompletionStats } from "./completionstats.svelte";

describe("completion stats", () => {
  it("keeps only aggregate counts and durations per endpoint", () => {
    resetCompletionStats("ep-metrics");
    recordCompletionStat("ep-metrics", "requests");
    recordCompletionStat("ep-metrics", "shown", 120);
    recordCompletionStat("ep-metrics", "accepted");
    expect(completionStatsFor("ep-metrics")).toMatchObject({ requests: 1, shown: 1, accepted: 1, totalMs: 120 });
    expect(localStorage.getItem("vterm.aiCompletionStats")).not.toContain("git status");
    resetCompletionStats("ep-metrics");
    expect(completionStatsFor("ep-metrics").requests).toBe(0);
  });
});
