import { EditorState, type Extension } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { afterEach, describe, expect, it, vi } from "vitest";
import { readClipboard, writeClipboard } from "../app/clipboard";
import { clipboardKeymap, cmCopy, cmCut, cmPaste } from "./editorclip";

vi.mock("../app/clipboard", () => ({ readClipboard: vi.fn(), writeClipboard: vi.fn() }));

const views: EditorView[] = [];
const parents: HTMLElement[] = [];
afterEach(() => {
  views.splice(0).forEach((v) => v.destroy());
  parents.splice(0).forEach((h) => h.remove());
  vi.clearAllMocks();
});

function mount(doc: string, extensions: Extension = []) {
  const parent = document.createElement("div");
  document.body.append(parent);
  parents.push(parent);
  const view = new EditorView({ parent, state: EditorState.create({ doc, extensions }) });
  views.push(view);
  view.dispatch({ selection: { anchor: doc.length } });
  return view;
}

describe("clipboard keymap", () => {
  it("copies the selection to the backend clipboard, and takes nothing else", () => {
    const view = mount("hello world");
    view.dispatch({ selection: { anchor: 0, head: 5 } });
    expect(cmCopy(view)).toBe(true);
    expect(writeClipboard).toHaveBeenCalledWith("hello");
    expect(view.state.doc.toString()).toBe("hello world");
  });

  it("cuts in an editable view, and only copies where it is read-only", () => {
    const view = mount("hello world");
    view.dispatch({ selection: { anchor: 0, head: 5 } });
    cmCut(view, true);
    expect(view.state.doc.toString()).toBe("hello world");
    cmCut(view, false);
    expect(view.state.doc.toString()).toBe(" world");
    expect(writeClipboard).toHaveBeenLastCalledWith("hello");
  });

  it("pastes through replaceSelection, and nowhere in a read-only view", async () => {
    vi.mocked(readClipboard).mockResolvedValue("x\r\ny");
    const view = mount("ab");
    view.dispatch({ selection: { anchor: 1 } });
    cmPaste(view, true);
    cmPaste(view, false);
    await Promise.resolve();
    expect(view.state.doc.toString()).toBe("ax\nyb");
    expect(view.state.selection.main.head).toBe(4);
  });

  it("is bound to Mod-C, Mod-X and Mod-V for the keymap's view", () => {
    const view = mount("hello world", clipboardKeymap(() => false));
    view.dispatch({ selection: { anchor: 0, head: 5 } });
    view.focus();
    view.contentDOM.dispatchEvent(new KeyboardEvent("keydown", { key: "c", ctrlKey: true, bubbles: true, cancelable: true }));
    expect(writeClipboard).toHaveBeenCalledWith("hello");
  });
});

describe("clipboard keymap — cut and paste through their bindings", () => {
  /** Mod-<key> pressed in the view, as a keyboard does it. */
  const press = (view: EditorView, key: string) =>
    view.contentDOM.dispatchEvent(new KeyboardEvent("keydown", { key, ctrlKey: true, bubbles: true, cancelable: true }));

  it("Mod-X and Mod-V are bound like Mod-C, asking each time whether the view only reads", async () => {
    let readOnly = false;
    const view = mount("hello world", clipboardKeymap(() => readOnly));
    view.dispatch({ selection: { anchor: 0, head: 5 } });
    // Cuts where typing goes…
    press(view, "x");
    expect(view.state.doc.toString()).toBe(" world");
    expect(writeClipboard).toHaveBeenLastCalledWith("hello");
    // …and pastes there.
    vi.mocked(readClipboard).mockResolvedValue("x\r\ny");
    press(view, "v");
    await Promise.resolve();
    expect(view.state.doc.toString()).toBe("x\ny world");
    // In a view that only reads, cut copies and paste is not even asked of the clipboard.
    readOnly = true;
    view.dispatch({ selection: { anchor: 0, head: 1 } });
    press(view, "x");
    press(view, "v");
    expect(view.state.doc.toString()).toBe("x\ny world");
    expect(writeClipboard).toHaveBeenLastCalledWith("x");
    expect(readClipboard).toHaveBeenCalledTimes(1);
  });

  it("copies nothing selected as nothing, and pastes an empty clipboard as nothing", async () => {
    const view = mount("ab");
    view.dispatch({ selection: { anchor: 1 } });
    cmCopy(view);
    cmCut(view, false);
    expect(writeClipboard).not.toHaveBeenCalled();
    vi.mocked(readClipboard).mockResolvedValue("");
    cmPaste(view, false);
    await Promise.resolve();
    expect(view.state.doc.toString()).toBe("ab");
  });
});
