// Inline command completion in the terminal (v1.37): the pure half.
//
// Two sources feed the same ghost text. The history layer is local and instant —
// the user's own recent commands, matched by prefix. The AI layer is opt-in and
// sends the typed line (and, when allowed, a bounded tail of output) to the
// model, which returns only the suffix to append. Both are text the user reviews:
// accepting writes the suffix into the shell line, never runs it.
//
// DOM-free so it is unit-tested directly. The xterm decoration, the keystroke
// handling and the request plumbing live in Terminal.svelte and ai/aicomplete.ts.

import { chordLetter } from "../app/appshortcuts";

/** Where a ghost suggestion came from — shown as a small badge. */
export type SuggestionSource = "history" | "ai" | "files";

/** A ghost suggestion: only the suffix that goes after the cursor. */
export interface Suggestion {
  text: string;
  source: SuggestionSource;
}

/**
 * The most recent command that starts with `typed` and is longer, as the suffix
 * to append. Multi-line history entries are skipped: a newline written into the
 * line would submit a partial command. Leading spaces in `typed` are preserved —
 * a leading space is a deliberate "keep it out of history" in bash/zsh.
 */
export function historySuggestion(commands: readonly string[], typed: string): string | null {
  if (!typed.trim()) return null;
  for (const cmd of commands) {
    if (cmd.length <= typed.length) continue;
    if (cmd.includes("\n")) continue;
    // A tab or CR in a history entry would act on the shell line, not as text.
    if (/[\x00-\x1f\x7f]/.test(cmd)) continue;
    if (!cmd.startsWith(typed)) continue;
    const suffix = cmd.slice(typed.length);
    if (!suffix.trim()) continue;
    return suffix;
  }
  return null;
}

/** Whether a line is worth completing at all. */
export function completionEligible(line: string, minChars = 2): boolean {
  const typed = line.trim();
  return typed.length >= minChars && !/[\r\n]/.test(line) && line.length <= 500;
}

/** Time left before an automatic AI request after the latest input. */
export function remainingAiDelay(lastInputAt: number, now: number, debounceMs: number): number {
  return Math.max(0, debounceMs - (now - lastInputAt));
}

/** Give a continuous typing burst time to finish before spending a model request. */
export function adaptiveCompletionDelay(streak: number): number {
  return streak >= 3 ? 750 : streak === 2 ? 550 : 350;
}

/** Keep using an answer while the user types along the same completion. */
export function reusableAiSuffix(line: string, suffix: string, nextLine: string): string | null {
  const full = line + suffix;
  if (nextLine.length <= line.length || !full.startsWith(nextLine)) return null;
  return nextLine.length < full.length ? full.slice(nextLine.length) : null;
}

/**
 * Turn a model reply into the suffix to append to `line`, or null when the reply
 * is not a usable completion. The model is told to return only the suffix, but it
 * may return the whole command (strip the typed prefix) or wrap it in a fence
 * (unwrap). Anything multi-line, empty, too long or carrying control characters
 * is refused rather than repaired: a ghost command that splits into two lines or
 * hides a CR is a command the user did not review.
 */
export function normalizeCompletion(raw: string, line: string, maxLen = 200): string | null {
  // Leading whitespace can be the separator before the next shell argument.
  let s = raw.trimEnd();
  if (!s.trim()) return null;

  const fence = /^```[a-zA-Z]*[ \t]*\n?([\s\S]*?)\n?```$/.exec(s.trim());
  if (fence) s = fence[1].trimEnd();
  if (!s || s.includes("\n")) return null;

  // A whole command: keep only what the user has not typed yet.
  if (line && s.startsWith(line)) s = s.slice(line.length);
  if (!s.trim()) return null;
  if (s.length > maxLen) return null;
  // Control characters (Tab included — it would trigger shell completion).
  if (/[\x00-\x1f\x7f]/.test(s)) return null;
  return s;
}

/** Classify a finished request so automatic and explicit requests report the same outcome. */
export function completionOutcome(raw: string | null, line: string):
  | { kind: "suggestion"; suffix: string }
  | { kind: "failed" | "noSuggestion" | "invalid" } {
  if (raw === null) return { kind: "failed" };
  if (!raw.trim() || raw.trim() === line) return { kind: "noSuggestion" };
  const suffix = normalizeCompletion(raw, line);
  return suffix ? { kind: "suggestion", suffix } : { kind: "invalid" };
}

export type CompletionProblem = "failed" | "invalid" | "noSuggestion" | "lineChanged" | "cannotDisplay";

/** Routine automatic misses stay quiet; an explicit request always gets an answer. */
export function completionToastKind(problem: CompletionProblem, explicit: boolean): "info" | "error" | null {
  if (problem === "noSuggestion" || problem === "lineChanged") return explicit ? "info" : null;
  return "error";
}

/**
 * Fit a suggestion into the cells left after the cursor. A terminal cell is one
 * column; wide glyphs (CJK, emoji) occupy two, so this is a character-count
 * approximation — enough to keep the ghost from spilling off the row, with an
 * ellipsis when it does not fit.
 */
export function truncateGhost(text: string, cols: number, cursorX: number): string {
  const room = Math.max(0, cols - cursorX - 1);
  if (text.length <= room) return text;
  return room > 1 ? `${text.slice(0, room - 1)}…` : "";
}

/**
 * The keys that accept a ghost suggestion: → / End, or plain Ctrl+F (forward-char,
 * which does nothing at the end of a line). Enter deliberately does not accept —
 * it runs exactly what the user typed. Tab stays with the shell's own completion.
 */
export function isAcceptSuggestionKey(e: {
  key: string;
  code?: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey?: boolean;
  shiftKey: boolean;
}): boolean {
  if (e.key === "ArrowRight" || e.key === "End") {
    return !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey;
  }
  return (
    e.ctrlKey &&
    !e.metaKey &&
    !e.altKey &&
    !e.shiftKey &&
    chordLetter(e) === "f"
  );
}

/**
 * Ctrl+Shift+Space — ask the AI for a completion even when a history suggestion
 * is on screen. Plain Ctrl+Space belongs to the shell (emacs set-mark); the Shift
 * form is the app's, and it works whether or not a ghost is visible.
 */
export function isRequestAiKey(e: {
  key: string;
  code?: string;
  ctrlKey: boolean;
  shiftKey: boolean;
  metaKey?: boolean;
  altKey?: boolean;
}): boolean {
  return (
    e.ctrlKey &&
    e.shiftKey &&
    !e.metaKey &&
    !e.altKey &&
    (e.code === "Space" || e.key === " " || e.key === "Spacebar")
  );
}

/** Pressing a modifier to build a shortcut must not dismiss a visible ghost. */
export function isModifierOnlyKey(e: { key: string }): boolean {
  return e.key === "Control" || e.key === "Shift" || e.key === "Alt" ||
    e.key === "Meta" || e.key === "AltGraph";
}
