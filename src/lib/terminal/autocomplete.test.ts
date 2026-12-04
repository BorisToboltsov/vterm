import { describe, expect, it } from "vitest";
import {
  completionEligible,
  completionOutcome,
  completionToastKind,
  adaptiveCompletionDelay,
  reusableAiSuffix,
  historySuggestion,
  isAcceptSuggestionKey,
  isModifierOnlyKey,
  isRequestAiKey,
  normalizeCompletion,
  remainingAiDelay,
  truncateGhost,
} from "./autocomplete";

describe("historySuggestion", () => {
  it("returns the suffix of the most recent command that starts with the typed line", () => {
    const commands = ["git status", "git stash", "git commit"];
    expect(historySuggestion(commands, "git st")).toBe("atus");
    expect(historySuggestion(commands, "git ")).toBe("status");
  });

  it("skips a command equal to the typed line, multi-line entries and non-prefixes", () => {
    expect(historySuggestion(["git status"], "git status")).toBeNull();
    expect(historySuggestion(["git status\n--short"], "git ")).toBeNull();
    expect(historySuggestion(["sudo git status"], "git ")).toBeNull();
  });

  it("keeps a leading space the user typed on purpose", () => {
    expect(historySuggestion([" git status"], " git")).toBe(" status");
  });

  it("returns null for an empty or whitespace-only line", () => {
    expect(historySuggestion(["git status"], "")).toBeNull();
    expect(historySuggestion(["git status"], "   ")).toBeNull();
  });
});

describe("completionEligible", () => {
  it("requires a few typed characters and a single line", () => {
    expect(completionEligible("g")).toBe(false);
    expect(completionEligible("gi")).toBe(true);
    expect(completionEligible("git\nstatus")).toBe(false);
    expect(completionEligible("x".repeat(501))).toBe(false);
  });
});

describe("remainingAiDelay", () => {
  it("waits for the last keystroke, not the first one", () => {
    expect(remainingAiDelay(1000, 1030, 350)).toBe(320);
    expect(remainingAiDelay(1120, 1150, 350)).toBe(320);
    expect(remainingAiDelay(1120, 1470, 350)).toBe(0);
  });
});

describe("adaptiveCompletionDelay", () => {
  it("waits longer while the user is typing continuously", () => {
    expect(adaptiveCompletionDelay(1)).toBe(350);
    expect(adaptiveCompletionDelay(2)).toBeGreaterThan(350);
    expect(adaptiveCompletionDelay(5)).toBeGreaterThan(adaptiveCompletionDelay(2));
  });
});

describe("reusableAiSuffix", () => {
  it("reuses the remaining suffix only while typing follows the previous answer", () => {
    expect(reusableAiSuffix("git st", "atus --short", "git sta")).toBe("tus --short");
    expect(reusableAiSuffix("git st", "atus --short", "git stop")).toBeNull();
    expect(reusableAiSuffix("git st", "atus", "git status")).toBeNull();
  });
});

describe("normalizeCompletion", () => {
  it("keeps a suffix the model returns as-is", () => {
    expect(normalizeCompletion("atus", "git st")).toBe("atus");
  });

  it("strips the typed prefix when the model returns the whole command", () => {
    expect(normalizeCompletion("git status", "git st")).toBe("atus");
  });

  it("preserves the separator before a new argument", () => {
    expect(normalizeCompletion(" status", "git")).toBe(" status");
    expect(normalizeCompletion("git status", "git")).toBe(" status");
  });

  it("unwraps a fenced block", () => {
    expect(normalizeCompletion("```bash\natus\n```", "git st")).toBe("atus");
  });

  it("refuses multi-line, empty, control-character and oversized replies", () => {
    expect(normalizeCompletion("atus\n--short", "git st")).toBeNull();
    expect(normalizeCompletion("   ", "git st")).toBeNull();
    expect(normalizeCompletion("at\tus", "git st")).toBeNull();
    expect(normalizeCompletion("x".repeat(201), "git st")).toBeNull();
  });

  it("refuses a reply that is only the typed line", () => {
    expect(normalizeCompletion("git st", "git st")).toBeNull();
  });
});

describe("completionOutcome", () => {
  it("distinguishes request failure, an empty reply and an invalid reply", () => {
    expect(completionOutcome(null, "git st")).toEqual({ kind: "failed" });
    expect(completionOutcome("", "git st")).toEqual({ kind: "noSuggestion" });
    expect(completionOutcome("git st", "git st")).toEqual({ kind: "noSuggestion" });
    expect(completionOutcome("status\n--short", "git st")).toEqual({ kind: "invalid" });
  });

  it("returns a usable suffix", () => {
    expect(completionOutcome("git status", "git st")).toEqual({ kind: "suggestion", suffix: "atus" });
  });
});

describe("completionToastKind", () => {
  it("reports every explicit outcome, including no suggestion", () => {
    expect(completionToastKind("noSuggestion", true)).toBe("info");
    expect(completionToastKind("lineChanged", true)).toBe("info");
    expect(completionToastKind("failed", true)).toBe("error");
    expect(completionToastKind("invalid", true)).toBe("error");
    expect(completionToastKind("cannotDisplay", true)).toBe("error");
  });

  it("keeps routine automatic misses quiet and reports failures", () => {
    expect(completionToastKind("noSuggestion", false)).toBeNull();
    expect(completionToastKind("lineChanged", false)).toBeNull();
    expect(completionToastKind("failed", false)).toBe("error");
    expect(completionToastKind("invalid", false)).toBe("error");
    expect(completionToastKind("cannotDisplay", false)).toBe("error");
  });
});

describe("truncateGhost", () => {
  it("leaves a suggestion that fits", () => {
    expect(truncateGhost("atus", 80, 20)).toBe("atus");
  });

  it("cuts with an ellipsis at the row's end", () => {
    expect(truncateGhost("abcdefgh", 26, 20)).toBe("abcd…");
    expect(truncateGhost("abc", 22, 20)).toBe("");
  });
});

describe("isAcceptSuggestionKey", () => {
  const key = (key: string, extra: Partial<{ ctrlKey: boolean; metaKey: boolean; altKey: boolean; shiftKey: boolean }> = {}) => ({
    key,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    shiftKey: false,
    ...extra,
  });

  it("accepts →, End and plain Ctrl+F", () => {
    expect(isAcceptSuggestionKey(key("ArrowRight"))).toBe(true);
    expect(isAcceptSuggestionKey(key("End"))).toBe(true);
    expect(isAcceptSuggestionKey(key("f", { ctrlKey: true }))).toBe(true);
  });

  it("does not accept Enter, Tab or a modified Ctrl+F", () => {
    expect(isAcceptSuggestionKey(key("Enter"))).toBe(false);
    expect(isAcceptSuggestionKey(key("Tab"))).toBe(false);
    expect(isAcceptSuggestionKey(key("f", { ctrlKey: true, shiftKey: true }))).toBe(false);
  });

  it("leaves modified navigation keys to the shell", () => {
    for (const name of ["ArrowRight", "End"]) {
      for (const modifier of ["ctrlKey", "metaKey", "altKey", "shiftKey"] as const) {
        expect(isAcceptSuggestionKey(key(name, { [modifier]: true }))).toBe(false);
      }
    }
  });
});

describe("isRequestAiKey", () => {
  const key = (
    code: string,
    extra: Partial<{ ctrlKey: boolean; shiftKey: boolean; metaKey: boolean }> = {},
    keyName = " ",
  ) => ({
    key: keyName,
    code,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    shiftKey: false,
    ...extra,
  });

  it("accepts Ctrl+Shift+Space", () => {
    expect(isRequestAiKey(key("Space", { ctrlKey: true, shiftKey: true }))).toBe(true);
  });

  it("leaves plain Ctrl+Space and the other modifiers to the shell", () => {
    expect(isRequestAiKey(key("Space", { ctrlKey: true }))).toBe(false);
    expect(isRequestAiKey(key("Space", { ctrlKey: true, shiftKey: true, metaKey: true }))).toBe(
      false,
    );
    expect(isRequestAiKey(key("KeyA", { ctrlKey: true, shiftKey: true }, "A"))).toBe(false);
  });
});

describe("AI shortcut key sequence", () => {
  const event = (key: string, extra: Partial<KeyboardEventInit> = {}) =>
    new KeyboardEvent("keydown", { key, bubbles: true, ...extra });

  it("keeps a visible suggestion while Ctrl and Shift are pressed before Space", () => {
    expect(isModifierOnlyKey(event("Control", { ctrlKey: true }))).toBe(true);
    expect(isModifierOnlyKey(event("Shift", { ctrlKey: true, shiftKey: true }))).toBe(true);
    expect(isRequestAiKey(event(" ", { code: "Space", ctrlKey: true, shiftKey: true }))).toBe(true);
  });

  it("still dismisses on an ordinary key", () => {
    expect(isModifierOnlyKey(event("x"))).toBe(false);
  });
});
