import { flushSync } from "svelte";
import { beforeEach, describe, expect, it } from "vitest";
import { defaultDocks, DOCK_BOUNDS, LAYOUT_VERSION } from "../layout/docklayout";
import { LIST_COLUMNS } from "../ui/colwidths";
import { resetSettings, settings } from "../settings/settings.svelte";
import { columnWidth, setColumnWidth } from "./colwidths.svelte";
import {
  activatePanel,
  cycleDockDisplay,
  dockDisplay,
  displayedDocks,
  isPanelHidden,
  layout,
  movePanel,
  resetLayout,
  resetPanelLayout,
  revealPanel,
  setDockCollapsed,
  setDockSize,
  setPanelHidden,
  STORAGE_KEY,
  toggleDock,
} from "./layout.svelte";

const stored = () => JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "null");

beforeEach(() => {
  localStorage.clear();
  resetLayout();
  resetSettings();
  flushSync();
});

describe("layout store", () => {
  it("starts from the default arrangement", () => {
    expect(layout.docks).toEqual(defaultDocks());
  });

  it("persists the whole dock configuration, collapse included", () => {
    setDockSize("left", 300);
    setDockCollapsed("right", false);
    setDockSize("bottom", 333);
    flushSync();
    const s = stored();
    expect(s.version).toBe(LAYOUT_VERSION);
    expect(s.docks.left.size).toBe(300);
    expect(s.docks.right.collapsed).toBe(false);
    expect(s.docks.bottom.size).toBe(333);
    expect(s.docks.bottom.panels).toEqual(["docker", "k8s", "ci", "scenarios", "fwd"]);
  });

  it("moves a panel between docks and persists the move", () => {
    movePanel("docker", "left");
    flushSync();
    expect(layout.docks.left.panels).toEqual(["servers", "db", "docker"]);
    expect(layout.docks.bottom.panels).toEqual(["k8s", "ci", "scenarios", "fwd"]);
    expect(stored().docks.left.panels).toEqual(["servers", "db", "docker"]);
  });

  it("does not replace the value when a move changes nothing", () => {
    const before = layout.docks;
    movePanel("servers", "left", 0);
    expect(layout.docks).toBe(before);
  });

  it("reveals a panel: its dock opens on it", () => {
    revealPanel("ai");
    expect(layout.docks.right.active).toBe("ai");
    expect(layout.docks.right.collapsed).toBe(false);
  });

  it("activates a tab without opening a collapsed dock", () => {
    activatePanel("right", "git");
    expect(layout.docks.right.active).toBe("git");
    expect(layout.docks.right.collapsed).toBe(true);
    // A panel that is not in that dock is ignored.
    activatePanel("right", "docker");
    expect(layout.docks.right.active).toBe("git");
  });

  it("toggles and clamps", () => {
    toggleDock("bottom");
    expect(layout.docks.bottom.collapsed).toBe(false);
    toggleDock("bottom");
    expect(layout.docks.bottom.collapsed).toBe(true);
    setDockSize("right", 99999);
    expect(layout.docks.right.size).toBe(DOCK_BOUNDS.right.max);
    setDockSize("left", 1);
    expect(layout.docks.left.size).toBe(DOCK_BOUNDS.left.min);
  });

  it("resets to the default arrangement", () => {
    movePanel("ai", "bottom");
    setDockSize("left", 400);
    resetLayout();
    expect(layout.docks).toEqual(defaultDocks());
  });
});

describe("hidden panels", () => {
  it("hides and brings back a panel through the settings", () => {
    expect(isPanelHidden("docker")).toBe(false);
    setPanelHidden("docker", true);
    expect(settings.hiddenPanels).toEqual(["docker"]);
    expect(isPanelHidden("docker")).toBe(true);
    setPanelHidden("docker", false);
    expect(settings.hiddenPanels).toEqual([]);
  });

  it("does not hide the server tree", () => {
    setPanelHidden("servers", true);
    expect(settings.hiddenPanels).toEqual([]);
    expect(isPanelHidden("servers")).toBe(false);
  });

  it("leaves the layout alone — the panel keeps its dock and its place", () => {
    const before = layout.docks;
    setPanelHidden("git", true);
    expect(layout.docks).toBe(before);
    expect(layout.docks.right.panels).toEqual(["files", "git", "ai"]);
  });

  it("does not replace the list when nothing changes", () => {
    setPanelHidden("git", true);
    const list = settings.hiddenPanels;
    setPanelHidden("git", true);
    expect(settings.hiddenPanels).toBe(list);
  });

  it("does not reveal a hidden panel — an indicator must not undo the setting", () => {
    setPanelHidden("ai", true);
    revealPanel("ai");
    expect(layout.docks.right.collapsed).toBe(true);
    expect(layout.docks.right.active).toBe("files");
    setPanelHidden("ai", false);
    revealPanel("ai");
    expect(layout.docks.right.collapsed).toBe(false);
    expect(layout.docks.right.active).toBe("ai");
  });
});

describe("resetPanelLayout", () => {
  it("puts back the docks and the column widths, and leaves hidden panels hidden", () => {
    movePanel("docker", "left");
    setColumnWidth("docker.image", 500);
    setPanelHidden("k8s", true);
    resetPanelLayout();
    expect(layout.docks).toEqual(defaultDocks());
    expect(columnWidth("docker.image")).toBe(LIST_COLUMNS["docker.image"]);
    // Which panels are shown is a setting, not a layout.
    expect(settings.hiddenPanels).toEqual(["k8s"]);
  });
});

describe("temporary dock display", () => {
  it("cycles without changing or persisting over a mixed, custom arrangement", () => {
    movePanel("git", "left");
    setDockSize("left", 310);
    setDockSize("right", 420);
    setDockSize("bottom", 270);
    setDockCollapsed("right", false);
    setDockCollapsed("bottom", true);
    setPanelHidden("ai", true);
    flushSync();
    const original = JSON.stringify(layout.docks);
    const saved = stored();
    const value = layout.docks;
    for (const mode of ["collapsed", "hidden"] as const) {
      cycleDockDisplay();
      flushSync();
      expect(dockDisplay.mode).toBe(mode);
      for (const side of ["left", "right", "bottom"] as const) {
        expect(displayedDocks()[side].collapsed).toBe(true);
        expect(displayedDocks()[side].active).toBe(layout.docks[side].active);
        expect(displayedDocks()[side].size).toBe(layout.docks[side].size);
      }
      expect(JSON.stringify(layout.docks)).toBe(original);
      expect(stored()).toEqual(saved);
    }
    cycleDockDisplay();
    flushSync();
    expect(dockDisplay.mode).toBe("normal");
    expect(displayedDocks()).toBe(value);
    expect(JSON.stringify(layout.docks)).toBe(original);
    expect(stored()).toEqual(saved);
    expect(settings.hiddenPanels).toEqual(["ai"]);
  });

  it("explicitly revealing a panel exits the mode even if it was already open in the saved layout", () => {
    setDockCollapsed("right", false);
    cycleDockDisplay();
    cycleDockDisplay();
    revealPanel("files");
    expect(dockDisplay.mode).toBe("normal");
    expect(displayedDocks().right.collapsed).toBe(false);
  });

  it("a reveal of a panel hidden in settings does not exit the mode", () => {
    setPanelHidden("ai", true);
    cycleDockDisplay();
    revealPanel("ai");
    expect(dockDisplay.mode).toBe("collapsed");
  });

  it("a dock toggle uses what is on screen rather than the saved collapse flag", () => {
    setDockCollapsed("bottom", false);
    cycleDockDisplay();
    toggleDock("bottom");
    expect(dockDisplay.mode).toBe("normal");
    expect(layout.docks.bottom.collapsed).toBe(false);
  });

  it("moving a panel and resetting the layout leave the temporary mode", () => {
    cycleDockDisplay();
    movePanel("docker", "right");
    expect(dockDisplay.mode).toBe("normal");
    expect(layout.docks.right.active).toBe("docker");
    cycleDockDisplay();
    cycleDockDisplay();
    resetPanelLayout();
    expect(dockDisplay.mode).toBe("normal");
    expect(displayedDocks()).toEqual(defaultDocks());
  });
});
