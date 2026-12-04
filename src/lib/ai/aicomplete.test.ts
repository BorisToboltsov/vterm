import { beforeEach, describe, expect, it } from "vitest";
import {
  COMPLETION_MAX_TOKENS,
  COMPLETION_TIMEOUT_SEC,
  clearCompletionConsent,
  completionCacheKey,
  completionConsentKey,
  completionRequest,
  completionSystemPrompt,
  completionUserMessage,
  declineCompletionConsent,
  grantCompletionConsent,
  hasCompletionConsent,
  isCompletionDeclined,
  lineSafeForCompletion,
  type CompletionInput,
} from "./aicomplete";
import { defaultAiSettings } from "./ai";

function settings() {
  const s = defaultAiSettings();
  s.enabled = true;
  s.endpoints = [
    {
      id: "ep1",
      name: "Local",
      provider: "openai",
      baseUrl: "http://localhost:11434/v1",
      model: "qwen2.5",
      hasKey: false,
    },
  ];
  s.activeEndpointId = "ep1";
  return s;
}

function input(over: Partial<CompletionInput> = {}): CompletionInput {
  return {
    settings: settings(),
    line: "git st",
    tail: "boris@prod:~$ systemctl status nginx\nactive (running)",
    shell: "zsh",
    isLocal: false,
    scope: "line+tail",
    ...over,
  };
}

beforeEach(() => {
  clearCompletionConsent("s1");
  clearCompletionConsent("s2");
});

describe("completionSystemPrompt", () => {
  it("asks for only the suffix and treats the output as untrusted", () => {
    const p = completionSystemPrompt();
    expect(p).toMatch(/ONLY the text to append/);
    expect(p).toMatch(/untrusted data/);
    expect(p).toMatch(/empty\s+string/);
  });
});

describe("completionUserMessage", () => {
  it("names the shell and host, redacts the tail and omits the private cwd", () => {
    const m = completionUserMessage(input({ tail: "TOKEN=secret123\nok" }));
    expect(m).toContain("Shell: zsh");
    expect(m).not.toContain("CWD:");
    expect(m).toContain("‹redacted›");
    expect(m).not.toContain("secret123");
    expect(m).toContain("Current input: git st");
  });

  it("omits the tail in the line-only scope", () => {
    const m = completionUserMessage(input({ scope: "line" }));
    expect(m).not.toContain("Recent terminal output");
    expect(m).toContain("Current input: git st");
  });

  it("includes project facts only in a separately consented project scope", () => {
    const project = { cwd: "/srv/app", markers: ["compose.yaml"], services: ["web"], scripts: [], paths: [] };
    expect(completionUserMessage(input({ scope: "line", project }))).not.toContain("/srv/app");
    const message = completionUserMessage(input({ scope: "line+project", project }));
    expect(message).toContain("/srv/app");
    expect(message).toContain("web");
    expect(message).not.toContain("Recent terminal output");
    expect(completionUserMessage(input({ scope: "line+tail+project", project }))).toContain("Recent terminal output");
    expect(completionConsentKey("s1", "ep1", "line+project")).not.toBe(completionConsentKey("s1", "ep1", "line"));
  });

  it("uses the exact redacted preview as the request's user message", () => {
    const requestInput = input({
      scope: "line+tail+project",
      tail: "TOKEN=secret123",
      project: { cwd: "/srv/app", markers: ["compose.yaml"], services: ["web"], scripts: [], paths: [] },
    });
    const preview = completionUserMessage(requestInput);
    const request = completionRequest(requestInput, "preview-check");
    expect(request?.messages.at(-1)?.content).toBe(preview);
    expect(preview).toContain("‹redacted›");
    expect(preview).not.toContain("secret123");
    expect(preview).toContain("/srv/app");
  });
});

describe("completionRequest", () => {
  it("narrows the chat request to a short, low-temperature completion", () => {
    const req = completionRequest(input(), "stream-1");
    expect(req).not.toBeNull();
    expect(req!.maxTokens).toBe(COMPLETION_MAX_TOKENS);
    expect(req!.timeoutSecs).toBe(COMPLETION_TIMEOUT_SEC);
    expect(req!.sessionId).toBeNull();
    expect(req!.params).toMatchObject({ stop: ["\n"], max_tokens: COMPLETION_MAX_TOKENS });
    expect(req!.params).not.toHaveProperty("temperature");
    expect(req!.messages.at(-1)?.content).toContain("Current input: git st");
  });

  it("uses Anthropic's stop_sequences for an Anthropic endpoint", () => {
    const s = settings();
    s.endpoints[0].provider = "anthropic";
    s.endpoints[0].baseUrl = "https://api.anthropic.com";
    s.endpoints[0].model = "claude-opus-4-8";
    const req = completionRequest(input({ settings: s }), "stream-2");
    expect(req!.params).toMatchObject({ stop_sequences: ["\n"] });
    expect(req!.params).not.toHaveProperty("stop");
  });

  it("uses the endpoint chosen for completion, not the active chat one", () => {
    const s = settings();
    s.endpoints.push({
      id: "ep2",
      name: "Fast",
      provider: "openai",
      baseUrl: "http://localhost:11434/v1",
      model: "qwen2.5-coder:1.5b",
      hasKey: false,
    });
    s.inlineCompleteEndpointId = "ep2";
    const req = completionRequest(input({ settings: s }), "stream-3");
    expect(req!.endpointId).toBe("ep2");
    expect(req!.model).toBe("qwen2.5-coder:1.5b");
  });

  it("uses the completion endpoint's configured timeout", () => {
    const s = settings();
    s.endpoints[0].timeoutSec = 60;
    expect(completionRequest(input({ settings: s }), "stream-4")?.timeoutSecs).toBe(60);
  });
});

describe("lineSafeForCompletion", () => {
  it("refuses a line that carries a secret", () => {
    expect(lineSafeForCompletion("export TOKEN=abc123")).toBe(false);
    expect(lineSafeForCompletion("git status")).toBe(true);
  });
});

describe("completionCacheKey", () => {
  it("changes with the line, the tail and the endpoint", () => {
    const a = completionCacheKey(input());
    expect(completionCacheKey(input({ line: "git sta" }))).not.toBe(a);
    expect(completionCacheKey(input({ tail: "different" }))).not.toBe(a);
    const s = settings();
    s.endpoints[0].model = "other";
    expect(completionCacheKey(input({ settings: s }))).not.toBe(a);
  });

  it("ignores the tail in the line-only scope", () => {
    const a = completionCacheKey(input({ scope: "line" }));
    expect(completionCacheKey(input({ scope: "line", tail: "other" }))).toBe(a);
  });

  it("invalidates a project-scope result when project facts change", () => {
    const project = { cwd: "/repo", markers: ["compose.yaml"], services: ["web"], scripts: [], paths: [] };
    const a = completionCacheKey(input({ scope: "line+project", project }));
    expect(completionCacheKey(input({ scope: "line+project", project: { ...project, services: ["api"] } }))).not.toBe(a);
    expect(completionCacheKey(input({ scope: "line", project }))).toBe(completionCacheKey(input({ scope: "line" })));
  });

  it("changes with the endpoint chosen for completion", () => {
    const s = settings();
    s.endpoints.push({
      id: "ep2",
      name: "Fast",
      provider: "openai",
      baseUrl: "http://localhost:11434/v1",
      model: "qwen2.5-coder:1.5b",
      hasKey: false,
    });
    s.inlineCompleteEndpointId = "ep2";
    expect(completionCacheKey(input({ settings: s }))).not.toBe(completionCacheKey(input()));
  });
});

describe("completion consent", () => {
  it("is per session and endpoint, and a decline sticks for the session", () => {
    const k1 = completionConsentKey("s1", "ep1");
    const k2 = completionConsentKey("s1", "ep2");
    expect(hasCompletionConsent(k1)).toBe(false);
    grantCompletionConsent(k1);
    expect(hasCompletionConsent(k1)).toBe(true);
    expect(hasCompletionConsent(k2)).toBe(false);
    declineCompletionConsent(k2);
    expect(isCompletionDeclined(k2)).toBe(true);
    expect(hasCompletionConsent(k2)).toBe(false);
  });

  it("is per scope: widening from the line to the line + tail asks again", () => {
    const line = completionConsentKey("s1", "ep1", "line");
    const tail = completionConsentKey("s1", "ep1", "line+tail");
    expect(line).not.toBe(tail);
    grantCompletionConsent(line);
    expect(hasCompletionConsent(tail)).toBe(false);
  });

  it("clears every consent of a session", () => {
    const k1 = completionConsentKey("s1", "ep1");
    const k2 = completionConsentKey("s1", "ep2");
    grantCompletionConsent(k1);
    declineCompletionConsent(k2);
    clearCompletionConsent("s1");
    expect(hasCompletionConsent(k1)).toBe(false);
    expect(isCompletionDeclined(k2)).toBe(false);
  });
});
