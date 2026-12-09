// Copy, cut and paste through the backend clipboard (app/clipboard.ts), for every CodeMirror
// that takes typing: the editor (EditorTab) and the right pane of the save diff (DiffPanes).
// CodeMirror lives in a contenteditable, so the global input clipboard handler skips it; and on
// WKWebView (no Edit menu) the native copy/paste accelerators are absent. Their own bindings
// cannot be removed: without them there is no way to copy or paste.
//
// Paste goes through `replaceSelection`, never a hand-rolled change plus a caret offset measured
// on the clipboard string. CodeMirror normalizes line breaks on insert, so CRLF text (every
// multi-line paste from a Windows app) lands in the document SHORTER than the string it came
// from; a caret computed from the raw string then points past the end and `state.update()` throws
// before applying anything — a silent, total paste failure that only reproduced off macOS. Held
// by the lint rule `vterm/paste-caret` and pinned by `clipboardpaste.guard.test.ts`.

import type { Extension } from "@codemirror/state";
import { keymap, type EditorView } from "@codemirror/view";
import { readClipboard, writeClipboard } from "../app/clipboard";

export function cmCopy(v: EditorView): boolean {
  const { from, to } = v.state.selection.main;
  const sel = v.state.sliceDoc(from, to);
  if (sel) writeClipboard(sel);
  return true;
}

export function cmCut(v: EditorView, readOnly: boolean): boolean {
  if (readOnly) return cmCopy(v);
  const { from, to } = v.state.selection.main;
  const sel = v.state.sliceDoc(from, to);
  if (sel) {
    writeClipboard(sel);
    v.dispatch({ changes: { from, to, insert: "" } });
  }
  return true;
}

export function cmPaste(v: EditorView, readOnly: boolean): boolean {
  if (readOnly) return true;
  void readClipboard().then((text) => {
    if (!text) return;
    v.dispatch(v.state.replaceSelection(text));
  });
  return true;
}

/** Mod-C/X/V through the backend clipboard; where `readOnly()` says so, a view only copies. */
export function clipboardKeymap(readOnly: () => boolean): Extension {
  return keymap.of([
    { key: "Mod-c", run: cmCopy },
    { key: "Mod-x", run: (v) => cmCut(v, readOnly()) },
    { key: "Mod-v", run: (v) => cmPaste(v, readOnly()) },
  ]);
}
