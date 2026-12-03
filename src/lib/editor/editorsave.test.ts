import { describe, expect, it, vi } from "vitest";
import { handleEditorSaveShortcut } from "./editorsave";

function key(
  letter: string,
  mods: { code?: string; ctrl?: boolean; meta?: boolean; shift?: boolean; alt?: boolean; prevented?: boolean } = {},
) {
  const preventDefault = vi.fn();
  return {
    key: letter,
    code: mods.code ?? "KeyS",
    ctrlKey: !!mods.ctrl,
    metaKey: !!mods.meta,
    shiftKey: !!mods.shift,
    altKey: !!mods.alt,
    defaultPrevented: !!mods.prevented,
    preventDefault,
  };
}

describe("handleEditorSaveShortcut", () => {
  it.each([
    ["Ctrl+S", key("s", { ctrl: true })],
    ["Cmd+S", key("s", { meta: true })],
    ["Ctrl+Ы on a Russian layout", key("ы", { ctrl: true })],
    ["Cmd+Ы on a Russian layout", key("ы", { meta: true })],
  ])("saves once and blocks the browser action for %s", (_label, event) => {
    const save = vi.fn();
    expect(handleEditorSaveShortcut(event, save)).toBe(true);
    expect(event.preventDefault).toHaveBeenCalledOnce();
    expect(save).toHaveBeenCalledOnce();
  });

  it.each([
    key("s"),
    key("s", { ctrl: true, shift: true }),
    key("s", { meta: true, alt: true }),
    key("s", { meta: true, ctrl: true }),
    key("x", { ctrl: true, code: "KeyX" }),
    key("s", { ctrl: true, prevented: true }),
  ])("leaves unrelated or already handled keys alone", (event) => {
    const save = vi.fn();
    expect(handleEditorSaveShortcut(event, save)).toBe(false);
    expect(event.preventDefault).not.toHaveBeenCalled();
    expect(save).not.toHaveBeenCalled();
  });
});
