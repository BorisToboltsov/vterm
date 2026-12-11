import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The Scenarios panel (ADR 0071, 0072, 0091): one list — the folders the user
// made, the projects pinned or found (an Ansible one opening into its
// playbooks), «Mine» with the shipped recipes and playbooks written into it,
// the folders the user added — a recipe picked, checked and run on servers of
// the catalog, prod asked about; a playbook sent to where it runs; a
// project's playbook run the project's way; the runs view; moving things into
// the folders of the list, which changes only the settings.

const env = vi.hoisted(() => ({
  runs: [] as { sid: string; mode: string }[],
  saved: [] as string[],
  deleted: [] as string[],
  imported: [] as string[],
  deletedProjects: [] as string[],
  folder: null as string | null,
  runsHistory: [] as unknown[],
  listing: [] as { name: string; isDir: boolean }[],
  mine: [] as { name: string; text: string }[],
}));

vi.mock("../api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api")>()),
  recipesScan: vi.fn(async (sources: string[]) => ({
    dir: "/data/scripts",
    projectsDir: "/data/projects",
    files: [
      ...env.mine.map((f) => ({ path: `/data/scripts/${f.name}`, dir: "/data/scripts", name: f.name, text: f.text, modified: 0 })),
      ...(sources.includes("/repo") ? [{ path: "/repo/plain.sh", dir: "/repo", name: "plain.sh", text: "echo hi\n", modified: 0 }] : []),
    ],
    folders: sources.includes("/repo")
      ? [
          { path: "/repo", source: "/repo", entries: [{ name: "plain.sh", isDir: false }] },
          { path: "/repo/tf", source: "/repo", entries: [{ name: "main.tf", isDir: false }] },
        ]
      : [],
    unreadable: ["/gone"],
    skipped: 0,
  })),
  projectImport: vi.fn(async (src: string) => {
    env.imported.push(src);
    return { root: "/data/projects/infra", files: 3, skippedDirs: 1, skippedFiles: 0 };
  }),
  projectDelete: vi.fn(async (root: string) => {
    env.deletedProjects.push(root);
  }),
  recipeRun: vi.fn(async (sid: string, r: { mode: string }) => {
    env.runs.push({ sid, mode: r.mode });
    return r.mode === "check" ? { stdout: "would change\n", stderr: "", exitCode: 1 } : { stdout: "done\n", stderr: "", exitCode: 0 };
  }),
  recipeSave: vi.fn(async (name: string, text: string, replace: boolean) => {
    env.saved.push(name);
    env.mine = (replace ? env.mine.filter((f) => f.name !== name) : env.mine).concat([{ name, text }]);
    return `/data/scripts/${name}`;
  }),
  recipeDelete: vi.fn(async (path: string) => {
    env.deleted.push(path);
    env.mine = env.mine.filter((f) => `/data/scripts/${f.name}` !== path);
  }),
  scenarioRunsLoad: vi.fn(async () => env.runsHistory as never[]),
  scenarioRunsSave: vi.fn(async (_runs: never[]) => {}),
  pickRecipeFolder: vi.fn(async () => env.folder),
  connectionFiles: vi.fn(() => ({ list: async () => env.listing.map((e) => ({ ...e, path: e.name })), read: async () => "" })),
  hostOs: vi.fn(async () => "macos"),
  readLocalText: vi.fn(async (path: string) => {
    // «Mine» is the mock's disk, read as the backend hands text: LF only, the file's own endings apart.
    const raw = env.mine.find((f) => `/data/scripts/${f.name}` === path)?.text;
    if (raw === undefined) throw new Error(`no ${path}`);
    return { content: raw.replace(/\r\n/g, "\n"), encoding: "utf-8", eol: raw.includes("\r\n") ? "crlf" : "lf", sha256: "" };
  }),
}));

import { resolve, type MessageKey } from "../i18n";
import { settings } from "../settings/settings.svelte";
import type { ServerProfile } from "../types";
import ScenariosPanel from "./ScenariosPanel.svelte";
import { clearRecipeRuns, libraryFileSaved } from "../stores/scenarios.svelte";
import { shippedIn, SHIPPED_FILES, textHash } from "./recipelib";

const en = (k: string) => resolve("en", k as MessageKey);
const shipped = (f: string) => ({ name: f, text: shippedIn(f, en) });

const server = (id: string, prod = false): ServerProfile => ({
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
  group: "web",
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

const servers = [server("web-1"), server("db-1", true)];

/** A narrow panel hides the list behind the card: this leaves the card. */
async function backToList() {
  await fireEvent.click(within(await screen.findByTestId("recipe-form")).getByRole("button", { name: "Back to the list" }));
}

/** jsdom has no `elementFromPoint`; the drag's drop target comes from it. */
const pointAt = (el: HTMLElement) => {
  const was = Object.getOwnPropertyDescriptor(Document.prototype, "elementFromPoint");
  Object.defineProperty(document, "elementFromPoint", { value: () => el, configurable: true });
  return {
    restore: () => {
      if (was) Object.defineProperty(Document.prototype, "elementFromPoint", was);
      delete (document as Partial<Document>).elementFromPoint;
    },
  };
};

function show(props: Record<string, unknown> = {}) {
  const ensure = vi.fn(async (id: string) => `s-${id}`);
  const onEditRecipe = vi.fn();
  const onOpenProject = vi.fn();
  const onRunPlaybook = vi.fn();
  const onRunProjectPlaybook = vi.fn();
  const onAsk = vi.fn();
  render(ScenariosPanel, {
    props: {
      visible: true,
      servers,
      connected: new Set(["web-1"]),
      ensureSession: ensure,
      onEditRecipe,
      onOpenProject,
      onRunPlaybook,
      onRunProjectPlaybook,
      onAsk,
      ...props,
    },
  });
  return { ensure, onEditRecipe, onOpenProject, onRunPlaybook, onRunProjectPlaybook, onAsk };
}

// The shared store outlives a panel: unmount it, or the next test reads two.
afterEach(cleanup);

beforeEach(() => {
  env.runs.length = 0;
  env.saved.length = 0;
  env.deleted.length = 0;
  env.imported.length = 0;
  env.deletedProjects.length = 0;
  env.folder = null;
  env.runsHistory = [];
  env.listing = [{ name: "site.yml", isDir: false }, { name: "deploy.yml", isDir: false }];
  env.mine = [
    { name: "mine.sh", text: "# vterm:\n#   name: Greet\n#   check: true\n#   params:\n#     WHO: { label: Who, required: true }\n" },
    shipped("install-docker.sh"),
    shipped("install-docker.yml"),
  ];
  // Written before: the shipped files the folder does not hold were deleted by the user.
  settings.scenarioSeeded = Object.fromEntries(SHIPPED_FILES.map((f) => [f, { hash: textHash(shippedIn(f, en)), lang: "en" }]));
  settings.playbookNode = null;
  settings.scenarioValues = {};
  settings.scenarioTargets = {};
  settings.scenarioElevation = {};
  settings.scenarioSchedules = [];
  settings.quickRecipes = {};
  settings.scenarioFolders = [{ id: "ops", name: "Ops", parent: null }];
  settings.scenarioMembers = { "item:/data/scripts/mine.sh": "ops" };
  clearRecipeRuns();
  settings.scenarioSources = ["/repo"];
  settings.scenarioProjects = [
    { kind: "ansible", root: "/srv/infra/ansible", serverId: "web-1" },
    { kind: "ansible", root: "/home/proj", serverId: null },
  ];
});

describe("Scenarios panel", () => {
  it("one list: the user's folder, projects — an Ansible one with its playbooks — recipes and playbooks; no «Built-in»; names what it could not read", async () => {
    show();
    await screen.findByText("Greet");
    // Greet is filed into the folder «Ops»; the folder counts it.
    expect(screen.getByTestId("folder-row").textContent).toContain("Ops");
    expect(screen.getByTestId("folder-row").textContent).toContain("1");
    // Projects: the pinned ones first (alphabetical), then the found one.
    const projects = screen.getAllByTestId("project-row").map((r) => r.textContent);
    expect(projects).toHaveLength(3);
    expect(projects[0]).toContain("ansible");
    expect(projects[1]).toContain("proj");
    expect(projects[2]).toContain("Terraform");
    // A project on a server with no session says so instead of its playbooks.
    expect(screen.getByTestId("project-unreachable").textContent).toContain("Connect to the server");
    // The local project's playbooks are read and stand under it.
    expect(screen.getAllByTestId("project-playbook-row").map((r) => r.textContent?.trim())).toEqual(["deploy.yml", "site.yml"]);
    expect(screen.getAllByTestId("recipe-row").length).toBeGreaterThanOrEqual(3);
    expect(screen.getByTestId("playbook-row")).toBeInTheDocument();
    expect(screen.getByText("no header")).toBeInTheDocument();
    expect(screen.getByText("Not read: /gone")).toBeInTheDocument();
    expect(screen.queryByText("Built-in")).toBeNull();
    expect(env.saved).toEqual([]);
  });

  it("with nothing anywhere, the list says what «+» is for", async () => {
    settings.scenarioSources = [];
    settings.scenarioProjects = [];
    settings.scenarioFolders = [];
    settings.scenarioMembers = {};
    env.mine = [];
    env.listing = [];
    show();
    expect(await screen.findByTestId("scenarios-empty")).toHaveTextContent("Nothing here yet");
  });

  it("the filter flattens the list to what matches", async () => {
    show();
    await screen.findByText("Greet");
    await fireEvent.input(screen.getByTestId("scenarios-filter"), { target: { value: "docker" } });
    expect(screen.queryByTestId("folder-row")).toBeNull();
    expect(screen.queryByText("Greet")).toBeNull();
    expect(screen.getAllByTestId("recipe-row").filter((r) => r.textContent?.includes("Install Docker"))).toHaveLength(1);
    expect(screen.getByTestId("playbook-row")).toBeInTheDocument();
    expect(screen.getByTestId("scenarios-filter-count")).toHaveTextContent("2");
  });

  it("a recipe is checked and run from one bar under the title; prod is asked about first", async () => {
    show();
    await screen.findByText("Greet");
    await fireEvent.click(screen.getAllByTestId("recipe-row").find((r) => r.textContent?.includes("Install Docker"))!);
    const detail = await screen.findByTestId("recipe-form");
    const bar = within(detail).getByTestId("run-bar");
    // One button names the mode; with nothing picked it is off.
    const run = within(bar).getByTestId("recipe-run");
    expect(run).toBeDisabled();
    expect(run.textContent).toContain("Check on 0");
    const rows = within(detail).getAllByTestId("target-row");
    await fireEvent.click(within(rows[0]).getByRole("checkbox"));
    await fireEvent.click(within(rows[1]).getByRole("checkbox"));
    // «Check» runs without a question, and no prod warning stands under it.
    await fireEvent.click(within(bar).getByTestId("recipe-run"));
    await waitFor(() => expect(env.runs).toHaveLength(2));
    expect(env.runs.every((r) => r.mode === "check")).toBe(true);
    expect(within(detail).queryByTestId("prod-picked")).toBeNull();
    // «Run» warns about prod under the bar and asks first.
    await fireEvent.click(within(bar).getByRole("radio", { name: "Run" }));
    expect(within(bar).getByTestId("recipe-run").textContent).toContain("Run on 2");
    expect(within(detail).getByTestId("prod-picked")).toBeInTheDocument();
    await fireEvent.click(within(bar).getByTestId("recipe-run"));
    expect(await screen.findByText("Run «Install Docker» on prod?")).toBeInTheDocument();
    await fireEvent.click(screen.getAllByRole("button", { name: "Run" }).at(-1)!);
    await waitFor(() => expect(env.runs.filter((r) => r.mode === "apply")).toHaveLength(2));
  });

  it("asks for a required value before a run — a sudo password it does not demand", async () => {
    show();
    await fireEvent.click(await screen.findByText("Greet"));
    const detail = await screen.findByTestId("recipe-form");
    await fireEvent.click(within(within(detail).getAllByTestId("target-row")[0]).getByRole("checkbox"));
    await fireEvent.click(within(detail).getByTestId("recipe-run"));
    expect(within(detail).getByRole("alert")).toHaveTextContent("«Who» is needed");
    await fireEvent.input(within(detail).getByLabelText(/Who/), { target: { value: "me" } });
    await fireEvent.change(within(detail).getByTestId("run-as"), { target: { value: "sudoPassword" } });
    // Empty: each server's saved sudo password, or its login's (ADR 0073).
    expect(within(detail).getByPlaceholderText(/Leave empty/)).toBeInTheDocument();
    await fireEvent.click(within(detail).getByTestId("recipe-run"));
    expect(within(detail).queryByRole("alert")).toBeNull();
  });

  it("every recipe of «Mine» is edited and deleted, the shipped ones too; a folder's is copied into «Mine»", async () => {
    const { onEditRecipe } = show();
    await screen.findByText("Greet");
    await fireEvent.click(screen.getAllByTestId("recipe-row").find((r) => r.textContent?.includes("Install Docker"))!);
    const detail = await screen.findByTestId("recipe-form");
    expect(within(detail).queryByRole("button", { name: "Copy into «Mine»" })).toBeNull();
    await fireEvent.click(within(detail).getByRole("button", { name: "Open in the editor" }));
    expect(onEditRecipe).toHaveBeenCalledWith("/data/scripts/install-docker.sh");
    await fireEvent.click(within(detail).getByRole("button", { name: "Delete" }));
    expect(await screen.findByText("Delete install-docker.sh?")).toBeInTheDocument();
    await fireEvent.click(screen.getAllByRole("button", { name: "Delete" }).at(-1)!);
    await waitFor(() => expect(env.deleted).toEqual(["/data/scripts/install-docker.sh"]));
    // A folder's recipe: copied into «Mine» from its menu, never deleted.
    const plain = (await screen.findAllByTestId("recipe-row")).find((r) => r.textContent?.includes("plain.sh"))!;
    await fireEvent.contextMenu(plain);
    await fireEvent.click(await screen.findByRole("menuitem", { name: "Copy into «Mine»" }));
    await waitFor(() => expect(env.saved).toEqual(["plain.sh"]));
  });

  it("the description form rewrites the header of «Mine» alone; a source's is the editor's; a recipe without a header can be given one", async () => {
    const { onEditRecipe } = show();
    env.mine.push({ name: "bare.sh", text: "#!/bin/sh\necho hi\n" });
    await screen.findByText("Greet");
    await fireEvent.click(await screen.findByText("Greet"));
    let detail = await screen.findByTestId("recipe-form");
    // The pencil at «Parameters» opens the form for a recipe of «Mine».
    await fireEvent.click(within(detail).getByTestId("edit-params"));
    const form = await screen.findByTestId("header-form");
    await fireEvent.input(within(form).getByLabelText("Description"), { target: { value: "Says hello" } });
    await fireEvent.click(within(form).getByTestId("header-save"));
    await waitFor(() => expect(env.saved).toContain("mine.sh"));
    const written = env.mine.find((f) => f.name === "mine.sh")!.text;
    expect(written).toContain("#   description: Says hello");
    expect(written).toContain("#     WHO: { label: Who, required: true }");
    // The file without a header offers to be given one; the body stays as it was.
    await fireEvent.click(within(await screen.findByTestId("recipe-form")).getByRole("button", { name: "Back to the list" }));
    await fireEvent.click(await screen.findByText("bare.sh"));
    detail = await screen.findByTestId("recipe-form");
    await fireEvent.click(within(detail).getByTestId("add-header"));
    const bare = await screen.findByTestId("header-form");
    expect((bare.querySelector("#hf-name") as HTMLInputElement).value).toBe("bare");
    await fireEvent.click(within(bare).getByTestId("header-save"));
    await waitFor(() => expect(env.mine.find((f) => f.name === "bare.sh")!.text).toBe("#!/bin/sh\n# vterm:\n#   name: bare\necho hi\n"));
    // A recipe of a source folder: the pencil is the editor's — vterm does not write there.
    await fireEvent.click(within(await screen.findByTestId("recipe-form")).getByRole("button", { name: "Back to the list" }));
    await fireEvent.click(await screen.findByText("plain.sh"));
    detail = await screen.findByTestId("recipe-form");
    await fireEvent.click(within(detail).getByTestId("add-header"));
    expect(onEditRecipe).toHaveBeenCalledWith("/repo/plain.sh");
    expect(screen.queryByTestId("header-form")).toBeNull();
  });

  it("the description form opens from the file as it stands: a parameter removed in the editor is not the form's to show", async () => {
    show();
    await screen.findByText("Greet");
    await fireEvent.click(await screen.findByText("Greet"));
    // A parameter added in the form…
    await fireEvent.click(within(await screen.findByTestId("recipe-form")).getByTestId("edit-params"));
    let form = await screen.findByTestId("header-form");
    await fireEvent.click(within(form).getByTestId("params-add"));
    await fireEvent.input(within(form).getAllByLabelText("Variable")[1], { target: { value: "PORT" } });
    await fireEvent.input(within(form).getAllByLabelText("Label")[1], { target: { value: "Port" } });
    await fireEvent.click(within(form).getByTestId("header-save"));
    await waitFor(() => expect(env.mine.find((f) => f.name === "mine.sh")!.text).toContain("#     PORT:"));
    // …and removed by hand in the editor, which saved over the file. The form opens from the file as it stands.
    env.mine = env.mine.map((f) => (f.name === "mine.sh" ? { name: f.name, text: f.text.replace(/^#     PORT:.*\n/m, "") } : f));
    await fireEvent.click(within(await screen.findByTestId("recipe-form")).getByRole("button", { name: "Back to the list" }));
    await fireEvent.contextMenu((await screen.findAllByTestId("recipe-row")).find((r) => r.textContent?.includes("Greet"))!);
    await fireEvent.click(await screen.findByRole("menuitem", { name: "Edit description…" }));
    form = await screen.findByTestId("header-form");
    expect(within(form).getAllByLabelText("Variable").map((el) => (el as HTMLInputElement).value)).toEqual(["WHO"]);
  });

  it("the card follows the editor: after its save the title, «Code» and the parameters are the file's — a parameter gained starts from its default, a lost one goes, what was typed stays", async () => {
    show();
    await screen.findByText("Greet");
    await fireEvent.click(await screen.findByText("Greet"));
    const card = () => screen.getByTestId("recipe-form");
    await fireEvent.input(within(card()).getByLabelText(/Who/), { target: { value: "me" } });
    // The editor saved over the file: the name and the body are other, a parameter is gone, one is added.
    env.mine = env.mine.map((f) =>
      f.name === "mine.sh" ? { name: f.name, text: "# vterm:\n#   name: Hello\n#   check: true\n#   params:\n#     PORT: { label: Port, default: 8080 }\necho hi\n" } : f,
    );
    await libraryFileSaved("/data/scripts/mine.sh");
    await waitFor(() => expect(within(card()).getByTestId("detail-title")).toHaveTextContent("Hello"));
    expect(within(card()).queryByLabelText(/Who/)).toBeNull();
    expect((within(card()).getByLabelText("Port") as HTMLInputElement).value).toBe("8080");
    await fireEvent.click(within(card()).getByRole("tab", { name: "Code" }));
    expect(within(card()).getByTestId("recipe-code")).toHaveTextContent("echo hi");
    // Another file of the library saved over: what was typed here is not touched.
    await fireEvent.click(within(card()).getByRole("tab", { name: "Run" }));
    await fireEvent.input(within(card()).getByLabelText("Port"), { target: { value: "9999" } });
    await libraryFileSaved("/data/scripts/install-docker.yml");
    expect((within(card()).getByLabelText("Port") as HTMLInputElement).value).toBe("9999");
  });

  it("a playbook goes to where it runs: this computer, or the server picked, which is remembered", async () => {
    const { onRunPlaybook, onEditRecipe } = show();
    await screen.findByText("Greet");
    await fireEvent.click(screen.getByTestId("playbook-row"));
    const detail = await screen.findByTestId("recipe-form");
    expect(within(detail).getByText("Plays")).toBeInTheDocument();
    expect(within(detail).getByText("as root (become)")).toBeInTheDocument();
    await fireEvent.click(within(detail).getByTestId("playbook-run"));
    expect(onRunPlaybook).toHaveBeenCalledWith("/data/scripts/install-docker.yml", null, "run");
    await fireEvent.click(within(detail).getByRole("radio", { name: "Check" }));
    await fireEvent.click(within(detail).getByTestId("playbook-run"));
    expect(onRunPlaybook).toHaveBeenLastCalledWith("/data/scripts/install-docker.yml", null, "check");
    await fireEvent.change(within(detail).getByTestId("playbook-node"), { target: { value: "web-1" } });
    expect(settings.playbookNode).toBe("web-1");
    expect(within(detail).getByText(/copied into a temporary folder/)).toBeInTheDocument();
    await fireEvent.click(within(detail).getByRole("button", { name: "Open in the editor" }));
    expect(onEditRecipe).toHaveBeenCalledWith("/data/scripts/install-docker.yml");
  });

  it("a project's playbook runs the project's way; the project opens; a found one stays when unpinned, a pinned one goes", async () => {
    const { onRunProjectPlaybook, onOpenProject } = show();
    await screen.findByText("proj");
    await fireEvent.click(screen.getByText("proj"));
    const card = await screen.findByTestId("project-card");
    expect(within(card).getByText("Playbooks of the project")).toBeInTheDocument();
    await fireEvent.click(within(within(card).getAllByTestId("project-playbook")[1]).getByRole("button", { name: "Run site.yml" }));
    expect(onRunProjectPlaybook).toHaveBeenCalledWith({ kind: "ansible", root: "/home/proj", serverId: null }, "site.yml");
    expect(env.runs).toEqual([]);
    await fireEvent.click(within(card).getByRole("button", { name: "Open the project" }));
    expect(onOpenProject).toHaveBeenCalledWith({ kind: "ansible", root: "/home/proj", serverId: null });
    // The found Terraform project can be pinned — and unpinned again without leaving the list.
    await backToList();
    await fireEvent.click(screen.getByText("tf"));
    const tf = await screen.findByTestId("project-card");
    await fireEvent.click(within(tf).getByRole("button", { name: "Pin to the Scenarios panel" }));
    await backToList();
    expect(settings.scenarioProjects).toEqual([
      { kind: "ansible", root: "/srv/infra/ansible", serverId: "web-1" },
      { kind: "ansible", root: "/home/proj", serverId: null },
      { kind: "terraform", root: "/repo/tf", serverId: null },
    ]);
    expect(screen.getByText("tf")).toBeInTheDocument();
    await fireEvent.click(screen.getByText("tf"));
    const tfAgain = await screen.findByTestId("project-card");
    await fireEvent.click(within(tfAgain).getByRole("button", { name: "Unpin" }));
    // It was pinned, so its card closes — and the found project stays in the list.
    expect(settings.scenarioProjects).toEqual([
      { kind: "ansible", root: "/srv/infra/ansible", serverId: "web-1" },
      { kind: "ansible", root: "/home/proj", serverId: null },
    ]);
    expect(screen.getByText("tf")).toBeInTheDocument();
    // The pinned local one goes when unpinned: nothing found keeps it.
    await fireEvent.click(screen.getByText("proj"));
    const local = await screen.findByTestId("project-card");
    await fireEvent.click(within(local).getByRole("button", { name: "Unpin" }));
    // Unpinning the project that was open closes its card: the row is gone too.
    await waitFor(() => expect(screen.queryByText("proj")).toBeNull());
    expect(screen.getByTestId("scenarios-list")).toBeInTheDocument();
  });

  it("a project on a server without a session offers to connect, once", async () => {
    const { ensure } = show();
    await screen.findByText("ansible");
    await fireEvent.click(screen.getByText("ansible"));
    const card = await screen.findByTestId("project-card");
    expect(within(card).getByText("Connect to the server to see its playbooks")).toBeInTheDocument();
    await fireEvent.click(within(card).getByTestId("project-connect"));
    await waitFor(() => expect(ensure).toHaveBeenCalledTimes(1));
    expect(ensure).toHaveBeenCalledWith("web-1");
  });

  it("the menu files a recipe into a folder — no file command is called; the folder's removal lifts what it held", async () => {
    show();
    await screen.findByText("Greet");
    const plain = screen.getAllByTestId("recipe-row").find((r) => r.textContent?.includes("plain.sh"))!;
    await fireEvent.contextMenu(plain);
    const move = await screen.findByRole("menuitem", { name: "Move to folder" });
    await fireEvent.click(move);
    await fireEvent.click(await screen.findByRole("menuitem", { name: "Ops" }));
    await fireEvent.click(await screen.findByRole("menuitem", { name: "This folder" }));
    expect(settings.scenarioMembers["item:/repo/plain.sh"]).toBe("ops");
    expect(env.saved).toEqual([]);
    expect(env.deleted).toEqual([]);
    // Removing the folder lifts its contents a level up; nothing is deleted.
    await fireEvent.contextMenu(screen.getByTestId("folder-row"));
    await fireEvent.click(await screen.findByRole("menuitem", { name: "Remove folder" }));
    expect(await screen.findByText("Remove the folder «Ops» from the list?")).toBeInTheDocument();
    await fireEvent.click(screen.getAllByRole("button", { name: "Remove folder" }).at(-1)!);
    await waitFor(() => expect(settings.scenarioFolders).toEqual([]));
    expect(settings.scenarioMembers).toEqual({});
    expect(await screen.findByText("Greet")).toBeInTheDocument();
    expect(env.deleted).toEqual([]);
  });

  it("the pointer files a recipe, a project and a folder into a folder; a folder takes neither itself nor its descendant", async () => {
    (HTMLElement.prototype as unknown as { setPointerCapture: unknown }).setPointerCapture = vi.fn();
    (HTMLElement.prototype as unknown as { releasePointerCapture: unknown }).releasePointerCapture = vi.fn();
    settings.scenarioFolders = [
      { id: "ops", name: "Ops", parent: null },
      { id: "week", name: "Weekly", parent: "ops" },
      { id: "tmp", name: "Temp", parent: null },
    ];
    show();
    const [ops, week, tmp] = await screen.findAllByTestId("folder-row");
    const drag = async (from: HTMLElement, to: HTMLElement) => {
      const at = pointAt(to);
      await fireEvent.pointerDown(from, { clientX: 10, clientY: 10, button: 0 });
      await fireEvent.pointerMove(from, { clientX: 40, clientY: 40 });
      await fireEvent.pointerUp(from, { clientX: 40, clientY: 40 });
      at.restore();
    };
    // A recipe of the root lands in «Ops» — a file row is a button, and it drags too.
    const plain = (await screen.findAllByTestId("recipe-row")).find((r) => r.textContent?.includes("plain.sh"))!;
    await drag(plain, ops);
    expect(settings.scenarioMembers["item:/repo/plain.sh"]).toBe("ops");
    // A project lands in the folder nested inside another.
    await drag(screen.getAllByTestId("project-row")[1], week);
    expect(settings.scenarioMembers["project:local:/home/proj"]).toBe("week");
    // A folder takes neither itself…
    await drag(ops, ops);
    // …nor its own descendant.
    await drag(ops, week);
    expect(settings.scenarioFolders.find((f) => f.id === "ops")?.parent).toBeNull();
    // Another folder it takes.
    await drag(tmp, ops);
    expect(settings.scenarioFolders.find((f) => f.id === "tmp")?.parent).toBe("ops");
    expect(env.saved).toEqual([]);
    expect(env.deleted).toEqual([]);
  });

  it("the keyboard walks the list and picks with Enter", async () => {
    show();
    await screen.findByText("Greet");
    const list = screen.getByTestId("scenarios-list");
    list.focus();
    await fireEvent.keyDown(list, { key: "ArrowDown" });
    await fireEvent.keyDown(list, { key: "ArrowDown" });
    await fireEvent.keyDown(list, { key: "Enter" });
    const detail = await screen.findByTestId("recipe-form");
    expect(within(detail).getByTestId("run-bar")).toBeInTheDocument();
  });

  it("adds a project folder of this computer — only one that is a project; kept in place it is only pinned", async () => {
    settings.scenarioProjects = [];
    show();
    await screen.findByText("Greet");
    env.folder = "/home/me/notes";
    env.listing = [{ name: "todo.txt", isDir: false }];
    await fireEvent.click(screen.getByTestId("scenarios-add"));
    await fireEvent.click(await screen.findByRole("menuitem", { name: "Add a project folder…" }));
    await waitFor(() => expect(env.saved).toEqual([]));
    expect(settings.scenarioProjects).toEqual([]);
    env.folder = "/home/me/infra";
    env.listing = [{ name: "ansible.cfg", isDir: false }];
    await fireEvent.click(screen.getByTestId("scenarios-add"));
    await fireEvent.click(await screen.findByRole("menuitem", { name: "Add a project folder…" }));
    // A project is asked how it lands (ADR 0095); kept in place, it is pinned as it is.
    await screen.findByTestId("import-project-dir");
    await fireEvent.click(screen.getByTestId("addproject-keep"));
    await waitFor(() => expect(settings.scenarioProjects).toEqual([{ kind: "ansible", root: "/home/me/infra", serverId: null }]));
    expect(env.imported).toEqual([]);
  });

  it("an added project folder can be imported as a copy into the library, and deleted from there with its files", async () => {
    settings.scenarioProjects = [];
    show();
    await screen.findByText("Greet");
    env.folder = "/home/me/infra";
    env.listing = [{ name: "ansible.cfg", isDir: false }];
    await fireEvent.click(screen.getByTestId("scenarios-add"));
    await fireEvent.click(await screen.findByRole("menuitem", { name: "Add a project folder…" }));
    expect(await screen.findByTestId("import-project-dir")).toHaveTextContent("/home/me/infra");
    await fireEvent.click(screen.getByTestId("addproject-import"));
    // The copy lands under the library's folder, pinned there and picked: its card shows.
    await waitFor(() => expect(env.imported).toEqual(["/home/me/infra"]));
    await waitFor(() => expect(settings.scenarioProjects).toEqual([{ kind: "ansible", root: "/data/projects/infra", serverId: null }]));
    const card = await screen.findByTestId("project-card");
    // Its card carries no unpin: the library's copy is deleted, files and all, after a question.
    expect(within(card).queryByRole("button", { name: "Unpin" })).toBeNull();
    await fireEvent.click(within(card).getByTestId("project-delete"));
    expect(await screen.findByText(/\/data\/projects\/infra and everything in it will be deleted/)).toBeInTheDocument();
    await fireEvent.click(screen.getAllByRole("button", { name: "Delete from the library" }).at(-1)!);
    await waitFor(() => expect(env.deletedProjects).toEqual(["/data/projects/infra"]));
    await waitFor(() => expect(settings.scenarioProjects).toEqual([]));
    expect(await screen.findByText("Greet")).toBeInTheDocument();
  });

  it("a project of the library's folder is badged in the list; one kept in place is not", async () => {
    settings.scenarioProjects = [
      { kind: "ansible", root: "/data/projects/infra", serverId: null },
      { kind: "ansible", root: "/home/proj", serverId: null },
    ];
    show();
    await screen.findByText("Greet");
    const rows = screen.getAllByTestId("project-row");
    expect(rows.find((r) => r.textContent?.includes("infra"))!.textContent).toContain("in the library");
    expect(rows.find((r) => r.textContent?.includes("proj"))!.textContent).not.toContain("in the library");
  });

  it("makes a new folder, and a new recipe and a new playbook from the description dialog, and opens them", async () => {
    const { onEditRecipe } = show();
    await screen.findByText("Greet");
    await fireEvent.click(screen.getByTestId("scenarios-add"));
    await fireEvent.click(await screen.findByRole("menuitem", { name: "New folder…" }));
    await fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(screen.getByRole("alert")).toHaveTextContent("Enter a name");
    await fireEvent.input(screen.getByLabelText("Name"), { target: { value: "Staging" } });
    await fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(settings.scenarioFolders).toHaveLength(2));
    // A recipe comes from the description form: a name, and the file opens in the editor.
    await fireEvent.click(screen.getByTestId("scenarios-add"));
    await fireEvent.click(await screen.findByRole("menuitem", { name: "New recipe…" }));
    const form = await screen.findByTestId("header-form");
    expect(within(form).getByTestId("header-save")).toBeDisabled();
    await fireEvent.input(within(form).getByLabelText("Name"), { target: { value: "Restart nginx" } });
    await fireEvent.click(within(form).getByRole("checkbox", { name: /Needs root/ }));
    await fireEvent.click(within(form).getByTestId("params-add"));
    await fireEvent.input(within(form).getAllByLabelText("Variable")[0], { target: { value: "site" } });
    expect(within(form).getByRole("alert")).toHaveTextContent(/capital letters/i);
    await fireEvent.input(within(form).getAllByLabelText("Variable")[0], { target: { value: "SITE" } });
    await fireEvent.input(within(form).getAllByLabelText("Label")[0], { target: { value: "Site" } });
    await fireEvent.click(within(form).getByTestId("header-save"));
    await waitFor(() => expect(onEditRecipe).toHaveBeenCalledWith("/data/scripts/restart-nginx.sh"));
    const written = env.mine.find((f) => f.name === "restart-nginx.sh")!.text;
    expect(written).toContain("#   sudo: true");
    expect(written).toContain("#     SITE: { label: Site }");
    expect(written).toContain("# name — its name in the list");
    await fireEvent.click(within(await screen.findByTestId("recipe-form")).getByRole("button", { name: "Back to the list" }));
    // A playbook: the name and the phrase, the same dialog under the other kind.
    await fireEvent.click(screen.getByTestId("scenarios-add"));
    await fireEvent.click(await screen.findByRole("menuitem", { name: "New playbook…" }));
    const dialog = await screen.findByRole("dialog", { name: "New scenario" });
    await fireEvent.input(within(dialog).getByLabelText("Name"), { target: { value: "Install Docker" } });
    await fireEvent.click(within(dialog).getByRole("button", { name: "Create" }));
    // The name is taken in «Mine»: the next free one.
    await waitFor(() => expect(onEditRecipe).toHaveBeenCalledWith("/data/scripts/install-docker-2.yml"));
  });

  it("brings back the shipped ones «Mine» lacks", async () => {
    show();
    await screen.findByText("Greet");
    await fireEvent.click(screen.getByTestId("scenarios-add"));
    await fireEvent.click(await screen.findByRole("menuitem", { name: "Bring back the shipped recipes and playbooks" }));
    await waitFor(() => expect(env.saved).toEqual(SHIPPED_FILES.filter((f) => !["install-docker.sh", "install-docker.yml"].includes(f))));
  });

  it("the runs view shows the history under the live runs, repeats one with its servers, and asks before clearing", async () => {
    const { scenarioRunsSave } = await import("../api");
    env.runsHistory = [
      { id: "h1", recipeId: "/data/scripts/mine.sh", name: "Greet", mode: "apply", startedAt: 1, endedAt: 2, origin: "manual", hosts: [{ serverId: "db-1", alias: "db-1", prod: true, state: "ok", summary: "done", exit: 0 }] },
    ];
    const { ensure } = show();
    await screen.findByText("Greet");
    await fireEvent.click(screen.getByTestId("scenarios-runs-tab"));
    const rows = await screen.findAllByTestId("run-row");
    expect(rows).toHaveLength(1);
    expect(rows[0].textContent).toContain("Greet");
    expect(rows[0].textContent).toContain("Output is not saved");
    // «Repeat» opens the recipe with the servers of that run and nothing runs.
    await fireEvent.click(within(rows[0]).getByTestId("run-repeat"));
    const detail = await screen.findByTestId("recipe-form");
    const picked = within(detail).getAllByTestId("target-row").filter((r) => r.querySelector("input")!.checked);
    expect(picked).toHaveLength(1);
    expect(picked[0].textContent).toContain("db-1");
    expect(ensure).not.toHaveBeenCalled();
    // «Clear» asks first: the file does not come back.
    await fireEvent.click(within(detail).getByRole("button", { name: "Back to the list" }));
    await fireEvent.click(screen.getByTestId("scenarios-runs-tab"));
    await fireEvent.click(screen.getByText("Clear finished"));
    expect(await screen.findByText("Clear the run history?")).toBeInTheDocument();
    await fireEvent.click(screen.getAllByRole("button", { name: "Clear finished" }).at(-1)!);
    await waitFor(() => expect(scenarioRunsSave).toHaveBeenLastCalledWith([]));
    expect(screen.queryByTestId("run-row")).toBeNull();
  });

  it("the card opens with the last ask of the recipe: the values, the servers, «Run as»", async () => {
    show();
    await fireEvent.click(await screen.findByText("Greet"));
    let detail = await screen.findByTestId("recipe-form");
    await fireEvent.click(within(within(detail).getAllByTestId("target-row")[1]).getByRole("checkbox"));
    await fireEvent.input(within(detail).getByLabelText(/Who/), { target: { value: "me" } });
    await fireEvent.change(within(detail).getByTestId("run-as"), { target: { value: "sudo" } });
    await fireEvent.click(within(detail).getByTestId("recipe-run"));
    await waitFor(() => expect(settings.scenarioTargets["/data/scripts/mine.sh"]).toEqual(["db-1"]));
    // Back to the list, in again: the ask is as it was — a secret never is (none here to see).
    await fireEvent.click(within(detail).getByRole("button", { name: "Back to the list" }));
    await fireEvent.click(await screen.findByText("Greet"));
    detail = await screen.findByTestId("recipe-form");
    const checked = within(detail).getAllByTestId("target-row").filter((r) => r.querySelector("input")!.checked);
    expect(checked).toHaveLength(1);
    expect(checked[0].textContent).toContain("db-1");
    expect((within(detail).getByLabelText(/Who/) as HTMLInputElement).value).toBe("me");
    expect((within(detail).getByTestId("run-as") as HTMLSelectElement).value).toBe("sudo");
  });

  it("a recipe's schedule: the clock opens the dialog, saving lists it with the next run, and the row can go", async () => {
    show();
    await fireEvent.click(await screen.findByText("Greet"));
    const detail = await screen.findByTestId("recipe-form");
    await fireEvent.click(within(within(detail).getAllByTestId("target-row")[1]).getByRole("checkbox"));
    await fireEvent.click(within(detail).getByTestId("recipe-schedule"));
    const dialog = await screen.findByTestId("schedule-dialog");
    // Prod among the servers with «Run»: refused, said in the dialog.
    await fireEvent.click(within(dialog).getByRole("radio", { name: "Run" }));
    expect(within(dialog).getByTestId("schedule-problem")).toBeInTheDocument();
    await fireEvent.click(within(dialog).getByRole("radio", { name: "Check" }));
    await fireEvent.input(within(dialog).getByLabelText(/cron/i), { target: { value: "0 4 * * *" } });
    expect(within(dialog).getAllByTestId(/schedule-next/).length).toBeGreaterThanOrEqual(0);
    await fireEvent.click(within(dialog).getByTestId("schedule-save"));
    await waitFor(() => expect(settings.scenarioSchedules).toHaveLength(1));
    expect(settings.scenarioSchedules[0]).toMatchObject({ recipeId: "/data/scripts/mine.sh", cron: "0 4 * * *", mode: "check", servers: ["db-1"], enabled: true });
    // The runs view lists it with the next run; the checkbox and the trash work.
    await fireEvent.click(within(await screen.findByTestId("recipe-form")).getByRole("button", { name: "Back to the list" }));
    await fireEvent.click(screen.getByTestId("scenarios-runs-tab"));
    const list = await screen.findByTestId("schedules-list");
    expect(list.textContent).toContain("Greet");
    expect(list.textContent).toContain("0 4 * * *");
    await fireEvent.click(within(list).getByRole("checkbox"));
    await waitFor(() => expect(settings.scenarioSchedules[0].enabled).toBe(false));
    await fireEvent.click(within(list).getByRole("button", { name: "Remove the schedule" }));
    await waitFor(() => expect(settings.scenarioSchedules).toHaveLength(0));
  });

  it("shows the runs, server by server, and sends a failure to the assistant", async () => {
    const { recipeRun } = await import("../api");
    vi.mocked(recipeRun).mockResolvedValueOnce({ stdout: "", stderr: "boom\n", exitCode: 3 });
    const { onAsk } = show();
    await fireEvent.click(await screen.findByText("Greet"));
    const detail = await screen.findByTestId("recipe-form");
    await fireEvent.click(within(within(detail).getAllByTestId("target-row")[0]).getByRole("checkbox"));
    await fireEvent.input(within(detail).getByLabelText(/Who/), { target: { value: "me" } });
    await fireEvent.click(within(detail).getByTestId("recipe-run"));
    await fireEvent.click(within(detail).getByRole("button", { name: "Back to the list" }));
    await fireEvent.click(screen.getByTestId("scenarios-runs-tab"));
    const runs = (await screen.findByTestId("scenarios-runs")).querySelector("section")!;
    await waitFor(() => expect(within(runs).getByText(/failed · boom/)).toBeInTheDocument());
    await fireEvent.click(within(runs).getByRole("button", { name: "Output" }));
    expect(within(runs).getByText("exit 3")).toBeInTheDocument();
    await fireEvent.click(within(runs).getByRole("button", { name: "Ask the assistant" }));
    expect(onAsk).toHaveBeenCalledWith("s-web-1", expect.stringContaining("Exit code: 3"));
    // Back to the list, and the runs open again with the pick kept.
    await fireEvent.click(runs.closest("[data-testid='scenarios-panel']")!.querySelector("[aria-label='Back to the list']")!);
    expect(await screen.findByTestId("scenarios-list")).toBeInTheDocument();
    await fireEvent.click(screen.getByTestId("scenarios-runs-tab"));
    expect(await screen.findByTestId("scenarios-runs")).toBeInTheDocument();
  });
});
