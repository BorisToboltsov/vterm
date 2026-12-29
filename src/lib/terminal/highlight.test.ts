import { describe, it, expect, vi, afterEach } from "vitest";
import {
  colorToSgr,
  compileRules,
  applyHighlight,
  createHighlighter,
  HOLD_CHUNK_MIN,
  HOLD_MS,
} from "./highlight";
import type { HighlightRule } from "../settings/settings.svelte";

const ESC = "\u001b";
const ST = `${ESC}\\`;
/** systemd's `80-systemd-osc-context.sh` before every prompt (UAPI OSC 3008). */
const OSC3008 =
  `${ESC}]3008;end=5abf8a5e-40e1-4f3d-9a2c-8f0b7d3e1c22;exit=success${ST}` +
  `${ESC}]3008;start=9f1c2d3e-7a4b-4c5d-8e6f-0a1b2c3d4e5f;type=shell;machineid=9d8f7e6c5b4a3d2e1f0a9b8c7d6e5f4a${ST}`;
const rule = (over: Partial<HighlightRule>): HighlightRule => ({
  id: "x",
  name: "",
  pattern: "",
  color: "red",
  enabled: true,
  caseSensitive: false,
  wholeLine: false,
  bold: false,
  background: false,
  ...over,
});
/** A release path the test ignores; synchronous tests never reach the timer. */
const noop = (): void => {};
/** A chunk of exactly the hold threshold, ending with the cut word `SUCC`. */
const holdChunk = (): { head: string; chunk: string } => {
  const head = "x".repeat(HOLD_CHUNK_MIN - " SUCC".length) + " ";
  return { head, chunk: head + "SUCC" };
};

describe("colorToSgr", () => {
  it("maps named colours to ANSI foreground codes", () => {
    expect(colorToSgr("red")).toBe("31");
    expect(colorToSgr("blue")).toBe("34");
    expect(colorToSgr("white")).toBe("37");
  });
});

describe("compileRules", () => {
  it("skips disabled rules and empty patterns", () => {
    expect(compileRules([rule({ enabled: false, pattern: "x" })])).toHaveLength(0);
    expect(compileRules([rule({ pattern: "" })])).toHaveLength(0);
  });

  it("skips malformed regexes", () => {
    expect(compileRules([rule({ pattern: "(" })])).toHaveLength(0);
  });

  it("compiles case-insensitively by default and respects caseSensitive", () => {
    expect(compileRules([rule({ pattern: "a" })])[0].re.flags).toBe("gi");
    expect(compileRules([rule({ pattern: "a", caseSensitive: true })])[0].re.flags).toBe("g");
  });
});

describe("applyHighlight", () => {
  it("returns text unchanged with no rules", () => {
    expect(applyHighlight("hello", [])).toBe("hello");
  });

  it("wraps a single match in SGR colour + reset", () => {
    const out = applyHighlight("an ERROR here", compileRules([rule({ pattern: "ERROR" })]));
    expect(out).toBe(`an ${ESC}[31mERROR${ESC}[39m here`);
  });

  it("matches case-insensitively by default", () => {
    const out = applyHighlight("oops error", compileRules([rule({ pattern: "ERROR" })]));
    expect(out).toBe(`oops ${ESC}[31merror${ESC}[39m`);
  });

  it("applies multiple rules with their own colours", () => {
    const rules = compileRules([
      rule({ pattern: "ERROR", color: "red" }),
      rule({ pattern: "WARN", color: "yellow" }),
    ]);
    const out = applyHighlight("ERROR and WARN", rules);
    expect(out).toBe(`${ESC}[31mERROR${ESC}[39m and ${ESC}[33mWARN${ESC}[39m`);
  });

  it("does not double-wrap overlapping matches (earliest start wins)", () => {
    const rules = compileRules([
      rule({ pattern: "ab", color: "red" }),
      rule({ pattern: "bc", color: "blue" }),
    ]);
    // "abc": ab matches [0,2], bc matches [1,3] → only ab is emitted.
    expect(applyHighlight("abc", rules)).toBe(`${ESC}[31mab${ESC}[39mc`);
  });

  it("never matches inside an existing escape sequence", () => {
    // Rule matches the letter "m"; the only "m" is inside the colour escape.
    const out = applyHighlight(`${ESC}[31mhi`, compileRules([rule({ pattern: "m" })]));
    expect(out).toBe(`${ESC}[31mhi`);
  });

  it("highlights real text even when escape sequences are present", () => {
    const out = applyHighlight(`${ESC}[1mERROR`, compileRules([rule({ pattern: "ERROR" })]));
    expect(out).toBe(`${ESC}[1m${ESC}[31mERROR${ESC}[39m`);
  });

  it("does not hang or wrap on zero-length matches", () => {
    expect(applyHighlight("abc", compileRules([rule({ pattern: "x*" })]))).toBe("abc");
  });

  it("colours the whole line for a whole-line rule", () => {
    const rules = compileRules([rule({ pattern: "ERROR", color: "red", wholeLine: true })]);
    expect(applyHighlight("an ERROR here", rules)).toBe(`${ESC}[31man ERROR here${ESC}[39m`);
  });

  it("applies whole-line per line, leaving non-matching lines as token-highlighted", () => {
    const rules = compileRules([
      rule({ pattern: "ERROR", color: "red", wholeLine: true }),
      rule({ pattern: "WARN", color: "yellow" }),
    ]);
    const out = applyHighlight("ERROR boom\na WARN b", rules);
    expect(out).toBe(`${ESC}[31mERROR boom${ESC}[39m\na ${ESC}[33mWARN${ESC}[39m b`);
  });

  it("emits bold (1;…) and resets fully with 0", () => {
    const rules = compileRules([rule({ pattern: "ERR", color: "red", bold: true })]);
    expect(applyHighlight("ERR", rules)).toBe(`${ESC}[1;31mERR${ESC}[0m`);
  });

  it("emits a background (black text on the colour) and resets fully", () => {
    const rules = compileRules([rule({ pattern: "ERR", color: "yellow", background: true })]);
    // yellow fg=33 → bg=43, black text=30
    expect(applyHighlight("ERR", rules)).toBe(`${ESC}[30;43mERR${ESC}[0m`);
  });

  it("leaves an OSC ended by ST (ESC \\) alone — systemd's OSC 3008 says `exit=success`", () => {
    const rules = compileRules([rule({ pattern: "SUCCESS|OK" })]);
    const line = `${OSC3008}boris@openhands:~$ ls${ESC}[32mok${ESC}[39m\r\n`;
    const out = applyHighlight(line, rules);
    // The only `ok` outside an escape is the one the shell printed in green.
    expect(out).toBe(`${OSC3008}boris@openhands:~$ ls${ESC}[32m${ESC}[31mok${ESC}[39m${ESC}[39m\r\n`);
    expect(out).not.toContain("exit=" + `${ESC}[`);
  });

  it("leaves an OSC 8 hyperlink's URI alone even when it names a highlight word", () => {
    const rules = compileRules([rule({ pattern: "ok" })]);
    const line = `${ESC}]8;;https://example.com/ok${ST}link${ESC}]8;;${ST}`;
    expect(applyHighlight(line, rules)).toBe(line);
  });

  it("leaves a DCS (tmux passthrough) alone and colours the text after it", () => {
    const rules = compileRules([rule({ pattern: "ok" })]);
    const dcs = `${ESC}Ptmux;${ESC}${ESC}]31mok${ST}`;
    const line = `${dcs}ok`;
    expect(applyHighlight(line, rules)).toBe(`${dcs}${ESC}[31mok${ESC}[39m`);
  });
});

describe("createHighlighter", () => {
  it("keeps the escape state across chunks: an OSC split in two passes through untouched", () => {
    const rules = compileRules([rule({ pattern: "SUCCESS" })]);
    const hl = createHighlighter(rules, noop);
    const at = OSC3008.indexOf("exit=") + 3;
    const out = hl.feed(OSC3008.slice(0, at)) + hl.feed(OSC3008.slice(at) + "SUCCESS\n");
    expect(out).toBe(OSC3008 + `${ESC}[31mSUCCESS${ESC}[39m\n`);
  });

  it("colours a word cut by a chunk boundary as one word", () => {
    const hl = createHighlighter(compileRules([rule({ pattern: "SUCCESS" })]), noop);
    // Only a chunk big enough to be a transport cut holds its tail (ADR 0102),
    // so the cut here is padded up to the threshold.
    const { head, chunk } = holdChunk();
    expect(hl.feed(chunk)).toBe(head);
    expect(hl.feed("ESS done\n")).toBe(`${ESC}[31mSUCCESS${ESC}[39m done\n`);
  });

  // ADR 0102: a chunk under the hold threshold is a producer's whole record —
  // the echo of one keystroke — and goes to the screen in the same `feed()` call,
  // whatever it ends with. Holding it back made typed text invisible until the
  // next byte (the next keypress): `feed("l")` returned "".
  it("a short chunk goes out whole in the same call: one typed Latin letter", () => {
    const hl = createHighlighter(compileRules([rule({ pattern: "SUCCESS" })]), noop);
    expect(hl.feed("l")).toBe("l");
  });

  it("a short chunk goes out whole in the same call: a typed Cyrillic letter", () => {
    const hl = createHighlighter(compileRules([rule({ pattern: "SUCCESS" })]), noop);
    expect(hl.feed("п")).toBe("п");
  });

  it("a command being typed shows every character as it is typed", () => {
    const hl = createHighlighter(compileRules([rule({ pattern: "SUCCESS" })]), noop);
    let out = "";
    const typed: [string, string][] = [
      ["l", "l"],
      ["s", "ls"],
      [" ", "ls "],
      ["-", "ls -"],
      ["l", "ls -l"],
      ["a", "ls -la"],
    ];
    for (const [chunk, acc] of typed) {
      out += hl.feed(chunk);
      expect(out).toBe(acc);
    }
  });

  it("a rule word cut by a short chunk shows at once, uncoloured", () => {
    const hl = createHighlighter(compileRules([rule({ pattern: "SUCCESS" })]), noop);
    expect(hl.feed("SUCC")).toBe("SUCC");
    expect(hl.feed("ESS\n")).toBe("ESS\n");
  });

  it("does not delay a prompt that ends in a non-word byte", () => {
    const hl = createHighlighter(compileRules([rule({ pattern: "SUCCESS" })]), noop);
    expect(hl.feed("boris@openhands:~$ ")).toBe("boris@openhands:~$ ");
  });

  it("keeps whole-line rules working within a chunk", () => {
    const hl = createHighlighter(compileRules([rule({ pattern: "ERROR", wholeLine: true })]), noop);
    const out = hl.feed("before\nan ERROR here\nafter\n");
    expect(out).toBe("before\n" + `${ESC}[31man ERROR here${ESC}[39m` + "\nafter\n");
  });

  it("an escape split at a chunk end is continued, not highlighted, in the next chunk", () => {
    // Rule hits `31` — the parameter bytes of `ESC[31m`; they must never be offered to it.
    const hl = createHighlighter(compileRules([rule({ pattern: "31" })]), noop);
    const out = hl.feed(`${ESC}[3`) + hl.feed(`1mok `);
    expect(out).toBe(`${ESC}[31mok `);
  });

  it("text after a continued escape is highlighted normally", () => {
    const hl = createHighlighter(compileRules([rule({ pattern: "ok" })]), noop);
    expect(hl.feed(`${ESC}[3`) + hl.feed(`1mok `)).toBe(`${ESC}[31m${ESC}[31mok${ESC}[39m `);
  });

  it("passes a two-byte escape (ESC 7, save cursor) through and colours the text after it", () => {
    const hl = createHighlighter(compileRules([rule({ pattern: "ok" })]), noop);
    expect(hl.feed(`${ESC}7ok `)).toBe(`${ESC}7${ESC}[31mok${ESC}[39m `);
  });

  it("an ESC inside a CSI starts a new sequence, as in xterm", () => {
    const hl = createHighlighter(compileRules([rule({ pattern: "31" })]), noop);
    expect(hl.feed(`${ESC}[3${ESC}[0m ok `)).toBe(`${ESC}[3${ESC}[0m ok `);
  });

  it("a CSI or OSC in the middle of text splits the runs so nothing matches across it", () => {
    const hl = createHighlighter(compileRules([rule({ pattern: "ER.R" })]), noop);
    const out = hl.feed(`ER${ESC}[0mOR\n`);
    expect(out).toBe(`ER${ESC}[0mOR\n`);
  });

  it("flush() emits a cut word unhighlighted, once", () => {
    const hl = createHighlighter(compileRules([rule({ pattern: "SUCCESS" })]), noop);
    const { head, chunk } = holdChunk();
    expect(hl.feed(chunk)).toBe(head);
    expect(hl.flush()).toBe("SUCC");
    expect(hl.flush()).toBe("");
  });

  it("a short chunk after a big one releases the held tail at once, with itself", () => {
    const hl = createHighlighter(compileRules([rule({ pattern: "SUCCESS" })]), noop);
    const { head, chunk } = holdChunk();
    expect(hl.feed(chunk)).toBe(head); // `SUCC` held: the chunk could be a cut
    // The continuation is short — the cut is over, whatever it completes is
    // final, so the glued word goes out in this very call, coloured as one.
    expect(hl.feed("ESS\n")).toBe(`${ESC}[31mSUCCESS${ESC}[39m\n`);
  });

  it("reset() forgets the parser state: a stray OSC half does not swallow the next text", () => {
    const hl = createHighlighter(compileRules([rule({ pattern: "ok" })]), noop);
    hl.feed(`${ESC}]3008;start=ok`);
    hl.reset();
    expect(hl.feed("ok\n")).toBe(`${ESC}[31mok${ESC}[39m\n`);
  });

  it("passes everything through unchanged with no rules", () => {
    const hl = createHighlighter([], noop);
    expect(hl.feed(`${OSC3008}text SUCC`) + hl.flush()).toBe(`${OSC3008}text SUCC`);
  });
});

describe("hold bounds (ADR 0102)", () => {
  it("the threshold and the time are deliberate values", () => {
    // 1024 bytes: the smallest block stdio/the tty driver hands out — anything
    // smaller is a producer's whole record (a keystroke's echo is 1–4 bytes).
    // 100 ms: the RTT of one SSH burst.
    expect(HOLD_CHUNK_MIN).toBe(1024);
    expect(HOLD_MS).toBe(100);
  });
});

describe("held tail release (ADR 0102)", () => {
  afterEach(() => vi.useRealTimers());

  it("a held tail is released unhighlighted no later than HOLD_MS", () => {
    vi.useFakeTimers();
    const released: string[] = [];
    const hl = createHighlighter(compileRules([rule({ pattern: "SUCCESS" })]), (t) => released.push(t));
    const { head, chunk } = holdChunk();
    expect(hl.feed(chunk)).toBe(head);
    vi.advanceTimersByTime(HOLD_MS);
    expect(released).toEqual(["SUCC"]); // plain text — never a false colour
  });

  it("a continuation before the release colours the word whole; nothing is released", () => {
    vi.useFakeTimers();
    const released: string[] = [];
    const hl = createHighlighter(compileRules([rule({ pattern: "SUCCESS" })]), (t) => released.push(t));
    hl.feed(holdChunk().chunk);
    vi.advanceTimersByTime(HOLD_MS - 1);
    expect(hl.feed("ESS done\n")).toBe(`${ESC}[31mSUCCESS${ESC}[39m done\n`);
    vi.advanceTimersByTime(5 * HOLD_MS);
    expect(released).toEqual([]);
  });

  it("flush() cancels the release: the tail went out with it, once", () => {
    vi.useFakeTimers();
    const released: string[] = [];
    const hl = createHighlighter(compileRules([rule({ pattern: "SUCCESS" })]), (t) => released.push(t));
    hl.feed(holdChunk().chunk);
    expect(hl.flush()).toBe("SUCC");
    vi.advanceTimersByTime(5 * HOLD_MS);
    expect(released).toEqual([]);
  });

  it("reset() cancels the release: the tail is dropped", () => {
    vi.useFakeTimers();
    const released: string[] = [];
    const hl = createHighlighter(compileRules([rule({ pattern: "SUCCESS" })]), (t) => released.push(t));
    hl.feed(holdChunk().chunk);
    hl.reset();
    vi.advanceTimersByTime(5 * HOLD_MS);
    expect(released).toEqual([]);
  });

  it("a stream of big chunks re-arms the timer: one release, at the end", () => {
    vi.useFakeTimers();
    const released: string[] = [];
    const hl = createHighlighter(compileRules([rule({ pattern: "SUCCESS" })]), (t) => released.push(t));
    hl.feed("x".repeat(HOLD_CHUNK_MIN) + "SUCC");
    vi.advanceTimersByTime(HOLD_MS - 1);
    hl.feed("y".repeat(HOLD_CHUNK_MIN) + "SUCC");
    vi.advanceTimersByTime(HOLD_MS - 1);
    hl.feed("z".repeat(HOLD_CHUNK_MIN) + "SUCC");
    vi.advanceTimersByTime(HOLD_MS - 1);
    expect(released).toEqual([]);
    vi.advanceTimersByTime(HOLD_MS);
    expect(released).toHaveLength(1);
    expect(released[0].endsWith("SUCC")).toBe(true);
  });
});

describe("compileRules styles", () => {
  it("carries wholeLine and builds set/reset params", () => {
    const [c] = compileRules([rule({ pattern: "x", color: "blue", wholeLine: true, bold: true })]);
    expect(c.wholeLine).toBe(true);
    expect(c.sgr).toBe("1;34");
    expect(c.reset).toBe("0");
  });
});
