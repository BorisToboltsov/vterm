import { describe, it, expect } from "vitest";
import { colorToSgr, compileRules, applyHighlight, createHighlighter } from "./highlight";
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
    const hl = createHighlighter(rules);
    const at = OSC3008.indexOf("exit=") + 3;
    const out = hl.feed(OSC3008.slice(0, at)) + hl.feed(OSC3008.slice(at) + "SUCCESS\n");
    expect(out).toBe(OSC3008 + `${ESC}[31mSUCCESS${ESC}[39m\n`);
  });

  it("colours a word cut by a chunk boundary as one word", () => {
    const hl = createHighlighter(compileRules([rule({ pattern: "SUCCESS" })]));
    expect(hl.feed("SUCC")).toBe("");
    expect(hl.feed("ESS done\n")).toBe(`${ESC}[31mSUCCESS${ESC}[39m done\n`);
  });

  it("does not delay a prompt that ends in a non-word byte", () => {
    const hl = createHighlighter(compileRules([rule({ pattern: "SUCCESS" })]));
    expect(hl.feed("boris@openhands:~$ ")).toBe("boris@openhands:~$ ");
  });

  it("keeps whole-line rules working within a chunk", () => {
    const hl = createHighlighter(compileRules([rule({ pattern: "ERROR", wholeLine: true })]));
    const out = hl.feed("before\nan ERROR here\nafter\n");
    expect(out).toBe("before\n" + `${ESC}[31man ERROR here${ESC}[39m` + "\nafter\n");
  });

  it("an escape split at a chunk end is continued, not highlighted, in the next chunk", () => {
    // Rule hits `31` — the parameter bytes of `ESC[31m`; they must never be offered to it.
    const hl = createHighlighter(compileRules([rule({ pattern: "31" })]));
    const out = hl.feed(`${ESC}[3`) + hl.feed(`1mok `);
    expect(out).toBe(`${ESC}[31mok `);
  });

  it("text after a continued escape is highlighted normally", () => {
    const hl = createHighlighter(compileRules([rule({ pattern: "ok" })]));
    expect(hl.feed(`${ESC}[3`) + hl.feed(`1mok `)).toBe(`${ESC}[31m${ESC}[31mok${ESC}[39m `);
  });

  it("passes a two-byte escape (ESC 7, save cursor) through and colours the text after it", () => {
    const hl = createHighlighter(compileRules([rule({ pattern: "ok" })]));
    expect(hl.feed(`${ESC}7ok `)).toBe(`${ESC}7${ESC}[31mok${ESC}[39m `);
  });

  it("an ESC inside a CSI starts a new sequence, as in xterm", () => {
    const hl = createHighlighter(compileRules([rule({ pattern: "31" })]));
    expect(hl.feed(`${ESC}[3${ESC}[0m ok `)).toBe(`${ESC}[3${ESC}[0m ok `);
  });

  it("a CSI or OSC in the middle of text splits the runs so nothing matches across it", () => {
    const hl = createHighlighter(compileRules([rule({ pattern: "ER.R" })]));
    const out = hl.feed(`ER${ESC}[0mOR\n`);
    expect(out).toBe(`ER${ESC}[0mOR\n`);
  });

  it("flush() emits a cut word unhighlighted, once", () => {
    const hl = createHighlighter(compileRules([rule({ pattern: "SUCCESS" })]));
    expect(hl.feed("SUCC")).toBe("");
    expect(hl.flush()).toBe("SUCC");
    expect(hl.flush()).toBe("");
  });

  it("reset() forgets the parser state: a stray OSC half does not swallow the next text", () => {
    const hl = createHighlighter(compileRules([rule({ pattern: "ok" })]));
    hl.feed(`${ESC}]3008;start=ok`);
    hl.reset();
    expect(hl.feed("ok\n")).toBe(`${ESC}[31mok${ESC}[39m\n`);
  });

  it("passes everything through unchanged with no rules", () => {
    const hl = createHighlighter([]);
    expect(hl.feed(`${OSC3008}text SUCC`) + hl.flush()).toBe(`${OSC3008}text SUCC`);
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
