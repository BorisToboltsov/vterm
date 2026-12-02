import { render, screen } from "@testing-library/svelte";
import userEvent from "@testing-library/user-event";
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { resetSettings, settings } from "../settings/settings.svelte";
import { dockDisplay, layout, resetLayout } from "../stores/layout.svelte";
import { forgetMetrics } from "../stores/metricsfeed.svelte";
import WorkspaceFooter from "./WorkspaceFooter.svelte";

const fetchMetrics = vi.fn();
vi.mock("../api", () => ({ fetchMetrics: (...a: unknown[]) => fetchMetrics(...a), sftpCancel: vi.fn() }));

beforeEach(() => {
  resetSettings();
  resetLayout();
  fetchMetrics.mockReset();
  fetchMetrics.mockImplementation(() => new Promise(() => {}));
});
afterEach(() => forgetMetrics("footer-session"));

describe("workspace footer", () => {
  it("cycles through all three modes without a session and preserves metrics density", async () => {
    settings.statusBarExpanded = false;
    render(WorkspaceFooter);
    const original = JSON.stringify(layout.docks);
    await userEvent.click(screen.getByRole("button", { name: "Collapse all panels" }));
    expect(dockDisplay.mode).toBe("collapsed");
    await userEvent.click(screen.getByRole("button", { name: "Hide panel rails" }));
    expect(dockDisplay.mode).toBe("hidden");
    await userEvent.click(screen.getByRole("button", { name: "Restore panel layout" }));
    expect(dockDisplay.mode).toBe("normal");
    expect(JSON.stringify(layout.docks)).toBe(original);
    expect(settings.statusBarExpanded).toBe(false);
    expect(fetchMetrics).not.toHaveBeenCalled();
  });

  it("keeps the return action when the status bar is disabled, without starting metrics", async () => {
    settings.showStatusBar = false;
    render(WorkspaceFooter, { sessionId: "footer-session" });
    const toggle = screen.getByTestId("dock-display-toggle");
    await userEvent.click(toggle);
    await userEvent.click(toggle);
    expect(screen.queryByTestId("statusbar")).toBeNull();
    expect(fetchMetrics).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "Restore panel layout" }));
    expect(dockDisplay.mode).toBe("normal");
  });

  it("works while metrics load and after the active connection disappears", async () => {
    const { rerender } = render(WorkspaceFooter, { sessionId: "footer-session" });
    expect(screen.getByTestId("bar-loading")).toBeInTheDocument();
    const toggle = screen.getByTestId("dock-display-toggle");
    await userEvent.click(toggle);
    await userEvent.click(toggle);
    await rerender({ sessionId: null });
    expect(screen.queryByTestId("statusbar")).toBeNull();
    expect(screen.getByTestId("dock-display-toggle")).toBe(toggle);
    await userEvent.click(toggle);
    expect(dockDisplay.mode).toBe("normal");
  });

  it("works when metrics fail before their first reading", async () => {
    fetchMetrics.mockRejectedValue(new Error("unavailable"));
    render(WorkspaceFooter, { sessionId: "footer-session" });
    await screen.findByText("Metrics unavailable");
    await userEvent.click(screen.getByRole("button", { name: "Collapse all panels" }));
    expect(dockDisplay.mode).toBe("collapsed");
  });
});
