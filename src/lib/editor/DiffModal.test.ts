import { cleanup, fireEvent, screen } from "@testing-library/svelte";
import { createRawSnippet, flushSync, mount, unmount } from "svelte";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EditorView } from "@codemirror/view";

import DiffModal from "./DiffModal.svelte";

/** A button of the dialog's own, under the panes. */
const footer = createRawSnippet(() => ({ render: () => `<button type="button">Overwrite</button>` }));

const mounted: { host: HTMLElement; view: Record<string, unknown> }[] = [];
afterEach(() => {
  mounted.splice(0).forEach(({ host, view }) => {
    unmount(view);
    host.remove();
  });
  cleanup();
});

function mountDialog() {
  const onconfirm = vi.fn();
  const onchange = vi.fn();
  const host = document.createElement("div");
  document.body.append(host);
  const view = mount(DiffModal, {
    target: host,
    props: {
      open: true,
      title: "Review",
      original: "a\nb\n",
      modified: "a\nc\n",
      originalLabel: "server",
      modifiedLabel: "yours",
      editable: true,
      onchange,
      onconfirm,
      children: footer,
    },
  });
  mounted.push({ host, view });
  flushSync();
  return { onconfirm, onchange };
}

describe("DiffModal", () => {
  it("⌘S and Ctrl+S in the dialog are its confirming button; a letter of its own is not", async () => {
    const { onconfirm } = mountDialog();
    const dialog = screen.getByTestId("diff-dialog");
    await fireEvent.keyDown(dialog, { key: "s", metaKey: true });
    await fireEvent.keyDown(dialog, { key: "s", ctrlKey: true });
    expect(onconfirm).toHaveBeenCalledTimes(2);
    await fireEvent.keyDown(dialog, { key: "s" });
    expect(onconfirm).toHaveBeenCalledTimes(2);
  });

  it("the shortcut is heard wherever the focus is: in a pane's text and on a button of the footer", async () => {
    const { onconfirm } = mountDialog();
    const text = EditorView.findFromDOM(screen.getByTestId("diff-b"))!.contentDOM;
    const button = screen.getByRole("button", { name: "Overwrite" });
    await fireEvent.keyDown(text, { key: "s", metaKey: true });
    await fireEvent.keyDown(button, { key: "s", metaKey: true });
    expect(onconfirm).toHaveBeenCalledTimes(2);
  });

  it("hands the panes what it was given: the right one takes typing, and what it says reaches the parent", async () => {
    const { onchange } = mountDialog();
    const view = EditorView.findFromDOM(screen.getByTestId("diff-b"))!;
    expect(view.contentDOM).toHaveAttribute("contenteditable", "true");
    expect(screen.getByTestId("diff-edit-hint")).toBeTruthy();
    expect(onchange).not.toHaveBeenCalled();
    // On the empty line the file's last line break leaves.
    view.dispatch({ changes: { from: view.state.doc.length, insert: "d" } });
    // The differences are found again a moment after the last keystroke.
    await new Promise((r) => setTimeout(r, 200));
    expect(onchange).toHaveBeenLastCalledWith("a\nc\nd");
  });
});
