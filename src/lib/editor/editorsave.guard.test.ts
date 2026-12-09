// Save from the editor body and from its button must take the same path — and,
// in the diff before saving (ADR 0089), ⌘/Ctrl+S must be the dialog's confirming
// button, and what is typed on its right must be told to the flow: dropped, it
// is lost the moment the dialog closes.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const SRC = join(process.cwd(), "src");
const source = readFileSync(join(SRC, "lib/editor/EditorTab.svelte"), "utf8");

/** Drop every `open … close` block by scanning (one regex pass leaves a nested opener behind). */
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
const code = (src: string) =>
  stripBlocks(src, "<!--", "-->")
    .replace(/\/\*[^]*?\*\//g, "")
    .replace(/(^|[^:])\/\/.*$/gm, "$1");

/** A component's instance script and its markup, comments removed. */
function parts(component: string): { script: string; markup: string } {
  const c = code(component);
  const end = c.lastIndexOf("</script>");
  return { script: c.slice(0, end), markup: c.slice(end) };
}

/** The `div` opened at `at`, to its closing tag — the divs nested in it counted. */
function div(markup: string, at: number): string {
  let depth = 0;
  for (let i = at; i < markup.length; ) {
    const open = markup.indexOf("<div", i);
    const close = markup.indexOf("</div>", i);
    if (close < 0) return "";
    if (open >= 0 && open < close) {
      depth += 1;
      i = open + 4;
    } else {
      i = close + 6;
      if (--depth === 0) return markup.slice(at, i);
    }
  }
  return "";
}

function saveWiringProblems(src: string): string[] {
  const end = src.lastIndexOf("</script>");
  const code = src.slice(0, end);
  const markup = src.slice(end);
  const problems: string[] = [];
  if (!code.includes("handleEditorSaveShortcut(e, () => void saveNow())") || !markup.includes("onkeydown={onSaveKey}")) {
    problems.push("the editor body does not route the save shortcut through saveNow");
  }
  if (!markup.includes("onclick={() => void saveNow()}")) {
    problems.push("the Save button does not use saveNow");
  }
  const saveNow = code.slice(code.indexOf("async function saveNow()"), code.indexOf("function onSaveKey"));
  const formatAt = saveNow.indexOf("if (settings.editor.formatOnSave) await formatBuffer({ onSave: true });");
  const writeAt = saveNow.indexOf("onsave?.();");
  if (formatAt < 0 || writeAt < 0 || formatAt > writeAt) {
    problems.push("saveNow does not format before invoking the normal save flow");
  }
  if (code.includes('key: "Mod-s"')) {
    problems.push("CodeMirror has a second save shortcut handler");
  }
  return problems;
}

/** The dialog shell: the save shortcut is its confirming button, heard over all of it. */
export function dialogWiringProblems(modal: string, panes: string): string[] {
  const { markup } = parts(modal);
  const at = markup.indexOf('data-testid="diff-dialog"');
  const box = at < 0 ? "" : div(markup, markup.lastIndexOf("<div", at));
  const problems: string[] = [];
  if (!box.includes("onkeydown={(e) => handleEditorSaveShortcut(e, () => onconfirm?.())}")) {
    problems.push("the diff dialog does not route the save shortcut to its confirming button");
  }
  // Wherever the focus is — in a pane's text or on a button of the footer.
  if (!box.includes("<DiffPanes") || !box.includes("{@render children?.()}")) {
    problems.push("the save shortcut is not heard over the panes and the buttons together");
  }
  for (const [name, component] of [
    ["DiffModal.svelte", modal],
    ["DiffPanes.svelte", panes],
  ] as const) {
    if (parts(component).script.includes('key: "Mod-s"')) {
      problems.push(`${name} gives CodeMirror a second save shortcut handler`);
    }
  }
  return problems;
}

/** The page's diff dialogs: ⌘S is their primary button, and typing is kept. */
export function pageDialogProblems(page: string): string[] {
  const { markup } = parts(page);
  const problems: string[] = [];
  for (const at of [...markup.matchAll(/<DiffModal\s/g)].map((m) => m.index)) {
    const dialog = markup.slice(at, markup.indexOf("</DiffModal>", at));
    const confirm = /onconfirm=\{\(\) => (?:void )?editors\.(\w+)\(\)\}/.exec(dialog)?.[1];
    const clicks = [...dialog.matchAll(/onclick=\{\(\) => (?:void )?editors\.(\w+)\(\)\}/g)].map((m) => m[1]);
    // The primary action stands last in a dialog's footer — and ⌘S is that one, not «Reopen».
    const primary = clicks[clicks.length - 1];
    if (!confirm) problems.push("a diff dialog has nothing for the save shortcut to confirm");
    else if (confirm !== primary) {
      problems.push(`⌘S in a diff dialog is not its primary button (${confirm}, not ${primary})`);
    }
    if (!/onchange=\{\(text\) => editors\.set\w*Draft\(text\)\}/.test(dialog)) {
      problems.push("what is typed in a diff dialog is told to nobody");
    }
    if (!/editable(\s|>)/.test(dialog)) {
      problems.push("the right pane of a diff dialog does not take typing");
    }
    // Reported by the panes, it must not be fed back to them: rebuilt on every keystroke, they would lose the caret.
    if (/modified=\{[^}]*draft[^}]*\}/.test(dialog)) {
      problems.push("a diff dialog is fed the draft its panes report: they would be rebuilt on every keystroke");
    }
  }
  return problems;
}

/** `src` with `from` replaced — failing loudly when `from` is not there to replace. */
function mutate(src: string, from: string, to: string): string {
  expect(src.includes(from), `the source no longer contains: ${from}`).toBe(true);
  return src.replace(from, to);
}

const SHORTCUT = "onkeydown={(e) => handleEditorSaveShortcut(e, () => onconfirm?.())}";

describe("editor save wiring", () => {
  it("routes the button and scoped shortcut through format-then-save", () => {
    expect(saveWiringProblems(source)).toEqual([]);
  });

  it("catches a button bypassing format on save", () => {
    expect(saveWiringProblems(source.replace("onclick={() => void saveNow()}", "onclick={() => onsave?.()}")))
      .toContain("the Save button does not use saveNow");
  });

  it("catches a shortcut no longer attached to the editor body", () => {
    expect(saveWiringProblems(source.replace("onkeydown={onSaveKey}", "")))
      .toContain("the editor body does not route the save shortcut through saveNow");
  });

  it("catches saving before formatting", () => {
    expect(saveWiringProblems(source.replace(
      "if (settings.editor.formatOnSave) await formatBuffer({ onSave: true });\n      onsave?.();",
      "onsave?.();\n      if (settings.editor.formatOnSave) await formatBuffer({ onSave: true });",
    )))
      .toContain("saveNow does not format before invoking the normal save flow");
  });
});

describe("the diff before saving (ADR 0089)", () => {
  const modal = readFileSync(join(SRC, "lib/editor/DiffModal.svelte"), "utf8");
  const panes = readFileSync(join(SRC, "lib/editor/DiffPanes.svelte"), "utf8");
  const page = readFileSync(join(SRC, "routes/+page.svelte"), "utf8");

  it("⌘S in the dialog is its confirming button, heard over the panes and the buttons alike", () => {
    expect(dialogWiringProblems(modal, panes)).toEqual([]);
  });

  it("catches a dialog deaf to ⌘S", () => {
    expect(dialogWiringProblems(mutate(modal, SHORTCUT, ""), panes))
      .toContain("the diff dialog does not route the save shortcut to its confirming button");
  });

  it("catches ⌘S heard over the panes but not over the buttons", () => {
    const split = mutate(modal, '<div class="mt-4 flex justify-end gap-2">', '</div><div class="mt-4 flex justify-end gap-2">');
    expect(dialogWiringProblems(split, panes))
      .toContain("the save shortcut is not heard over the panes and the buttons together");
  });

  it("catches a second save shortcut handler given to a pane", () => {
    const second = mutate(
      panes,
      "keymap.of([...defaultKeymap, ...historyKeymap, indentWithTab])",
      'keymap.of([{ key: "Mod-s", run: () => true }, ...defaultKeymap, ...historyKeymap, indentWithTab])',
    );
    expect(dialogWiringProblems(modal, second)).toContain("DiffPanes.svelte gives CodeMirror a second save shortcut handler");
  });

  it("the page's dialogs: ⌘S is what their primary button does, and typing is kept", () => {
    expect(pageDialogProblems(page)).toEqual([]);
  });

  it("catches ⌘S wired to another button of the dialog — «Reopen from server» drops the edits", () => {
    expect(pageDialogProblems(mutate(page, "onconfirm={() => editors.overwriteConflict()}", "onconfirm={() => editors.reopenConflict()}")))
      .toContain("⌘S in a diff dialog is not its primary button (reopenConflict, not overwriteConflict)");
  });

  it("catches typing told to nobody", () => {
    expect(pageDialogProblems(mutate(page, "onchange={(text) => editors.setDiffDraft(text)}", "")))
      .toContain("what is typed in a diff dialog is told to nobody");
  });

  it("catches a right pane gone read-only", () => {
    expect(pageDialogProblems(mutate(page, 'editable\n  chunk={{ label: t("diff.revertChunk")', 'chunk={{ label: t("diff.revertChunk")')))
      .toContain("the right pane of a diff dialog does not take typing");
  });

  it("catches a dialog fed the draft its panes report", () => {
    expect(pageDialogProblems(mutate(page, 'modified={editors.diffSave?.text ?? ""}', 'modified={editors.diffSave?.draft ?? ""}')))
      .toContain("a diff dialog is fed the draft its panes report: they would be rebuilt on every keystroke");
  });

  it("catches a dialog with nothing to confirm", () => {
    expect(pageDialogProblems(mutate(page, "onconfirm={() => void editors.confirmDiffSave()}", "")))
      .toContain("a diff dialog has nothing for the save shortcut to confirm");
  });
});
