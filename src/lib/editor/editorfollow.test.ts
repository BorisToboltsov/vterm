import { history, undo } from "@codemirror/commands";
import { EditorState, type Extension } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { afterEach, describe, expect, it, vi } from "vitest";
import { followBuffer, followStep } from "./editorfollow";

const views: EditorView[] = [];
const parents: HTMLElement[] = [];
// Destroyed, not only detached: a measure still pending for a detached view reads rects jsdom has not.
afterEach(() => {
  views.splice(0).forEach((v) => v.destroy());
  parents.splice(0).forEach((h) => h.remove());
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

describe("followBuffer", () => {
  it("brings the view to the buffer's text as one change: one undo takes it back", () => {
    const view = mount("a\nb\nc", history());
    view.dispatch({ changes: { from: 5, insert: "d" }, selection: { anchor: 6 } });
    followBuffer(view, "a\nX\ncd");
    expect(view.state.doc.toString()).toBe("a\nX\ncd");
    // The caret was after the change and is after it still.
    expect(view.state.selection.main.head).toBe(6);
    undo(view);
    expect(view.state.doc.toString()).toBe("a\nb\ncd");
    undo(view);
    expect(view.state.doc.toString()).toBe("a\nb\nc");
  });

  it("changes nothing when the view already holds the text", () => {
    const listener = vi.fn();
    const view = mount("same", EditorView.updateListener.of(listener));
    listener.mockClear();
    followBuffer(view, "same");
    expect(listener).not.toHaveBeenCalled();
  });
});

describe("followStep", () => {
  it("brings the view along when the buffer changed from outside, once per change", () => {
    const view = mount("a");
    const followed = followStep(0, 1, view, "b");
    expect(followed).toBe(1);
    expect(view.state.doc.toString()).toBe("b");
    // Read again with nothing new: nothing happens.
    expect(followStep(followed, 1, view, "b")).toBe(1);
    expect(followStep(followed, 2, view, "c")).toBe(2);
    expect(view.state.doc.toString()).toBe("c");
  });

  it("before there is a view there is nothing to bring along: the count stands until the view opens", () => {
    expect(followStep(0, 1, undefined, "typed in the diff")).toBe(0);
    // The view opens on the buffer as it stands then.
    const view = mount("typed in the diff");
    expect(followStep(0, 1, view, "typed in the diff")).toBe(1);
    expect(view.state.doc.toString()).toBe("typed in the diff");
  });
});
