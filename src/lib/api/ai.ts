// AI assistant (Phase 17, opt-in): chat/models/exec + keychain key ops. All LLM
// HTTP happens in the Rust broker; the frontend only invokes + listens on events.
import { call } from "./call";
import type { AiChatRequest, AiProvider } from "../ai/ai";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import {
  completionRequest,
  type CompletionHandle,
  type CompletionInput,
} from "../ai/aicomplete";

// ── AI assistant (Phase 17, opt-in) ─────────────────────────────────────────────
// All LLM HTTP happens in the Rust broker; the frontend only invokes a command and
// listens on `ai://out|done|error/{streamId}` events. Keys live in the keychain.

/** Start a streaming chat; tokens arrive on `ai://out/{streamId}` events. */
export function aiChat(req: AiChatRequest): Promise<void> {
  return call<void>("ai_chat", { req });
}

/** Stop an in-flight chat stream (the chat's Stop button). No-op if already done. */
export function cancelAiChat(streamId: string): Promise<void> {
  return call<void>("cancel_ai_chat", { streamId });
}

/**
 * Start one inline completion request (v1.37). The promise resolves with the
 * model's raw text — the caller validates it — or null when it was cancelled,
 * failed or produced nothing. Listeners are registered before the request so no
 * token is missed; cancelling aborts the broker request and removes them.
 */
export function startCompletion(
  i: CompletionInput,
  onError?: (message: string) => void,
): CompletionHandle {
  const streamId = crypto.randomUUID();
  const req = completionRequest(i, streamId);
  if (!req) return { promise: Promise.resolve(null), cancel: () => {} };

  let cancelled = false;
  let finished = false;
  let text = "";
  let resolveDone: (value: string | null) => void = () => {};
  const promise = new Promise<string | null>((resolve) => {
    resolveDone = resolve;
  });
  const un: UnlistenFn[] = [];

  const finish = (value: string | null) => {
    if (finished) return;
    finished = true;
    for (const dispose of un) dispose();
    un.length = 0;
    resolveDone(value);
  };

  void (async () => {
    try {
      un.push(
        await listen<string>(`ai://out/${streamId}`, (e) => {
          if (!cancelled) text += e.payload;
        }),
      );
      un.push(
        await listen<unknown>(`ai://done/${streamId}`, () => {
          finish(cancelled ? null : text);
        }),
      );
      un.push(
        await listen<string>(`ai://error/${streamId}`, (e) => {
          onError?.(e.payload);
          finish(null);
        }),
      );
      if (!cancelled) await aiChat(req);
      else finish(null);
    } catch (err) {
      onError?.(String(err));
      finish(null);
    }
  })();

  return {
    promise,
    cancel: () => {
      if (finished) return;
      cancelled = true;
      void cancelAiChat(streamId);
      finish(null);
    },
  };
}

/** Request to list an endpoint's available models (also a reachability check). */
export interface AiModelsRequest {
  endpointId: string;
  provider: AiProvider;
  baseUrl: string;
}

/** List an endpoint's installed models (throws if unreachable). */
export function aiModels(req: AiModelsRequest): Promise<string[]> {
  return call<string[]>("ai_models", { req });
}

/** Result of an AI agent command execution (17.8, mirror of lib.rs AiExecResult). */
export interface AiExecResult {
  stdout: string;
  stderr: string;
  exitCode: number;
  timedOut: boolean;
}

/** Run one command for the AI dialog/agent loop, capturing stdout/stderr/exit code.
 *  Mirrored into the live terminal + recording by the backend. SSH sessions only. */
export function aiExec(
  sessionId: string,
  command: string,
  timeoutSecs: number,
): Promise<AiExecResult> {
  return call<AiExecResult>("ai_exec", { sessionId, command, timeoutSecs });
}

/** Store an AI endpoint's API key in the OS keychain. */
export function setAiKey(endpointId: string, key: string): Promise<void> {
  return call<void>("set_ai_key", { endpointId, key });
}

/** Forget an AI endpoint's API key (on clear or endpoint removal). */
export function forgetAiKey(endpointId: string): Promise<void> {
  return call<void>("forget_ai_key", { endpointId });
}
