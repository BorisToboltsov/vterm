import { describe, expect, it } from "vitest";
import {
  sessionBarParts,
  showSessionBar,
  type SessionBarInput,
  type SessionBarParts,
  SESSION_TOOL_SIZES,
  sessionToolsInline,
  sessionToolsWidth,
} from "./sessionbar";

const base: SessionBarInput = {
  connected: true,
  smartLogs: true,
  structured: false,
  ai: true,
  inlineAi: true,
};

const none: SessionBarParts = {
  search: false,
  viewToggle: false,
  clear: false,
  askAi: false,
  completeAi: false,
};

describe("sessionBarParts", () => {
  it("a live terminal with smart logs and AI gets every tool", () => {
    expect(sessionBarParts(base)).toEqual({
      search: true,
      viewToggle: true,
      clear: true,
      askAi: true,
      completeAi: true,
    });
  });
  it("holds the terminal's tools and nothing else — a file is a tab of the centre (v1.8)", () => {
    expect(Object.keys(sessionBarParts(base)).sort()).toEqual(["askAi", "clear", "completeAi", "search", "viewToggle"]);
  });
  it("the structured view keeps only the toggle to get back", () => {
    expect(sessionBarParts({ ...base, structured: true })).toEqual({ ...none, viewToggle: true });
  });
  it("tools hide until the session is connected", () => {
    expect(sessionBarParts({ ...base, connected: false })).toEqual(none);
  });
  it("smart logs off drops search and the toggle, keeps clear and Ask AI", () => {
    expect(sessionBarParts({ ...base, smartLogs: false })).toEqual({
      ...none,
      clear: true,
      askAi: true,
      completeAi: true,
    });
  });
  it("Ask AI needs the assistant (configured, server not noAi)", () => {
    const p = sessionBarParts({ ...base, ai: false });
    expect(p.askAi).toBe(false);
    expect(p.clear).toBe(true);
  });
  it("shows command completion only when its AI source is selected", () => {
    expect(sessionBarParts({ ...base, inlineAi: false }).completeAi).toBe(false);
    expect(sessionBarParts(base).completeAi).toBe(true);
  });
});

describe("showSessionBar", () => {
  it("is shown for every live terminal, smart logs or not", () => {
    expect(showSessionBar(sessionBarParts({ ...base, smartLogs: false, ai: false }))).toBe(true);
  });
  it("is off when every part is off — the terminal keeps its full height", () => {
    expect(showSessionBar(none)).toBe(false);
    expect(showSessionBar(sessionBarParts({ ...base, connected: false }))).toBe(false);
  });
  it("is on when any part is on", () => {
    for (const k of Object.keys(none) as (keyof SessionBarParts)[]) {
      expect(showSessionBar({ ...none, [k]: true })).toBe(true);
    }
  });
});

describe("tools in a narrow strip (v1.35)", () => {
  const all = { search: true, viewToggle: true, clear: true, askAi: true, completeAi: true };
  const S = SESSION_TOOL_SIZES;

  it("measures the row the tools take", () => {
    expect(sessionToolsWidth(all)).toBe(S.pad + S.aiMenu + 2 * S.icon + S.toggle + 3 * S.gap);
    expect(sessionToolsWidth({ ...none, askAi: true, completeAi: true })).toBe(S.pad + S.aiMenu);
    expect(sessionToolsWidth({ ...none, askAi: true })).toBe(S.pad + S.aiMenu);
    expect(sessionToolsWidth({ ...none, completeAi: true })).toBe(S.pad + S.aiMenu);
    expect(sessionToolsWidth({ search: false, viewToggle: false, clear: true, askAi: false, completeAi: false })).toBe(S.pad + S.icon);
    expect(sessionToolsWidth({ search: false, viewToggle: false, clear: false, askAi: false, completeAi: false })).toBe(0);
  });

  it("stands them in the row while the views keep their room, else under one «⋯»", () => {
    const need = sessionToolsWidth(all) + S.views;
    expect(sessionToolsInline(all, need)).toBe(true);
    expect(sessionToolsInline(all, need - 1)).toBe(false);
    // At a larger interface scale everything is wider.
    expect(sessionToolsInline(all, need, 1.25)).toBe(false);
    // Not measured yet: in the row.
    expect(sessionToolsInline(all, 0)).toBe(true);
  });
});
