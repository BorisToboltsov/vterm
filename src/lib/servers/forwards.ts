// The port-forwarding rules of a server (ADR 0088): what the form's section
// and the dock panel show, what the panel sends, and what a rule looks like as
// the `ssh` command that would raise it. Pure: the backend (`fwd/`) owns the
// live side; here every road a rule is shown on speaks the same words.

import { isValidHost, isValidPort } from "./serverform";
import type { ForwardKind, ForwardRule } from "../types";
import type { MessageKey } from "../i18n";

/** The kind of a rule, as the panel's chips and the form's segments name them. */
export const KIND_KEYS: Record<ForwardKind, MessageKey> = {
  local: "fwd.kindLocal",
  remote: "fwd.kindRemote",
  dynamic: "fwd.kindSocks",
};

/** A rule as the form edits it: every field free, the id named on creation. */
export type ForwardDraft = ForwardRule;

/** The drafts the form starts from: the server's rules, or none for a new one. */
export function forwardsOf(s: { forwards?: ForwardRule[] } | null): ForwardDraft[] {
  return s?.forwards ? s.forwards.map((r) => ({ ...r })) : [];
}

/** A new rule of the form: a local forward to nothing, off until asked. */
export function newForwardDraft(id: string = crypto.randomUUID()): ForwardDraft {
  return {
    id,
    kind: "local",
    enabled: false,
    listenPort: NaN,
    remoteBind: null,
    destHost: "",
    destPort: NaN,
  };
}

/** A rule of the drafts, as it goes to the backend: ports as numbers, trimmed. */
export function ruleOf(d: ForwardDraft): ForwardRule {
  return {
    id: d.id,
    kind: d.kind,
    enabled: d.enabled,
    listenPort: Number(d.listenPort),
    remoteBind: d.kind === "remote" ? d.remoteBind || "127.0.0.1" : null,
    destHost: d.kind === "dynamic" ? "" : d.destHost.trim(),
    destPort: d.kind === "dynamic" ? 0 : Number(d.destPort),
  };
}

/** Whether one field of a draft is wrong (the form paints its border red). */
export function draftProblem(d: ForwardDraft): "port" | "host" | "destPort" | null {
  if (!isValidPort(d.listenPort)) return "port";
  if (d.kind === "remote" && d.remoteBind !== null && d.remoteBind !== "127.0.0.1" && d.remoteBind !== "0.0.0.0") {
    return "host";
  }
  if (d.kind === "dynamic") return null;
  if (!isValidHost(d.destHost.trim())) return "host";
  if (!isValidPort(d.destPort)) return "destPort";
  return null;
}

/** Why the form's rules cannot be saved, or null: a bad field, or the same
 *  port opened twice on the same side (this machine, or the server). */
export function forwardsProblem(drafts: readonly ForwardDraft[]): "badRule" | "clash" | null {
  if (drafts.some((d) => draftProblem(d) !== null)) return "badRule";
  const mine = new Set<number>();
  const servers = new Set<number>();
  for (const d of drafts) {
    const port = Number(d.listenPort);
    if (d.kind === "remote" ? servers.has(port) : mine.has(port)) return "clash";
    (d.kind === "remote" ? servers : mine).add(port);
  }
  return null;
}

/** The rules the form sends, in order. */
export const rulesOf = (drafts: readonly ForwardDraft[]): ForwardRule[] => drafts.map(ruleOf);

/** The bind a `remote` rule asks the server to take; its loopback unless said. */
export const remoteBindOf = (r: Pick<ForwardRule, "kind" | "remoteBind">): string =>
  r.kind === "remote" ? r.remoteBind || "127.0.0.1" : "";

/** A port as the UI prints it: a field still being typed reads as an em dash,
 *  never as `NaN` — the list line and the editor's diagram share the wording. */
export const portText = (p: number): string => (Number.isInteger(p) ? String(p) : "—");

/** One line of the list: `127.0.0.1:5432 → 10.1.30.42:5432`, the rule in words.
 *  A field still being typed reads as an em dash, never as `NaN`. */
export function routeText(r: Pick<ForwardRule, "kind" | "listenPort" | "destHost" | "destPort">): string {
  const port = portText;
  const listen = `127.0.0.1:${port(r.listenPort)}`;
  if (r.kind === "dynamic") return `${listen} ⇄ SOCKS5`;
  if (r.kind === "remote") return `server:${port(r.listenPort)} → ${r.destHost || "—"}:${port(r.destPort)}`;
  return `${listen} → ${r.destHost || "—"}:${port(r.destPort)}`;
}

/** The `ssh` command that would raise the rule — the form's explanation, the
 *  panel's tooltip. `you` is who the command logs in as (`deploy@host`). */
export function sshEquivalent(r: ForwardRule, you: string): string {
  const dest = `${r.destHost}:${r.destPort}`;
  switch (r.kind) {
    case "local":
      return `ssh -L 127.0.0.1:${r.listenPort}:${dest} ${you}`;
    case "remote":
      return `ssh -R ${remoteBindOf(r)}:${r.listenPort}:${dest} ${you}`;
    case "dynamic":
      return `ssh -D 127.0.0.1:${r.listenPort} ${you}`;
  }
}

/** The folded section's preview: how many rules, how many rise on connect. */
export function forwardsSummary(drafts: readonly { enabled: boolean }[]): { total: number; enabled: number } {
  return { total: drafts.length, enabled: drafts.filter((d) => d.enabled).length };
}

/** The i18n key of a stopped-or-failed rule's why, as the backend words it. */
export function whyKey(why: string | null): MessageKey | null {
  switch (why) {
    case "port-in-use":
      return "fwd.whyPortInUse";
    case "listen-failed":
      return "fwd.whyListenFailed";
    case "server-refused":
      return "fwd.whyServerRefused";
    default:
      return null;
  }
}
