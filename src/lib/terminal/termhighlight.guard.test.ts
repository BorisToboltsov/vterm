import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// Terminal-highlight wiring guard (ADR 0102): the highlighter holds a cut
// word's tail and releases it by timer when no continuation comes — a release
// path the *caller* must own. The bug this guard exists for is the caller
// forgetting it: `createHighlighter(rules)` compiles only while nothing is
// held, and then a held tail waits on the next `feed()` — the next keypress —
// exactly the defect of ADR 0102, back through the component. So the component
// must hand over a release callback that writes to the same `term.write` the
// highlighted output goes to, and stop the highlighter when the terminal is
// destroyed (its callback would write into a disposed terminal).
//
// Checked on the source with comments stripped (a comment naming the call
// satisfies nothing), the script only — both calls live before
// `lastIndexOf("</script>")`.

const SRC = join(process.cwd(), "src", "lib", "terminal", "Terminal.svelte");

/**
 * Drop every `open … close` block by scanning. One regex pass is not enough:
 * it leaves a nested opener behind (`<!--<!-- -->` → `<!--`), and what is left
 * would be read as markup (panelcontainer.guard).
 */
function stripBlocks(src: string, open: string, close: string): string {
  let out = "";
  let i = 0;
  while (i < src.length) {
    if (src.startsWith(open, i)) {
      const end = src.indexOf(close, i + open.length);
      i = end < 0 ? src.length : end + close.length;
      continue;
    }
    out += src[i++];
  }
  return out;
}

/** Source with comments removed — HTML, block and line (`://` is not a comment). */
function code(src: string): string {
  return stripBlocks(stripBlocks(src, "<!--", "-->"), "/*", "*/")
    .replace(/(^|[^:])\/\/.*$/gm, "$1");
}

/** The argument list of `name(…)` at its first call site, or null if absent. */
function callArgs(src: string, name: string): string | null {
  const at = src.indexOf(`${name}(`);
  if (at < 0) return null;
  let depth = 1;
  for (let i = at + name.length + 1; i < src.length; i++) {
    if (src[i] === "(") depth++;
    else if (src[i] === ")") {
      depth--;
      if (depth === 0) return src.slice(at + name.length + 1, i);
    }
  }
  return null;
}

/** An argument list split on its top-level commas. */
function splitArgs(args: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < args.length; i++) {
    const ch = args[i];
    if (ch === "(" || ch === "{" || ch === "[") depth++;
    else if (ch === ")" || ch === "}" || ch === "]") depth--;
    else if (ch === "," && depth === 0) {
      out.push(args.slice(start, i).trim());
      start = i + 1;
    }
  }
  out.push(args.slice(start).trim());
  return out.filter(Boolean);
}

/**
 * What lets a held word tail wait on the user again, in `Terminal.svelte`'s
 * source. Empty when the wiring holds.
 */
export function highlightWiringViolations(source: string): string[] {
  const end = source.lastIndexOf("</script>");
  const script = code(end < 0 ? source : source.slice(0, end));
  const out: string[] = [];
  const args = callArgs(script, "createHighlighter");
  if (args === null) return ["the terminal no longer creates a highlighter"];
  const release = splitArgs(args)[1];
  if (release === undefined || !/term\.write\(/.test(release)) {
    out.push("createHighlighter is not given a release callback writing to term.write");
  }
  const destroy = callArgs(script, "onDestroy");
  if (destroy === null || !/highlighter\?\.reset\(\)/.test(destroy)) {
    out.push("the highlighter is not reset when the terminal is destroyed");
  }
  return out;
}

describe("terminal highlight wiring guard", () => {
  it("the highlighter gets a release callback and stops with the terminal", () => {
    expect(highlightWiringViolations(readFileSync(SRC, "utf8"))).toEqual([]);
  });

  it("catches the callback dropped (ADR 0102's defect, back through the caller)", () => {
    const src = readFileSync(SRC, "utf8");
    const broken = src.replace("createHighlighter(rules, (text) => term.write(text))", "createHighlighter(rules)");
    expect(broken).not.toBe(src);
    expect(highlightWiringViolations(broken)).toContain(
      "createHighlighter is not given a release callback writing to term.write",
    );
  });

  it("catches the reset dropped from onDestroy", () => {
    const src = readFileSync(SRC, "utf8");
    const broken = src.replace("highlighter?.reset();", "");
    expect(broken).not.toBe(src);
    expect(highlightWiringViolations(broken)).toContain(
      "the highlighter is not reset when the terminal is destroyed",
    );
  });

  it("is not satisfied by a comment naming the wiring", () => {
    const src = readFileSync(SRC, "utf8");
    const broken = src
      .replace("createHighlighter(rules, (text) => term.write(text))", "createHighlighter(rules) // (text) => term.write(text)")
      .replace("highlighter?.reset();", "// highlighter?.reset();");
    expect(broken).not.toBe(src);
    expect(highlightWiringViolations(broken)).toHaveLength(2);
  });
});
