import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// The inline completion is a new AI entry point, so it must carry the same
// promises as the chat: nothing leaves unmasked, `noAi` and prod defaults hold,
// and the quick-ask overlay is still the one chat turn — not a second send path.

const SRC = join(process.cwd(), "src");
const read = (rel: string) => readFileSync(join(SRC, rel), "utf8");

describe("inline AI completion guard", () => {
  it("redacts the tail and refuses a line that itself carries a secret", () => {
    const src = read("lib/ai/aicomplete.ts");
    expect(src).toMatch(/redactSecrets\(i\.tail\)/);
    expect(src).toMatch(/export function lineSafeForCompletion/);
    expect(src).toMatch(/redactSecrets\(line\)\.count === 0/);
  });

  it("is gated by noAi, the prod default and the assistant being ready", () => {
    const src = read("lib/terminal/Terminal.svelte");
    const start = src.indexOf("const aiCompleteAllowed");
    expect(start).toBeGreaterThan(-1);
    const gate = src.slice(start, src.indexOf(";", start));
    expect(gate).toContain("!noAi");
    expect(gate).toContain("prod || settings.ai.inlineCompleteOnProd");
    expect(gate).toContain("completionReady(settings.ai)");
  });

  it("waits for typing to stop and does not retry the same line after a result", () => {
    const src = read("lib/terminal/Terminal.svelte");
    const start = src.indexOf("async function refreshGhost()");
    const end = src.indexOf("function requestAiGhost()", start);
    const refresh = src.slice(start, end);
    expect(refresh.includes("remainingAiDelay(lastInputAt, Date.now(), adaptiveCompletionDelay(typingStreak))")).toBe(true);
    expect(refresh.includes("aiAttemptedLine === now.typed")).toBe(true);
    expect(refresh.indexOf("remainingAiDelay(")).toBeLessThan(refresh.indexOf("startAiCompletion(input)"));
  });

  it("uses toasts and the journal for completion results, with no row over the terminal", () => {
    const src = read("lib/terminal/Terminal.svelte");
    const script = src.slice(0, src.lastIndexOf("</script>"));
    const markup = src.slice(src.lastIndexOf("</script>"));
    expect(script.includes("completionToastKind(problem, explicit)")).toBe(true);
    expect(script.includes("notifyInfo(message, { source: \"ai\", sessionId })")).toBe(true);
    expect(script.includes("notifyError(message, { source: \"ai\", sessionId })")).toBe(true);
    expect(markup.includes('data-testid="ai-inline-hint"')).toBe(false);
    expect(script.includes("inlineConsentExplicit = true")).toBe(true);
    expect(script.includes("const explicit = inlineConsentExplicit")).toBe(true);
    expect(script.includes("startAiCompletion(pending, explicit)")).toBe(true);
  });

  it("does not retry the same line after a quiet automatic miss", () => {
    const src = read("lib/terminal/Terminal.svelte");
    const script = src.slice(0, src.lastIndexOf("</script>"));
    expect(script.includes("reportCompletionProblem(outcome.kind, explicit)")).toBe(true);
    expect(script.includes('reportCompletionProblem("cannotDisplay", explicit)')).toBe(true);
    const refresh = script.slice(script.indexOf("async function refreshGhost()"), script.indexOf("function rejectAiRequest("));
    expect(refresh.includes("if (aiAttemptedLine === now.typed) return;")).toBe(true);
  });

  it("captures the shortcut before xterm and leaves modifier keydowns alone", () => {
    const src = read("lib/terminal/Terminal.svelte");
    const script = src.slice(0, src.lastIndexOf("</script>"));
    const capture = 'container.addEventListener("keydown", onCompletionShortcut, { capture: true })';
    expect(script.includes(capture)).toBe(true);
    expect(script.includes('container?.removeEventListener("keydown", onCompletionShortcut, { capture: true })')).toBe(true);
    expect(script.includes("if (isModifierOnlyKey(e)) return true;")).toBe(true);
    expect(script.replace(capture, "").includes(capture)).toBe(false);
    expect(script.includes("if (isRequestAiKey(e))")).toBe(true);
  });

  it("offers both AI actions through one toolbar button and the compact menu", () => {
    const terminal = read("lib/terminal/Terminal.svelte");
    const page = read("routes/+page.svelte");
    const markup = page.slice(page.lastIndexOf("</script>"));
    expect(terminal.includes("export function requestAiCompletion()")).toBe(true);
    expect(markup.split('data-testid="session-bar-ai"').length - 1).toBe(1);
    expect(markup.includes('data-testid="session-bar-ask-ai"')).toBe(false);
    expect(markup.includes('data-testid="session-bar-complete-ai"')).toBe(false);
    expect(page.includes("function sessionAiActions(")).toBe(true);
    expect(markup.includes("onclick={(e) => openSessionAiMenu(e, tab, bar)}")).toBe(true);
    expect(page.includes("openQuickAsk(sid, selection ? { source: \"selection\", context: selection } : undefined)")).toBe(true);
    expect(page.includes("termRefs[sid]?.requestAiCompletion?.()")).toBe(true);
    expect(page.includes("items.push(...sessionAiActions(tab, bar))")).toBe(true);
  });

  it("keeps project facts behind a separate scope and checks SSH file identity", () => {
    const request = read("lib/ai/aicomplete.ts");
    const terminal = read("lib/terminal/Terminal.svelte");
    const consent = read("lib/ai/AiInlineConsentDialog.svelte");
    const projectGate = 'if (completionHasProject(i.scope) && i.project)';
    expect(request.includes(projectGate)).toBe(true);
    expect(request.replace(projectGate, "").includes(projectGate)).toBe(false);
    expect(terminal.includes("projectFilesMatchShell(report)")).toBe(true);
    expect(terminal.includes("projectFilesMatchShell(after)")).toBe(true);
    expect(consent.includes("{ tail, project }")).toBe(true);
    expect(terminal.includes("completionUserMessage(inlineConsent)")).toBe(true);
  });

  it("delays the explicit thinking toast and reuses a matching answer", () => {
    const src = read("lib/terminal/Terminal.svelte");
    const script = src.slice(0, src.lastIndexOf("</script>"));
    expect(script.includes("thinkingTimer = setTimeout(")).toBe(true);
    expect(script.includes('notifyInfo(t("ai.inline.thinking"), { source: "ai", sessionId, ttl: 0 })')).toBe(true);
    expect(script.includes("dismissToast(thinkingToastId)")).toBe(true);
    expect(script.includes("reusableAiSuffix(candidate.line, candidate.suffix, now.typed)")).toBe(true);
  });

  it("the quick-ask overlay is a view of the same chat, not a second send path", () => {
    const src = read("lib/ai/AiQuickAsk.svelte");
    expect(src).toMatch(/buildContext\(/);
    expect(src).toMatch(/AiConsentDialog/);
    expect(src).toMatch(/startChat\(/);
    const fn = src.slice(src.indexOf("function doSend("), src.indexOf("\n  }", src.indexOf("function doSend(")));
    expect(fn.indexOf("chatBusy(")).toBeGreaterThan(-1);
    expect(fn.indexOf("chatBusy(")).toBeLessThan(fn.indexOf("startChat("));
  });
});
