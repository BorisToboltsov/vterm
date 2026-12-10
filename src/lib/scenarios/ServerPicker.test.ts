import { fireEvent, render, screen, within } from "@testing-library/svelte";
import { describe, expect, it } from "vitest";

// The recipe card's server picker (ADR 0091): a dot says whether a session is
// open or will be opened for the run; a folder row collapses its group; prod
// is a chip; a picked row stands out.

import type { ServerProfile } from "../types";
import ServerPicker from "./ServerPicker.svelte";

const server = (id: string, group: string, prod = false): ServerProfile => ({
  id,
  alias: id,
  host: `${id}.lan`,
  port: 22,
  username: "deploy",
  authMethod: "key",
  keyPath: null,
  hasSavedPassword: false,
  hasSavedSudo: false,
  logins: [],
  defaultLogin: "",
  askLogin: false,
  databases: [],
  group,
  tags: [],
  prod,
  autoRecord: false,
  noAi: false,
  chatPromptId: null,
  execMode: null,
  proxy: null,
  notes: "",
  icon: "",
  iconColor: "",
});

const servers = [server("web-1", "web"), server("web-2", "web", true), server("db-1", "")];

describe("ServerPicker", () => {
  it("a dot tells an open session from one the run will open", () => {
    render(ServerPicker, { props: { servers, selected: [], connected: new Set(["web-1"]) } });
    const rows = screen.getAllByTestId("target-row");
    expect(rows).toHaveLength(3);
    const dot = (i: number) => rows[i].querySelector("span.rounded-full")!;
    expect(dot(0).className).toContain("bg-ok");
    expect(dot(1).className).toContain("border-muted");
    // The meaning travels with the dot as a tooltip, not a title.
    expect(dot(0)).not.toHaveAttribute("title");
  });

  it("a folder row collapses its group; picking keeps working", async () => {
    render(ServerPicker, { props: { servers, selected: [], connected: new Set<string>() } });
    expect(screen.getAllByTestId("target-row").length).toBe(3);
    await fireEvent.click(screen.getByTestId("picker-folder"));
    expect(screen.getAllByTestId("target-row").length).toBe(1);
    const lone = screen.getAllByTestId("target-row")[0];
    await fireEvent.click(within(lone).getByRole("checkbox"));
    expect(lone.className).toContain("bg-accent/10");
  });

  it("prod is a chip, a picked row stands out", async () => {
    render(ServerPicker, { props: { servers, selected: [], connected: new Set<string>() } });
    const prodRow = screen.getAllByTestId("target-row").find((r) => r.textContent?.includes("prod"))!;
    expect(prodRow.textContent).toContain("web-2");
    await fireEvent.click(within(prodRow).getByRole("checkbox"));
    expect(prodRow.className).toContain("bg-accent/10");
  });
});
