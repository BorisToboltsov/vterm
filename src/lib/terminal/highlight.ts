// Pure helpers for regex log highlighting (ADR 0003 — testable without DOM).
//
// Approach: the terminal output stream is intercepted before `term.write` and
// matched tokens are wrapped in ANSI SGR colour codes (the grc/ccze trick). The
// colour is a basic ANSI foreground, so xterm renders it in the *active theme's*
// palette — a "red" rule shows the theme's red, staying in-theme automatically.
//
// Matches inside existing escape sequences are skipped so we never corrupt the
// stream, and rules are applied only to the normal screen buffer (the caller
// checks that) so full-screen TUIs (vim/htop) are left untouched.
//
// The stream arrives in chunks whose boundaries fall anywhere — including inside
// an escape sequence — so the skip is done by a streaming scanner
// (`createHighlighter`) that keeps the parser state across chunks. systemd's
// shell integration (OSC 3008, ended by `ESC \`) used to be cut by a highlight
// inside it: xterm then closed the OSC early and printed the rest of the payload
// as text — `exit=success` showed a green `success` before every prompt, and the
// prompt's cursor arithmetic went off from the stray cells (ADR 0101).
//
// The word hold at a chunk's end is bounded (ADR 0102): only a chunk that could
// have been cut by the transport (≥ HOLD_CHUNK_MIN bytes) has its tail held, and
// never for longer than HOLD_MS — a keystroke's echo is a short chunk and is
// never delayed, and a held tail goes out by itself even if the user goes idle.

import type { HighlightRule, HighlightColor } from "../settings/settings.svelte";

/** A rule compiled to a ready-to-use RegExp + SGR set/reset sequences. */
export interface CompiledRule {
  re: RegExp;
  sgr: string; // SGR params to set, e.g. "31" or "1;30;43"
  reset: string; // SGR params to reset with: "39" (fg only) or "0" (all)
  wholeLine: boolean;
}

const COLOR_SGR: Record<HighlightColor, string> = {
  red: "31",
  green: "32",
  yellow: "33",
  blue: "34",
  magenta: "35",
  cyan: "36",
  white: "37",
};

/** Map a named highlight colour to its ANSI SGR foreground code. */
export function colorToSgr(color: HighlightColor): string {
  return COLOR_SGR[color] ?? "39";
}

/**
 * Build the SGR set/reset params for a rule's colour + style options. Plain
 * foreground resets with `39` (preserving any other attributes the program set);
 * bold/background reset with `0` since they need a full clear. A background uses
 * black text (`30`) on the colour for legibility across themes.
 */
export function ruleSgr(rule: Pick<HighlightRule, "color" | "bold" | "background">): {
  sgr: string;
  reset: string;
} {
  const fg = colorToSgr(rule.color);
  const parts: string[] = [];
  if (rule.bold) parts.push("1");
  if (rule.background) parts.push("30", String(Number(fg) + 10));
  else parts.push(fg);
  return { sgr: parts.join(";"), reset: rule.bold || rule.background ? "0" : "39" };
}

/**
 * Compile enabled rules with valid regexes into matchers. Invalid regexes and
 * disabled rules are dropped. The global flag is always added (we scan the whole
 * line); the ignore-case flag is added unless the rule is case-sensitive.
 */
export function compileRules(rules: HighlightRule[]): CompiledRule[] {
  const out: CompiledRule[] = [];
  for (const r of rules) {
    if (!r.enabled || !r.pattern) continue;
    try {
      out.push({
        re: new RegExp(r.pattern, r.caseSensitive ? "g" : "gi"),
        ...ruleSgr(r),
        wholeLine: r.wholeLine,
      });
    } catch {
      // A malformed pattern of the user's: the rule is left out, the others stand.
      continue;
    }
  }
  return out;
}

// CSI (e.g. "\x1b[31m") and OSC (e.g. "\x1b]0;title\x07") escape sequences.
const ESC_SEQ = /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b\[[0-9;?]*[ -/]*[@-~]/g;

interface Span {
  start: number;
  end: number;
  sgr: string;
  reset: string;
}

/** Ranges occupied by escape sequences, so matches never land inside them. */
function escapeRanges(text: string): [number, number][] {
  const ranges: [number, number][] = [];
  ESC_SEQ.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = ESC_SEQ.exec(text))) ranges.push([m.index, m.index + m[0].length]);
  return ranges;
}

function inEscape(start: number, end: number, ranges: [number, number][]): boolean {
  return ranges.some(([s, e]) => start < e && end > s);
}

/** Token-level highlighting within a single line (no whole-line rules). */
function highlightTokens(line: string, rules: CompiledRule[]): string {
  const ranges = escapeRanges(line);
  const spans: Span[] = [];
  for (const { re, sgr, reset, wholeLine } of rules) {
    if (wholeLine) continue;
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(line))) {
      const start = m.index;
      const end = start + m[0].length;
      if (end === start) {
        re.lastIndex++; // avoid an infinite loop on zero-length matches
        continue;
      }
      if (!inEscape(start, end, ranges)) spans.push({ start, end, sgr, reset });
    }
  }
  if (spans.length === 0) return line;
  // Earliest start wins; ties keep earlier-listed rules (stable by push order).
  spans.sort((a, b) => a.start - b.start);
  let out = "";
  let cursor = 0;
  for (const sp of spans) {
    if (sp.start < cursor) continue; // overlaps an already-emitted span — skip
    out += line.slice(cursor, sp.start);
    out += `\x1b[${sp.sgr}m${line.slice(sp.start, sp.end)}\x1b[${sp.reset}m`;
    cursor = sp.end;
  }
  return out + line.slice(cursor);
}

/** Colour one finished line: the first whole-line rule that matches wins, else its tokens. */
function highlightLine(line: string, rules: CompiledRule[]): string {
  for (const r of rules) {
    if (!r.wholeLine) continue;
    r.re.lastIndex = 0;
    if (r.re.test(line)) return `\x1b[${r.sgr}m${line}\x1b[${r.reset}m`;
  }
  return highlightTokens(line, rules);
}

/**
 * Apply highlight rules to `text`, line by line (so whole-line rules can colour
 * an entire line). For each line: the first matching whole-line rule colours the
 * whole line; otherwise matched tokens are wrapped in their rule's SGR. Matches
 * inside existing escape sequences are skipped. Returns `text` unchanged when
 * there are no rules. The text is taken as complete lines — a stream that comes
 * in chunks goes through {@link createHighlighter}, which keeps the escape state
 * across chunk boundaries.
 */
export function applyHighlight(text: string, rules: CompiledRule[]): string {
  if (rules.length === 0 || !text) return text;
  const lines = text.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line) continue;
    lines[i] = highlightLine(line, rules);
  }
  return lines.join("\n");
}

/** Where the scanner stands in the stream — mirrors xterm's parser states closely enough. */
type Scan = "ground" | "esc" | "csi" | "str";

/**
 * A chunk at least this big may have been cut short by the transport — the PTY
 * reader's buffer is 8192 bytes, and stdio/the tty driver hand out blocks from
 * 1024 bytes — so only such a chunk can be hiding the continuation of its last
 * word. Anything smaller is a producer's whole record (a keystroke's echo is
 * 1–4 bytes, a prompt, `echo -n`) and goes out as is; holding it back made
 * typed text invisible until the next keypress (ADR 0102).
 */
export const HOLD_CHUNK_MIN = 1024;

/**
 * How long a held word tail waits for its continuation before `onRelease` gets
 * it unhighlighted. The packets of one burst arrive within an RTT — 100 ms
 * covers the usual SSH hop — so a word cut by the transport still colours as
 * one, while a tail that was in fact the end of the output (a ≥1 KB paste
 * without a newline) never waits on the user.
 */
export const HOLD_MS = 100;

/** A per-terminal highlighter over a chunked output stream. */
export interface Highlighter {
  /**
   * Highlight one chunk; returns what may go to `term.write` now. A word tail
   * is held back only when the chunk (with the previously held bytes glued on)
   * is at least {@link HOLD_CHUNK_MIN} bytes — a size a transport cut could
   * produce — and never for longer than {@link HOLD_MS}: the timer then hands
   * the tail to `onRelease`, unhighlighted. A short chunk is a whole record of
   * the producer, so the echo of a keystroke is on screen in this very call.
   * An escape sequence split by a packet is passed on as it comes (xterm keeps
   * its own parser state across writes).
   */
  feed(text: string): string;
  /** The stream ended (or highlighting was turned off): emit what was held back, unhighlighted. */
  flush(): string;
  /** The terminal was reset (reconnect, clear): drop what was held back and cancel its release. */
  reset(): void;
}

/** How much of a cut word's tail may be held back; a longer run is plain text. */
const WORD_TAIL_MAX = 64;

const ESC = 0x1b;
const BEL = 0x07;
const ST = 0x9c;

/**
 * Highlight an output stream chunk by chunk, never touching an escape sequence.
 * The parser state is kept across chunks, so an OSC split by a network packet is
 * still one sequence to the rules, and a highlight never lands inside it: text
 * inside a sequence goes to the output verbatim, rules see only the runs between
 * sequences.
 *
 * Text is passed on at once — a terminal cannot wait for a line to finish — so
 * a token rule may match only what is whole within one chunk, except that a
 * word cut at the end of a chunk big enough to be a transport cut
 * ({@link HOLD_CHUNK_MIN}) is held back until its next byte arrives, so
 * `SUCC|ESS` colours as one `SUCCESS`. The hold is bounded: `onRelease` receives
 * the tail unhighlighted after {@link HOLD_MS} if no continuation came — no
 * byte ever waits on the user. Whole-line rules are applied by `applyHighlight`
 * to a line that arrives whole within a chunk, as before.
 */
export function createHighlighter(rules: CompiledRule[], onRelease: (text: string) => void): Highlighter {
  let state: Scan = "ground";
  /** In `str`: the last byte was ESC — a `\` or `0x9c` next ends the string. */
  let strEsc = false;
  /** A word cut at the end of the last big chunk, waiting for its next byte. */
  let held = "";
  /** The release timer of `held`, armed only while something is held. */
  let timer: ReturnType<typeof setTimeout> | undefined;

  const clearTimer = (): void => {
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
  };

  /** The start of the longest suffix of `text` that may still grow into a match. */
  const wordTail = (text: string): number => {
    const cut = Math.max(0, text.length - WORD_TAIL_MAX);
    for (let i = text.length - 1; i >= cut; i--) {
      if (!isWordByte(text.charCodeAt(i))) return i + 1;
    }
    return cut;
  };

  function feed(text: string): string {
    clearTimer(); // the continuation has arrived — the release is off
    text = held + text;
    held = "";
    let out = "";
    let run = ""; // text since the last escape sequence — the only thing rules see
    const emitRun = (final: boolean): void => {
      if (!run) return;
      // The tail is everything from the last non-word byte: `keep` is its start, 0 = the whole run.
      const keep = final ? run.length : wordTail(run);
      out += rules.length ? applyHighlight(run.slice(0, keep), rules) : run.slice(0, keep);
      held = run.slice(keep);
      run = "";
    };

    for (let i = 0; i < text.length; i++) {
      const code = text.charCodeAt(i);
      if (state === "ground") {
        if (code === ESC) {
          emitRun(true);
          state = "esc";
        } else {
          run += text[i];
          if (code === 0x0a) emitRun(true);
          continue;
        }
      } else if (state === "esc") {
        if (code === 0x5b) state = "csi";
        else if (code === 0x5d || code === 0x50 || code === 0x58 || code === 0x5e || code === 0x5f) {
          state = "str";
          strEsc = false;
        } else state = "ground"; // two-byte escape (ESC c, ESC ( B …)
      } else if (state === "csi") {
        if (code >= 0x40 && code <= 0x7e) state = "ground"; // final byte
        else if (code === ESC) state = "esc"; // a new escape aborts the CSI, as in xterm
      } else {
        if (code === BEL || code === ST || (strEsc && code === 0x5c)) state = "ground";
        strEsc = code === ESC;
      }
      // Everything inside a sequence goes to the output verbatim.
      out += text[i];
    }
    // A chunk this big could be a transport cut, so its last word may continue
    // in the next packet (with `held` glued on — D3) — its tail is held. A
    // smaller one is a whole record: its last word is finished as far as the
    // viewer can tell, and goes out now.
    if (state === "ground") emitRun(text.length < HOLD_CHUNK_MIN);
    if (held) {
      // The safety valve: if no continuation comes, the tail must not wait on
      // the user. Re-armed by every chunk that still ends in a held word.
      timer = setTimeout(() => {
        timer = undefined;
        const rest = held;
        held = "";
        if (rest) onRelease(rest);
      }, HOLD_MS);
    }
    return out;
  }

  return {
    feed,
    flush(): string {
      clearTimer();
      const rest = held;
      held = "";
      state = "ground";
      strEsc = false;
      return rest;
    },
    reset(): void {
      clearTimer();
      held = "";
      state = "ground";
      strEsc = false;
    },
  };
}

function isWordByte(code: number): boolean {
  return (
    (code >= 0x30 && code <= 0x39) ||
    (code >= 0x41 && code <= 0x5a) ||
    (code >= 0x61 && code <= 0x7a) ||
    code === 0x5f ||
    code > 0x7f
  );
}
