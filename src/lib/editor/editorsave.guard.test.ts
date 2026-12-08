// Save from the editor body and from its button must take the same path.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const source = readFileSync("src/lib/editor/EditorTab.svelte", "utf8");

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
