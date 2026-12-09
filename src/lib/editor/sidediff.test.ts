import { describe, expect, it } from "vitest";
import { ChangeSet, Text } from "@codemirror/state";
import {
  chunkAtLine,
  chunkMiddle,
  followPoint,
  followScroll,
  glideStep,
  lineChunks,
  middleOf,
  ribbonEdges,
  ribbonPath,
  scrollToMiddle,
  stepChunk,
  stripMarks,
  takeLeft,
  type ChunkBox,
  type PaneScroll,
} from "./sidediff";

const doc = (lines: string[]) => Text.of(lines);

/** The right side after chunk `i` of the two texts took the left side's lines. */
function taken(a: string[], b: string[], i = 0) {
  const [left, right] = [doc(a), doc(b)];
  const chunks = lineChunks(left, right);
  return { next: ChangeSet.of(takeLeft(left, chunks[i]), right.length).apply(right), chunks };
}

describe("lineChunks", () => {
  const base = ["services:", "  backend:", "    image: app:0.1", "    restart: unless-stopped", "    entrypoint: /app/run.sh", "  nginx:", "    ports:", "      - 443:443", "      - 80:80", "    restart: always"];

  it("finds lines added, removed and changed, as 0-based line spans", () => {
    const next = [...base];
    next[2] = "    image: app:0.2";
    next.splice(4, 0, "    deploy:", "      replicas: 2");
    next.splice(10, 1);
    const chunks = lineChunks(doc(base), doc(next));
    expect(chunks.map(({ fromA, toA, fromB, toB, kind }) => ({ fromA, toA, fromB, toB, kind }))).toEqual([
      { fromA: 2, toA: 3, fromB: 2, toB: 3, kind: "mod" },
      { fromA: 4, toA: 4, fromB: 4, toB: 6, kind: "add" },
      { fromA: 8, toA: 9, fromB: 10, toB: 10, kind: "del" },
    ]);
  });

  it("marks the changed characters of a changed line on both sides", () => {
    const a = doc(base);
    const next = [...base];
    next[2] = "    image: app:0.2";
    const b = doc(next);
    const [chunk] = lineChunks(a, b);
    expect(chunk.words.a.map(([f, t]) => a.sliceString(f, t))).toEqual(["1"]);
    expect(chunk.words.b.map(([f, t]) => b.sliceString(f, t))).toEqual(["2"]);
  });

  it("places lines added after the last one at the end of the old text", () => {
    // A file that ends with a newline: its last line is the empty one after it.
    const chunks = lineChunks(doc(["a", "b", ""]), doc(["a", "b", "c", ""]));
    expect(chunks.map(({ fromA, toA, fromB, toB, kind }) => ({ fromA, toA, fromB, toB, kind }))).toEqual([
      { fromA: 2, toA: 2, fromB: 2, toB: 3, kind: "add" },
    ]);
  });

  it("finds nothing between equal texts", () => {
    expect(lineChunks(doc(base), doc(base))).toEqual([]);
  });
});

describe("takeLeft", () => {
  it("puts the left side's text of a chunk where the right side's is — a changed line, several lines", () => {
    expect(taken(["x: 1", "y: 2"], ["x: 3"]).next.toString()).toBe("x: 1\ny: 2");
    expect(taken(["p: 3", "q: 4", "r: 5"], ["x: 1", "y: 2"]).next.toString()).toBe("p: 3\nq: 4\nr: 5");
    // The lines around the chunk keep their own text and line breaks.
    expect(taken(["a", "x: 1", "z", ""], ["a", "x: 3", "z", ""]).next.toString()).toBe("a\nx: 1\nz\n");
  });

  it("takes one chunk of several and leaves the others", () => {
    const base = ["services:", "  backend:", "    image: app:0.1", "    restart: unless-stopped", "    entrypoint: /app/run.sh", "  nginx:", "    ports:", "      - 443:443", "      - 80:80", "    restart: always"];
    const next = [...base];
    next[2] = "    image: app:0.2";
    next.splice(4, 0, "    deploy:", "      replicas: 2");
    next.splice(10, 1);
    const { next: after, chunks } = taken(base, next, 1);
    expect(chunks.map((c) => c.kind)).toEqual(["mod", "add", "del"]);
    expect(lineChunks(doc(base), after).map((c) => c.kind)).toEqual(["mod", "del"]);
  });

  it("removes what the right side added with its line breaks, and keeps the rest of the file as it was", () => {
    expect(taken(["a", "b", ""], ["a", "x", "y", "b", ""]).next.toString()).toBe("a\nb\n");
    expect(taken(["a", "b", ""], ["a", "b", "x", "y", ""]).next.toString()).toBe("a\nb\n");
    // A file without a line break at its end.
    expect(taken(["a", "b"], ["a", "b", "x", "y"]).next.toString()).toBe("a\nb");
    expect(taken([""], ["x", "y", ""]).next.toString()).toBe("");
  });

  it("brings what the right side lacks — at the top, before a line, after the last one", () => {
    expect(taken(["version: \"3.8\"", "services:", ""], ["services:", ""]).next.toString()).toBe("version: \"3.8\"\nservices:\n");
    expect(taken(["a", "b", "c", ""], ["a", "b", ""]).next.toString()).toBe("a\nb\nc\n");
    // The file ends without a line break: the lines come behind a new one.
    expect(taken(["a", "b", "c"], ["a", "b"]).next.toString()).toBe("a\nb\nc");
    expect(taken(["a", "b", "", "c", ""], ["a", "b", ""]).next.toString()).toBe("a\nb\n\nc\n");
    expect(taken(["x", ""], [""]).next.toString()).toBe("x\n");
    expect(taken(["x"], [""]).next.toString()).toBe("x");
  });

  it("brings an empty line of the left over as a line break", () => {
    expect(taken(["a", "", "b", ""], ["a", "b", ""]).next.toString()).toBe("a\n\nb\n");
  });

  it("leaves the line at whose end the right side added text", () => {
    expect(taken(["a", "b"], ["a", "b\nc"]).next.toString()).toBe("a\nb");
    expect(taken(["listen 80;"], ["listen 80; # todo"]).next.toString()).toBe("listen 80;");
  });

  // Server ⇄ mine. Taking every chunk, the first each time, ends in the server's text.
  it.each([
    ["a changed line, two added, one removed", ["l1", "l2", "l3", "l4", "l5", ""], ["m1", "l2", "l3", "ins", "l4", "l5", "new", ""]],
    ["the server has the last line, the file ends with a break", ["a", "b", "c", ""], ["a", "b", ""]],
    ["the server has the last line, no break at the end", ["a", "b", "c"], ["a", "b"]],
    ["mine has two lines in the middle", ["a", "b", ""], ["a", "x", "y", "b", ""]],
    ["mine has the last two lines", ["a", "b", ""], ["a", "b", "x", "y"]],
    ["the server has an empty line and one more", ["a", "b", "", "c", ""], ["a", "b", ""]],
    ["the server has an empty line in the middle", ["a", "", "b", ""], ["a", "b", ""]],
    ["mine is empty", ["x", ""], [""]],
    ["the server is empty", [""], ["x", "y", ""]],
    ["the server's one line has no break at its end", ["x"], [""]],
    ["two lines become three", ["x: 1", "y: 2", ""], ["p: 3", "q: 4", "r: 5", ""]],
    [
      "a conflict: both changed a line, the server added the first line and kept one port",
      ["version: \"3.8\"", "services:", "  backend:", "    image: app:0.3", "    restart: unless-stopped", "    entrypoint: /app/run.sh", "  nginx:", "    image: nginx:1.25", "    ports:", "      - 443:443", "      - 80:80", "    restart: always", ""],
      ["services:", "  backend:", "    image: app:0.2", "    restart: unless-stopped", "    deploy:", "      replicas: 2", "    entrypoint: /app/run.sh", "  nginx:", "    image: nginx:1.27", "    ports:", "      - 443:443", "    restart: always", ""],
    ],
  ])("taken chunk by chunk, %s ends in the server's text", (_name, server, mine) => {
    const a = doc(server);
    let b = doc(mine);
    let steps = 0;
    for (let chunks = lineChunks(a, b); chunks.length > 0; chunks = lineChunks(a, b)) {
      b = ChangeSet.of(takeLeft(a, chunks[0]), b.length).apply(b);
      expect(++steps).toBeLessThan(12);
    }
    expect(b.toString()).toBe(a.toString());
  });
});

describe("chunkAtLine", () => {
  const chunks = [
    { fromB: 2, toB: 3 },
    { fromB: 4, toB: 6 },
    { fromB: 10, toB: 10 },
  ];

  it("names the chunk the caret is in, or the line where the other side's text goes", () => {
    expect(chunkAtLine(chunks, 2)).toBe(0);
    expect(chunkAtLine(chunks, 5)).toBe(1);
    expect(chunkAtLine(chunks, 10)).toBe(2);
  });

  it("past a chunk names the last one before the caret, before the first none", () => {
    expect(chunkAtLine(chunks, 0)).toBe(-1);
    expect(chunkAtLine(chunks, 3)).toBe(0);
    expect(chunkAtLine(chunks, 7)).toBe(1);
    expect(chunkAtLine(chunks, 12)).toBe(2);
    expect(chunkAtLine([], 3)).toBe(-1);
  });
});

describe("the ribbon", () => {
  it("joins the left span to the right one with two curves", () => {
    const box = { a0: 10, a1: 30, b0: 50, b1: 90 };
    expect(ribbonPath(box, 40)).toBe("M0 10 C20 10 20 50 40 50 L40 90 C20 90 20 30 0 30 Z");
    expect(ribbonEdges(box, 40)).toBe("M0 10 C20 10 20 50 40 50 M0 30 C20 30 20 90 40 90");
  });

  it("pinches to the line on a side without lines", () => {
    expect(ribbonPath({ a0: 20, a1: 20, b0: 0, b1: 60 }, 40)).toBe("M0 20 C20 20 20 0 40 0 L40 60 C20 60 20 20 0 20 Z");
  });
});

// One line is 18 px. A: 40 lines; B: 13 more lines at line 21 of A (an
// insertion), and line 30 of A is gone in B.
const L = 18;
const boxes: ChunkBox[] = [
  { a0: 21 * L, a1: 21 * L, b0: 21 * L, b1: 34 * L },
  { a0: 30 * L, a1: 31 * L, b0: 43 * L, b1: 43 * L },
];
const heights = { a: 40 * L, b: 52 * L };

describe("followPoint", () => {
  it("keeps the same line before the first change", () => {
    expect(followPoint(boxes, "a", 5 * L, heights)).toBe(5 * L);
    expect(followPoint(boxes, "b", 5 * L, heights)).toBe(5 * L);
  });

  it("scrolling through a block on the right holds the left at the line where it goes", () => {
    for (const y of [21 * L, 25 * L, 33 * L + 17]) expect(followPoint(boxes, "b", y, heights)).toBe(21 * L);
  });

  it("scrolling the left past the line jumps the right over the block", () => {
    expect(followPoint(boxes, "a", 21 * L - 1, heights)).toBe(21 * L - 1);
    expect(followPoint(boxes, "a", 21 * L, heights)).toBe(34 * L);
    expect(followPoint(boxes, "a", 25 * L, heights)).toBe(38 * L);
  });

  it("moves through a removed line in proportion and carries the offset after it", () => {
    expect(followPoint(boxes, "a", 30 * L + 9, heights)).toBe(43 * L);
    expect(followPoint(boxes, "a", 35 * L, heights)).toBe(47 * L);
    expect(followPoint(boxes, "b", 47 * L, heights)).toBe(35 * L);
  });

  it("goes no further than the other text", () => {
    expect(followPoint(boxes, "b", 60 * L, heights)).toBe(40 * L);
  });
});

describe("following scroll", () => {
  const pane = (top: number): PaneScroll => ({ top, view: 300, offset: 4, max: 600 });

  it("reads the middle of the view and puts a point there", () => {
    expect(middleOf(pane(100))).toBe(246);
    expect(scrollToMiddle(246, pane(0))).toBe(100);
  });

  it("stays inside what the pane can scroll", () => {
    expect(scrollToMiddle(10, pane(0))).toBe(0);
    expect(scrollToMiddle(5000, pane(0))).toBe(600);
  });

  it("brings the other pane's corresponding line to its middle", () => {
    const left = pane(25 * L - 146);
    expect(middleOf(left)).toBe(25 * L);
    expect(followScroll(boxes, "a", left, { ...pane(0), max: 2000 }, heights)).toBe(38 * L + 4 - 150);
  });
});

describe("glideStep", () => {
  it("takes a small step whole and glides over a jump", () => {
    expect(glideStep(100, 120, L, false)).toBe(120);
    expect(glideStep(100, 400, L, false)).toBe(205);
  });

  it("jumps at once when no motion is wanted", () => {
    expect(glideStep(100, 400, L, true)).toBe(400);
  });
});

describe("stepChunk", () => {
  it("starts at the first or the last and goes round the ends", () => {
    expect(stepChunk(3, -1, 1)).toBe(0);
    expect(stepChunk(3, -1, -1)).toBe(2);
    expect(stepChunk(3, 2, 1)).toBe(0);
    expect(stepChunk(3, 0, -1)).toBe(2);
    expect(stepChunk(0, -1, 1)).toBe(-1);
  });
});

describe("chunkMiddle", () => {
  it("brings a chunk by the side that has its lines", () => {
    expect(chunkMiddle(boxes[0])).toEqual({ side: "b", y: 27.5 * L });
    expect(chunkMiddle(boxes[1])).toEqual({ side: "a", y: 30.5 * L });
  });
});

describe("stripMarks", () => {
  it("scales the right side's text to the strip, a removal still visible", () => {
    const marks = stripMarks(boxes, ["add", "del"], heights.b, 52 * 2);
    expect(marks).toEqual([
      { index: 0, kind: "add", top: 42, height: 26 },
      { index: 1, kind: "del", top: 86, height: 3 },
    ]);
  });

  it("keeps a mark inside the strip, and none for a strip not laid out", () => {
    expect(stripMarks([{ a0: 0, a1: 0, b0: 100, b1: 100 }], ["add"], 100, 50)[0].top).toBe(47);
    expect(stripMarks(boxes, ["add", "del"], heights.b, 0)).toEqual([]);
  });
});
