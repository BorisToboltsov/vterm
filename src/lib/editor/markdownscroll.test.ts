import { describe, expect, it } from "vitest";
import { renderMarkdown } from "../markdown/markdown";
import { previewTopLine, scrollPreviewToLine } from "./markdownscroll";

function fixture(blocks: { start: number; end: number; top: number; height: number }[]) {
  const container = document.createElement("div");
  container.getBoundingClientRect = () => ({ top: 100, bottom: 300, height: 200 }) as DOMRect;
  for (const { start, end, top, height } of blocks) {
    const block = document.createElement("p");
    block.dataset.mdStart = String(start);
    block.dataset.mdEnd = String(end);
    block.getBoundingClientRect = () => ({
      top: 100 + top - container.scrollTop,
      bottom: 100 + top + height - container.scrollTop,
      height,
    }) as DOMRect;
    container.append(block);
  }
  return container;
}

describe("Markdown source position", () => {
  it("marks source ranges on rendered blocks only when the editor asks", () => {
    const md = "# Title\nfirst\nsecond\n\n- one\n- two\n\n> quote\n> again\n\n```\na\nb\n```\n\n| A | B |\n|---|---|\n| x | y |";
    const html = renderMarkdown(md, { sourceLines: true });
    expect(html).toContain('<h1 id="title" data-md-start="1" data-md-end="1">');
    expect(html).toContain('<p data-md-start="2" data-md-end="3">');
    expect(html).toContain('<li data-md-start="5" data-md-end="5">');
    expect(html).toContain('<blockquote data-md-start="8" data-md-end="9">');
    expect(html).toContain('<pre data-md-start="11" data-md-end="14">');
    expect(html).toContain('<table data-md-start="16" data-md-end="18">');
    expect(renderMarkdown(md)).not.toContain("data-md-start");
  });

  it("keeps the same source line across unequal preview block heights", () => {
    const preview = fixture([
      { start: 1, end: 9, top: 0, height: 400 },
      { start: 10, end: 20, top: 400, height: 500 },
      { start: 21, end: 21, top: 900, height: 40 },
    ]);
    scrollPreviewToLine(preview, 14);
    expect(preview.scrollTop).toBeCloseTo(400 + (4 / 11) * 500);
    expect(previewTopLine(preview)).toBe(14);

    preview.scrollTop = 750;
    expect(previewTopLine(preview)).toBe(17);
  });

  it("chooses the nearest visible block when source lines render no block", () => {
    const preview = fixture([
      { start: 1, end: 1, top: 0, height: 40 },
      { start: 6, end: 6, top: 80, height: 40 },
    ]);
    scrollPreviewToLine(preview, 5);
    expect(preview.scrollTop).toBe(80);
    expect(previewTopLine(preview)).toBe(6);
  });

  it("handles an empty preview", () => {
    const preview = fixture([]);
    scrollPreviewToLine(preview, 50);
    expect(preview.scrollTop).toBe(0);
    expect(previewTopLine(preview)).toBe(1);
  });
});
