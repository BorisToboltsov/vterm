// The editor follows its buffer when the buffer changes from outside its view (ADR 0089): what
// is typed in the save diff reaches the document first and the view after — as one change, so one
// undo takes it back and the caret outside the change stays where it was. A view still holding
// the old text would write it back over the new on its next keystroke.

import type { EditorView } from "@codemirror/view";
import { minimalChange } from "./format";

/** Brings `view` to `text` with one change; nothing when it already holds it. */
export function followBuffer(view: EditorView, text: string): void {
  // No change when the view already holds the text.
  const change = minimalChange(view.state.doc.toString(), text);
  if (change) view.dispatch({ changes: change });
}

/**
 * One reading of the editor's effect on its buffer: `seq` is the counter of the
 * buffer's changes made from outside the view, `followed` the value last brought
 * along. The view is brought to `text` when the counter moved and there is a view
 * to bring — before it exists there is nothing, it opens on the buffer as it
 * stands then. Says which counter stands followed.
 */
export function followStep(followed: number, seq: number, view: EditorView | undefined, text: string): number {
  if (seq === followed || !view) return followed;
  followBuffer(view, text);
  return seq;
}
