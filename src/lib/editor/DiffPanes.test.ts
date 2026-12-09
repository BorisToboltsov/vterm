import { fireEvent, render, screen, waitFor } from "@testing-library/svelte";
import { flushSync } from "svelte";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { language } from "@codemirror/language";
import { EditorView } from "@codemirror/view";

import DiffPanes from "./DiffPanes.svelte";
import { setLocale } from "../i18n";
import type { EditorLang } from "./editorlang";

const frame = () => new Promise((r) => requestAnimationFrame(() => r(undefined)));

const server = ["services:", "  backend:", "    image: app:0.1", "    restart: unless-stopped", "    entrypoint: /app/run.sh", "  nginx:", "    ports:", "      - 443:443", "      - 80:80", "    restart: always", ""].join("\n");
const mine = ["services:", "  backend:", "    image: app:0.2", "    restart: unless-stopped", "    deploy:", "      replicas: 2", "    entrypoint: /app/run.sh", "  nginx:", "    ports:", "      - 443:443", "    restart: always", ""].join("\n");

function mount(original = server, modified = mine) {
  render(DiffPanes, { original, modified, originalLabel: "server", modifiedLabel: "yours" });
  flushSync();
}

/** The right side taking typing, as the save diff opens it: the file's language and a button on each ribbon. */
function mountEditable(original = server, modified = mine) {
  const onchange = vi.fn();
  render(DiffPanes, {
    original,
    modified,
    originalLabel: "server",
    modifiedLabel: "yours",
    editable: true,
    lang: { kind: "yaml", label: "YAML" } as EditorLang,
    path: "/srv/docker-compose.yml",
    chunk: { label: "As on the server", icon: "history" },
    onchange,
  });
  flushSync();
  return onchange;
}

/** The CodeMirror of a pane, as the typing reaches it. */
function editorOf(side: "a" | "b"): EditorView {
  const view = EditorView.findFromDOM(screen.getByTestId(`diff-${side}`));
  if (!view) throw new Error(`pane ${side} has no editor`);
  return view;
}
const textOf = (side: "a" | "b") => editorOf(side).state.doc.toString();
const settle = () => new Promise((r) => setTimeout(r, 200));

/**
 * jsdom lays nothing out. Give the ribbon strip and the strip of marks the
 * height a dialog gives them, as the resize observer would tell the component.
 */
function room(height = 420) {
  for (const el of [screen.getByTestId("diff-gap"), screen.getByTestId("diff-strip")]) {
    Object.defineProperty(el, "clientHeight", { configurable: true, value: height });
  }
  const observers = (
    globalThis.ResizeObserver as unknown as { instances: { cb: (entries: unknown[]) => void; targets: Set<Element> }[] }
  ).instances;
  for (const o of observers) for (const target of o.targets) o.cb([{ target }]);
  flushSync();
}

const pane = (side: "a" | "b") => screen.getByTestId(`diff-${side}`);
const lines = (side: "a" | "b", cls: string) => pane(side).querySelectorAll(`.cm-line${cls}`);
const counter = () => screen.getByTestId("diff-counter").textContent;

describe("DiffPanes", () => {
  beforeEach(() => {
    setLocale("ru");
    flushSync();
  });

  it("shows the two texts in two panes under their labels", () => {
    mount();
    expect(pane("a").querySelector(".cm-content")?.textContent).toContain("app:0.1");
    expect(pane("b").querySelector(".cm-content")?.textContent).toContain("replicas: 2");
    expect(screen.getByText("server")).toBeTruthy();
    expect(screen.getByText("yours")).toBeTruthy();
  });

  it("tints changed lines on both sides and marks the changed characters", () => {
    mount();
    expect(lines("a", ".cm-sd-line.cm-sd-mod")).toHaveLength(1);
    expect(lines("b", ".cm-sd-line.cm-sd-mod")).toHaveLength(1);
    expect([...pane("a").querySelectorAll(".cm-sd-word")].map((e) => e.textContent)).toEqual(["1"]);
    expect([...pane("b").querySelectorAll(".cm-sd-word")].map((e) => e.textContent)).toEqual(["2"]);
  });

  it("draws added lines on the right and only a line where they go on the left — no blank padding", () => {
    mount();
    expect([...lines("b", ".cm-sd-line.cm-sd-add")].map((e) => e.textContent)).toEqual([
      "    deploy:",
      "      replicas: 2",
    ]);
    const gaps = lines("a", ".cm-sd-gap.cm-sd-add");
    expect([...gaps].map((e) => e.textContent)).toEqual(["    entrypoint: /app/run.sh"]);
    expect(gaps[0].classList.contains("cm-sd-gap-above")).toBe(true);
    expect(pane("a").querySelectorAll(".cm-mergeSpacer")).toHaveLength(0);
  });

  it("draws removed lines on the left and a line where they were on the right", () => {
    mount();
    expect([...lines("a", ".cm-sd-line.cm-sd-del")].map((e) => e.textContent)).toEqual(["      - 80:80"]);
    expect([...lines("b", ".cm-sd-gap.cm-sd-del")].map((e) => e.textContent)).toEqual(["    restart: always"]);
  });

  it("marks lines added at the end of a file on the empty line after its last newline", () => {
    mount("a\nb\n", "a\nb\nc\n");
    const gap = lines("a", ".cm-sd-gap");
    expect(gap).toHaveLength(1);
    expect(gap[0].classList.contains("cm-sd-gap-above")).toBe(true);
    expect([...lines("b", ".cm-sd-line.cm-sd-add")].map((e) => e.textContent)).toEqual(["c"]);
  });

  it("opens on the first difference and steps through them with the buttons and F7, round the ends", async () => {
    mount();
    await frame();
    await frame();
    flushSync();
    expect(counter()).toBe("Различие 1 из 3");
    await fireEvent.click(screen.getByTestId("diff-next"));
    expect(counter()).toBe("Различие 2 из 3");
    await fireEvent.keyDown(pane("b"), { key: "F7" });
    expect(counter()).toBe("Различие 3 из 3");
    await fireEvent.keyDown(pane("b"), { key: "F7" });
    expect(counter()).toBe("Различие 1 из 3");
    await fireEvent.keyDown(pane("a"), { key: "F7", shiftKey: true });
    expect(counter()).toBe("Различие 3 из 3");
    await fireEvent.click(screen.getByTestId("diff-prev"));
    expect(counter()).toBe("Различие 2 из 3");
  });

  it("says there are no differences, with nothing to step through", async () => {
    mount(server, server);
    await frame();
    flushSync();
    expect(counter()).toBe("Различий нет");
    expect((screen.getByTestId("diff-next") as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryAllByTestId("diff-mark")).toHaveLength(0);
  });
});

describe("the right side takes typing (ADR 0089)", () => {
  const firstChangedLine = 3;

  beforeEach(() => {
    setLocale("ru");
    flushSync();
  });

  it("the right pane edits, with the caret at the first difference; the left one only reads", async () => {
    mountEditable();
    room();
    await frame();
    flushSync();
    expect(pane("b").querySelector(".cm-content")).toHaveAttribute("contenteditable", "true");
    expect(pane("a").querySelector(".cm-content")).toHaveAttribute("contenteditable", "false");
    const v = editorOf("b");
    expect(v.state.doc.lineAt(v.state.selection.main.head).number).toBe(firstChangedLine);
    expect(document.activeElement).toBe(v.contentDOM);
    expect(screen.getByTestId("diff-edit-hint")).toHaveTextContent("можно править");
  });

  it("a pane that only reads shows no hint and takes no caret", () => {
    mount();
    expect(screen.queryByTestId("diff-edit-hint")).toBeNull();
    expect(pane("b").querySelector(".cm-content")).toHaveAttribute("contenteditable", "false");
  });

  it("typing is found again without rebuilding the pane: the caret stays, both sides are re-marked", async () => {
    const onchange = mountEditable();
    room();
    await frame();
    const before = editorOf("b");
    expect(lines("a", ".cm-sd-line.cm-sd-mod")).toHaveLength(1);
    expect(screen.getAllByTestId("diff-take")).toHaveLength(3);

    // Back to what the server holds on that line: the first difference is gone.
    const line = before.state.doc.line(firstChangedLine);
    before.dispatch({ changes: { from: line.from, to: line.to, insert: "    image: app:0.1" }, selection: { anchor: line.to } });
    await settle();
    flushSync();

    expect(editorOf("b")).toBe(before);
    expect(document.activeElement).toBe(before.contentDOM);
    expect(lines("a", ".cm-sd-line.cm-sd-mod")).toHaveLength(0);
    expect(screen.getAllByTestId("diff-take")).toHaveLength(2);
    expect(counter()).toBe("Различий: 2");
    expect(onchange).toHaveBeenLastCalledWith(mine.replace("image: app:0.2", "image: app:0.1"));
  });

  it("the marks travel with the text as it is typed, until the differences are found again", async () => {
    mountEditable();
    await frame();
    const v = editorOf("b");
    const marked = () => [...pane("b").querySelectorAll(".cm-sd-line")].map((l) => l.textContent.trim());
    expect(marked()).toEqual(["image: app:0.2", "deploy:", "replicas: 2"]);
    // A line typed where nothing was marked.
    v.dispatch({ changes: { from: v.state.doc.line(9).to, insert: "\n      replicas: 3" } });
    // Not found again yet: the marks are where they were, moved along with the text.
    expect(marked()).toEqual(["image: app:0.2", "deploy:", "replicas: 2"]);
    await settle();
    flushSync();
    // Found again: the typed line is a difference now, with what stands between it and the next one.
    expect(marked()[0]).toBe("image: app:0.2");
    expect(marked()).toContain("replicas: 3");
    expect(marked().length).toBeGreaterThan(3);
  });

  it("the button on a ribbon takes the server's text for that difference", async () => {
    const onchange = mountEditable();
    room();
    await frame();
    const event = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
    screen.getAllByTestId("diff-take")[0].dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    await fireEvent.click(screen.getAllByTestId("diff-take")[0]);
    flushSync();
    expect(textOf("b")).toBe(mine.replace("image: app:0.2", "image: app:0.1"));
    expect(counter()).toBe("Различий: 2");
    expect(onchange).toHaveBeenLastCalledWith(mine.replace("image: app:0.2", "image: app:0.1"));
  });

  it("taken difference by difference, the right side becomes the server's text — and there is nothing left to take", async () => {
    const onchange = mountEditable();
    room();
    await frame();
    for (let i = 0; i < 6 && screen.queryAllByTestId("diff-take").length; i++) {
      await fireEvent.click(screen.getAllByTestId("diff-take")[0]);
      flushSync();
    }
    expect(textOf("b")).toBe(server);
    expect(counter()).toBe("Различий нет");
    // The ribbons are drawn a frame after the text moved on.
    await waitFor(() => expect(screen.queryAllByTestId("diff-take")).toHaveLength(0));
    expect(onchange).toHaveBeenLastCalledWith(server);
  });

  it("without a chunk action there is no button on the ribbons", async () => {
    render(DiffPanes, { original: server, modified: mine, originalLabel: "server", modifiedLabel: "yours", editable: true });
    flushSync();
    await frame();
    flushSync();
    expect(screen.getAllByTestId("diff-edit-hint")).toHaveLength(1);
    expect(screen.queryAllByTestId("diff-take")).toHaveLength(0);
  });

  it("both panes read as the editor does: the file's grammar highlights them", async () => {
    mountEditable();
    await frame();
    await settle();
    expect(editorOf("a").state.facet(language)?.name).toBe("yaml");
    expect(editorOf("b").state.facet(language)?.name).toBe("yaml");
  });

  it("a file of no language stays plain in both panes", async () => {
    mount();
    await frame();
    await settle();
    expect(editorOf("a").state.facet(language)).toBeNull();
    expect(editorOf("b").state.facet(language)).toBeNull();
  });
});
