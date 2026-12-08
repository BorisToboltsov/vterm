// Local aggregate counts for inline completion. No command, path, output or reply
// text is stored or sent; the numbers help tune latency and suggestion quality.
import { swallowed } from "../api/diag";
export interface CompletionStats {
  requests: number;
  shown: number;
  accepted: number;
  canceled: number;
  empty: number;
  failed: number;
  invalid: number;
  totalMs: number;
}

export type CompletionStatEvent = Exclude<keyof CompletionStats, "totalMs">;
const KEY = "vterm.aiCompletionStats";
const empty = (): CompletionStats => ({ requests: 0, shown: 0, accepted: 0, canceled: 0, empty: 0, failed: 0, invalid: 0, totalMs: 0 });

function load(): Record<string, CompletionStats> {
  try {
    const raw = JSON.parse(globalThis.localStorage?.getItem(KEY) ?? "{}") as Record<string, Partial<CompletionStats>>;
    return Object.fromEntries(Object.entries(raw).slice(0, 20).map(([id, value]) => [id, {
      ...empty(), ...Object.fromEntries(Object.entries(value).filter(([key, n]) =>
        key in empty() && typeof n === "number" && Number.isFinite(n) && n >= 0)),
    }]));
  } catch { return {}; }
}

const byEndpoint = $state<Record<string, CompletionStats>>(load());

export function completionStatsFor(endpointId: string | null | undefined): CompletionStats {
  return byEndpoint[endpointId ?? ""] ?? empty();
}

export function recordCompletionStat(endpointId: string | null | undefined, event: CompletionStatEvent, elapsedMs = 0): void {
  if (!endpointId) return;
  const stats = byEndpoint[endpointId] ?? (byEndpoint[endpointId] = empty());
  stats[event]++;
  if (["shown", "empty", "failed", "invalid"].includes(event)) {
    stats.totalMs += Math.max(0, Math.round(elapsedMs));
  }
  try { globalThis.localStorage?.setItem(KEY, JSON.stringify(byEndpoint)); }
  catch (e) { swallowed("ai", "local completion counters were not saved", e); }
}

export function resetCompletionStats(endpointId: string | null | undefined): void {
  if (!endpointId) return;
  delete byEndpoint[endpointId];
  try { globalThis.localStorage?.setItem(KEY, JSON.stringify(byEndpoint)); }
  catch (e) { swallowed("ai", "local completion counters were not reset", e); }
}
