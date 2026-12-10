import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/svelte";
import { beforeEach, describe, expect, it, vi } from "vitest";

// "New Ansible project" (ADR 0071, 0095): a folder name, servers of the
// catalog, the place — the library's own folder by default, no tab needed, or
// the folder of the tab — the project written there and opened.

const env = vi.hoisted(() => ({
  writes: [] as { path: string; text: string }[],
  dirs: [] as string[],
  localWrites: [] as { path: string; text: string }[],
  localDirs: [] as string[],
  fail: false,
}));

vi.mock("../api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api")>()),
  recipesScan: vi.fn(async () => ({ dir: "/data/scripts", projectsDir: "/data/projects", files: [], folders: [], unreadable: [], skipped: 0 })),
  recipeSave: vi.fn(async () => ""),
  sftpMkdir: vi.fn(async (_s: string, p: string) => {
    if (env.fail) throw new Error("dest-exists: a file or folder with that name already exists");
    env.dirs.push(p);
  }),
  sftpWriteText: vi.fn(async (_s: string, path: string, text: string) => void env.writes.push({ path, text })),
  localMkdir: vi.fn(async (p: string) => {
    env.localDirs.push(p);
  }),
  writeLocalText: vi.fn(async (path: string, text: string) => void env.localWrites.push({ path, text })),
}));

import { settings } from "../settings/settings.svelte";
import { loadLibrary } from "../stores/scenarios.svelte";
import type { ServerProfile } from "../types";
import NewProjectDialog from "./NewProjectDialog.svelte";
import { isPinned } from "./bookmarks";

const web: ServerProfile = {
  id: "w",
  alias: "web 1",
  host: "10.0.0.1",
  port: 2222,
  username: "deploy",
  authMethod: "password",
  keyPath: null,
  hasSavedPassword: true,
  hasSavedSudo: false,
  logins: [],
  defaultLogin: "",
  askLogin: false,
  databases: [],
  group: "web",
  tags: [],
  prod: false,
  autoRecord: false,
  noAi: false,
  chatPromptId: null,
  execMode: null,
  proxy: null,
  notes: "",
  icon: "",
  iconColor: "",
};

const tab = { sessionId: "s1", local: false, parent: "/home/u", where: "web-1:/home/u" };

beforeEach(() => {
  cleanup();
  settings.scenarioProjects = [];
  env.writes = [];
  env.dirs = [];
  env.localWrites = [];
  env.localDirs = [];
  env.fail = false;
});

function show(withTab = true) {
  const oncreate = vi.fn();
  render(NewProjectDialog, {
    props: { open: true, tab: withTab ? tab : null, servers: [web], onclose: vi.fn(), oncreate },
  });
  return oncreate;
}

describe("a new Ansible project", () => {
  it("is written with an inventory of the servers picked into the tab's folder, and opened", async () => {
    const oncreate = show();
    const dialog = screen.getByTestId("new-project-dialog");
    // The library is the choice already made; the tab's folder is the other one.
    await fireEvent.click(within(dialog).getByTestId("new-project-place-tab").querySelector("input")!);
    await fireEvent.input(within(dialog).getByLabelText("Folder"), { target: { value: "" } });
    await fireEvent.click(within(dialog).getByRole("button", { name: "Create" }));
    expect(within(dialog).getByRole("alert")).toHaveTextContent("Enter a folder name");
    await fireEvent.input(within(dialog).getByLabelText("Folder"), { target: { value: "infra" } });
    // The folder of the catalog toggles its servers at once.
    await fireEvent.click(within(dialog).getByRole("button", { name: /web/ }));
    await fireEvent.click(within(dialog).getByRole("button", { name: "Create" }));
    await waitFor(() => expect(oncreate).toHaveBeenCalledWith("/home/u/infra"));
    const inv = env.writes.find((w) => w.path === "/home/u/infra/inventory/vterm.yml")!;
    expect(inv.text).toContain('ansible_host: "10.0.0.1"');
    expect(inv.text).toContain("ansible_port: 2222");
    expect(inv.text).not.toMatch(/password/i);
  });

  it("is made in the library by default — no tab needed — and pinned there", async () => {
    await loadLibrary();
    const oncreate = show(false);
    const dialog = screen.getByTestId("new-project-dialog");
    // No tab to make it in: the library is the only place offered.
    expect(within(dialog).getByTestId("new-project-place-library")).toBeInTheDocument();
    expect(within(dialog).queryByTestId("new-project-place-tab")).toBeNull();
    await fireEvent.input(within(dialog).getByLabelText("Folder"), { target: { value: "infra" } });
    await fireEvent.click(within(dialog).getByRole("button", { name: /web/ }));
    await fireEvent.click(within(dialog).getByRole("button", { name: "Create" }));
    await waitFor(() => expect(oncreate).toHaveBeenCalledWith("/data/projects/infra"));
    expect(env.localWrites.some((w) => w.path === "/data/projects/infra/site.yml")).toBe(true);
    expect(isPinned(settings.scenarioProjects, { kind: "ansible", root: "/data/projects/infra", serverId: null })).toBe(true);
  });

  it("says why it was not made", async () => {
    env.fail = true;
    const oncreate = show();
    const dialog = screen.getByTestId("new-project-dialog");
    await fireEvent.click(within(dialog).getByTestId("new-project-place-tab").querySelector("input")!);
    await fireEvent.click(within(dialog).getByRole("button", { name: "Create" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("The project was not made: Error: dest-exists");
    expect(oncreate).not.toHaveBeenCalled();
  });
});
