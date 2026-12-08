// Port forwarding (ADR 0088): the session's rule states from the backend's
// registry, raising and stopping one rule by hand, and the panel's edit road
// to a server's rules. Only the forwarding panel and its modal call these
// (`vterm/owned-imports`).
import { listen } from "@tauri-apps/api/event";
import type { ForwardRule, ForwardState, ServerProfile } from "../types";
import { call } from "./call";

/** A rule's state as the backend words it (mirrors fwd/mod.rs `ForwardState`). */
export type { ForwardState } from "../types";

/** The event of a session's rule snapshot: `fwd://state/{sessionId}`. */
export const fwdEvent = (sessionId: string): string => `fwd://state/${sessionId}`;

/** The session's rule states — what the panel opens with. */
export function fwdList(sessionId: string): Promise<ForwardState[]> {
  return call<ForwardState[]>("fwd_list", { sessionId });
}

/** Raise one rule by hand; the states as they stand after. */
export function fwdStart(sessionId: string, ruleId: string): Promise<ForwardState[]> {
  return call<ForwardState[]>("fwd_start", { sessionId, ruleId });
}

/** Stop one rule: no new connections, the live ones finish. */
export function fwdStop(sessionId: string, ruleId: string): Promise<ForwardState[]> {
  return call<ForwardState[]>("fwd_stop", { sessionId, ruleId });
}

/** Keep a server's rules and bring its live sessions to them; the profile as
 *  it now stands. The backend applies the diff (`fwd::sync_server`). */
export function setServerForwards(serverId: string, forwards: ForwardRule[]): Promise<ServerProfile> {
  return call<ServerProfile>("set_server_forwards", { serverId, forwards });
}

/** Hear every state snapshot of a session's rules; returns the unlisten. */
export function onFwdState(sessionId: string, heard: (states: ForwardState[]) => void): Promise<() => void> {
  return listen<ForwardState[]>(fwdEvent(sessionId), (e) => heard(e.payload));
}
