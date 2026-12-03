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
