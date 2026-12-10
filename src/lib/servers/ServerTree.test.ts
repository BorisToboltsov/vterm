import { fireEvent, render, screen } from "@testing-library/svelte";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import ServerTree from "./ServerTree.svelte";
import { DRAGGING_CLASS } from "../actions/drag";
import type { ServerProfile } from "../types";

function srv(p: Partial<ServerProfile> & { id: string; alias: string }): ServerProfile {
  return {
    host: "h",
    port: 22,
    username: "root",
    authMethod: "password",
    keyPath: null,
    hasSavedPassword: false,
    hasSavedSudo: false,
    logins: [],
    defaultLogin: "",
    askLogin: false,
    databases: [],
    group: null,
    tags: [],
    prod: null,
    autoRecord: false,
    noAi: false,
    chatPromptId: null,
    execMode: null,
    proxy: null,
    notes: "",
    icon: "",
    iconColor: "",
    ...p,
  };
}

const noop = () => {};
const baseProps = () => ({
  servers: [] as ServerProfile[],
  folders: [] as string[],
  selectedId: null as string | null,
  selectedFolder: null as string | null,
  connections: {} as Record<string, string[]>,
  onSelect: noop,
  onSelectFolder: noop,
  onConnect: noop,
  onAddServer: noop,
  onEditServer: noop,
  onDuplicateServer: noop,
  onDeleteServer: noop,
  onNewFolder: noop,
  onRenameFolder: noop,
  onDeleteFolder: noop,
  onMoveServer: noop,
  onMoveFolder: noop,
});

beforeEach(() => {
  localStorage.clear();
});

describe("ServerTree — quick scenarios of a row (ADR 0093)", () => {
  it("the row's menu offers the recipes set up for it, and «Set up…»; choosing one hands over the row's servers — a folder's, its subtree", async () => {
    const onpick = vi.fn();
    const onsetup = vi.fn();
    const quickRecipes: Record<string, string[]> = { "server:s1": ["r1", "gone"], "folder:Prod": ["r2"] };
    const quick = {
      recipesOf: (key: string) => quickRecipes[key] ?? [],
      nameOf: (id: string) => ({ r1: "Restart nginx", r2: "Backup" })[id] ?? null,
      onpick,
      onsetup,
    };
    render(ServerTree, {
      ...baseProps(),
      servers: [srv({ id: "s1", alias: "web" }), srv({ id: "s2", alias: "db", group: "Prod" }), srv({ id: "s3", alias: "cache", group: "Prod/EU" })],
      folders: ["Prod", "Prod/EU"],
      quick,
    });
    const web = () => screen.getAllByTestId("server-row").find((r) => r.getAttribute("data-server-alias") === "web")!;
    await fireEvent.contextMenu(web());
    await fireEvent.click(await screen.findByRole("menuitem", { name: "Quick scenarios" }));
    // A recipe no longer in the library is not offered by a dead name.
    expect(screen.getAllByRole("menuitem", { name: "Restart nginx" })).toHaveLength(1);
    expect(screen.queryByRole("menuitem", { name: "gone" })).toBeNull();
    await fireEvent.click(screen.getByRole("menuitem", { name: "Restart nginx" }));
    expect(onpick).toHaveBeenCalledWith("r1", ["s1"]);
    // «Set up…» hands the same row over.
    await fireEvent.contextMenu(web());
    await fireEvent.click(await screen.findByRole("menuitem", { name: "Quick scenarios" }));
    await fireEvent.click(screen.getByRole("menuitem", { name: "Set up…" }));
    expect(onsetup).toHaveBeenCalledWith("server:s1", ["s1"]);
    // A folder's quick scenario takes every server of its subtree.
    await fireEvent.contextMenu(screen.getAllByTestId("folder-row").find((r) => r.getAttribute("data-folder-path") === "Prod")!);
    await fireEvent.click(await screen.findByRole("menuitem", { name: "Quick scenarios" }));
    await fireEvent.click(screen.getByRole("menuitem", { name: "Backup" }));
    expect(onpick).toHaveBeenLastCalledWith("r2", ["s2", "s3"]);
  });
});

describe("ServerTree — background context menu", () => {
  it("creates a server at the root even when a folder was selected", async () => {
    const onSelectFolder = vi.fn();
    const onAddServer = vi.fn();
    render(ServerTree, { ...baseProps(), selectedFolder: "Production", onSelectFolder, onAddServer });
    await fireEvent.contextMenu(screen.getByRole("tree"));
    await fireEvent.click(screen.getByRole("menuitem", { name: "Add server" }));
    expect(onSelectFolder).toHaveBeenCalledWith("");
    expect(onAddServer).toHaveBeenCalledOnce();
  });
  it("creates a root folder and can focus and clear search from empty results", async () => {
    const onNewFolder = vi.fn();
    render(ServerTree, { ...baseProps(), onNewFolder, servers: [srv({ id: "a", alias: "web" })] });
    await fireEvent.contextMenu(screen.getByRole("tree"));
    await fireEvent.click(screen.getByRole("menuitem", { name: "New folder" }));
    expect(onNewFolder).toHaveBeenCalledWith("");
    const search = screen.getByTestId("server-search");
    await fireEvent.input(search, { target: { value: "missing" } });
    await fireEvent.contextMenu(screen.getByRole("tree"));
    await fireEvent.click(screen.getByRole("menuitem", { name: "Filters" }));
    await fireEvent.click(screen.getByRole("menuitem", { name: "Find in this list" }));
    expect(search).toHaveFocus();
    await fireEvent.contextMenu(screen.getByRole("tree"));
    await fireEvent.click(screen.getByRole("menuitem", { name: "Filters" }));
    await fireEvent.click(screen.getByRole("menuitem", { name: "Clear the filter" }));
    expect(search).toHaveValue("");
    expect(screen.getByTestId("server-row")).toHaveTextContent("web");
    await fireEvent.contextMenu(screen.getByTestId("server-row"));
    expect(screen.getByRole("menuitem", { name: /^Connect(?! as)/ })).toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: "New folder" })).toBeNull();
  });
});

describe("ServerTree — logins of a server (ADR 0074)", () => {
  const withLogins = () =>
    srv({
      id: "a",
      alias: "web",
      logins: [{ id: "dep", username: "deploy", authMethod: "password", keyPath: null, hasSavedPassword: true, hasSavedSudo: false }],
      defaultLogin: "dep",
    });

  it("Connect names whom it logs in as; «Connect as» lists the others and «Other login…»", async () => {
    const onConnectAs = vi.fn();
    const onConnect = vi.fn();
    render(ServerTree, { ...baseProps(), servers: [withLogins()], onConnect, onConnectAs });
    await fireEvent.contextMenu(screen.getByTestId("server-row"));
    expect(screen.getByRole("menuitem", { name: /^Connect(?! as)/ }).textContent).toContain("deploy");
    await fireEvent.click(screen.getByRole("menuitem", { name: /Connect as/ }));
    // The default is Connect itself; the first login is among the others.
    await fireEvent.click(screen.getByRole("menuitem", { name: /root/ }));
    expect(onConnectAs).toHaveBeenCalledWith(expect.objectContaining({ id: "a" }), { id: "" });
    await fireEvent.contextMenu(screen.getByTestId("server-row"));
    await fireEvent.click(screen.getByRole("menuitem", { name: /Connect as/ }));
    await fireEvent.click(screen.getByRole("menuitem", { name: /Other login/ }));
    expect(onConnectAs).toHaveBeenLastCalledWith(expect.objectContaining({ id: "a" }), "pick");
    expect(onConnect).not.toHaveBeenCalled();
  });

  it("⌥↵ and ⌥ + double-click ask which login; plain ones connect with the default", async () => {
    const onConnectAs = vi.fn();
    const onConnect = vi.fn();
    render(ServerTree, { ...baseProps(), servers: [withLogins()], selectedId: "a", onConnect, onConnectAs });
    const row = screen.getByTestId("server-row");
    await fireEvent.dblClick(row, { altKey: true });
    expect(onConnectAs).toHaveBeenCalledWith(expect.objectContaining({ id: "a" }), "pick");
    await fireEvent.dblClick(row);
    expect(onConnect).toHaveBeenCalledOnce();
    await fireEvent.click(row);
    await fireEvent.keyDown(screen.getByRole("tree"), { key: "Enter", altKey: true });
    expect(onConnectAs).toHaveBeenCalledTimes(2);
    await fireEvent.keyDown(screen.getByRole("tree"), { key: "Enter" });
    expect(onConnect).toHaveBeenCalledTimes(2);
  });
});

describe("ServerTree — row actions on a narrow sidebar", () => {
  const props = () => ({ ...baseProps(), servers: [srv({ id: "a", alias: "prod-oel-db-master-01" })] });

  it("collapses to one «⋯» button below the container breakpoint and shows the three icons above it", () => {
    render(ServerTree, { props: props() });
    const compact = screen.getByTestId("server-actions-compact");
    const full = screen.getByTestId("server-actions-full");
    // The row is the query container; exactly one of the two blocks is laid out.
    expect(compact.closest('[data-testid="server-row"]')?.className).toContain("@container");
    expect(compact.className).toMatch(/(^|\s)flex(\s|$)/);
    expect(compact.className).toContain("@min-[12rem]:hidden");
    expect(full.className).toMatch(/(^|\s)hidden(\s|$)/);
    expect(full.className).toContain("@min-[12rem]:flex");
    // Both stay `invisible` until hover, so the row never jumps (reserved, not removed).
    for (const el of [compact, full]) expect(el.className).toContain("group-hover:visible");
  });

  it("draws the «⋯» heavier than the default line icons, so it reads at a glance", () => {
    render(ServerTree, { props: props() });
    const svg = screen.getByTestId("server-actions-compact").querySelector("svg");
    expect(svg?.getAttribute("stroke-width")).toBe("3");
    expect(svg?.getAttribute("width")).toBe("16");
  });

  it("reserves room for the three icons on the alias line when the row is wide", () => {
    render(ServerTree, { props: props() });
    const alias = screen.getByText("prod-oel-db-master-01");
    expect(alias.parentElement?.className).toContain("@min-[12rem]:pr-10");
  });

  it("the «⋯» button opens the server menu (edit / duplicate / delete) without selecting-and-connecting", async () => {
    const onEditServer = vi.fn();
    const onConnect = vi.fn();
    render(ServerTree, { props: { ...props(), onEditServer, onConnect } });
    await fireEvent.click(screen.getByRole("button", { name: "Server actions" }));
    await fireEvent.click(await screen.findByRole("menuitem", { name: /Edit server/ }));
    expect(onEditServer).toHaveBeenCalledWith(expect.objectContaining({ id: "a" }));
    expect(onConnect).not.toHaveBeenCalled();
  });
});

describe("ServerTree — folder actions on a narrow sidebar", () => {
  const props = () => ({
    ...baseProps(),
    folders: ["Production servers"],
    servers: [srv({ id: "a", alias: "db-01", group: "Production servers" })],
  });

  it("collapses to one «⋯» button below the container breakpoint and shows the three icons above it", () => {
    render(ServerTree, { props: props() });
    const compact = screen.getByTestId("folder-actions-compact");
    const full = screen.getByTestId("folder-actions-full");
    expect(compact.closest('[data-testid="folder-row"]')?.className).toContain("@container");
    expect(compact.className).toMatch(/(^|\s)flex(\s|$)/);
    expect(compact.className).toContain("@min-[13.25rem]:hidden");
    expect(full.className).toMatch(/(^|\s)hidden(\s|$)/);
    expect(full.className).toContain("@min-[13.25rem]:flex");
    for (const el of [compact, full]) expect(el.className).toContain("group-hover:visible");
  });

  it("switches at the same dock width as a server row of the same depth", () => {
    render(ServerTree, { props: props() });
    const serverRow = screen.getByTestId("server-row");
    const serverCompact = screen.getByTestId("server-actions-compact");
    const folderRow = screen.getByTestId("folder-row");
    const folderCompact = screen.getByTestId("folder-actions-compact");
    const breakpoint = (el: HTMLElement) =>
      Number(/@min-\[(\d+(?:\.\d+)?)rem\]:hidden/.exec(el.className)?.[1]);
    // Tailwind spacing: one step is 0.25rem.
    const rightPad = (el: HTMLElement) => Number(/(?:^|\s)pr-(\d+)(?:\s|$)/.exec(el.className)?.[1]) * 0.25;
    // The query measures the content box, so a smaller right padding needs a
    // larger breakpoint by exactly the difference.
    expect(breakpoint(folderCompact) + rightPad(folderRow)).toBe(
      breakpoint(serverCompact) + rightPad(serverRow),
    );
  });

  it("draws the «⋯» like the server's, heavier than the default line icons", () => {
    render(ServerTree, { props: props() });
    const svg = screen.getByTestId("folder-actions-compact").querySelector("svg");
    expect(svg?.getAttribute("stroke-width")).toBe("3");
    expect(svg?.getAttribute("width")).toBe("16");
  });

  it("the «⋯» button opens the folder menu, the same one as right-click", async () => {
    const onRenameFolder = vi.fn();
    const onSelectFolder = vi.fn();
    render(ServerTree, { props: { ...props(), onRenameFolder, onSelectFolder } });
    await fireEvent.click(screen.getByRole("button", { name: "Folder actions" }));
    for (const name of [/New subfolder/, /Add server here/, /Delete folder/])
      expect(await screen.findByRole("menuitem", { name })).toBeInTheDocument();
    await fireEvent.click(await screen.findByRole("menuitem", { name: /Rename folder/ }));
    expect(onRenameFolder).toHaveBeenCalledWith("Production servers");
    // Like right-click it selects the folder it acts on — and only that, once.
    expect(onSelectFolder).toHaveBeenCalledOnce();
    expect(onSelectFolder).toHaveBeenCalledWith("Production servers");
  });
});

describe("ServerTree", () => {
  it("renders an onboarding empty state with an add-server CTA", async () => {
    const onAddServer = vi.fn();
    render(ServerTree, { props: { ...baseProps(), onAddServer } });
    expect(screen.getByText("No servers yet")).toBeInTheDocument();
    await userEvent.click(screen.getByTestId("empty-add-server"));
    expect(onAddServer).toHaveBeenCalledOnce();
  });

  it("renders folders and servers and reports selection", async () => {
    const onSelect = vi.fn();
    render(ServerTree, {
      props: {
        ...baseProps(),
        servers: [srv({ id: "1", alias: "Web", group: "Prod" })],
        folders: ["Prod"],
        onSelect,
      },
    });
    expect(screen.getByText("Prod")).toBeInTheDocument();
    const row = screen.getByTestId("server-row");
    expect(row).toHaveAttribute("data-server-alias", "Web");
    await userEvent.click(row);
    expect(onSelect).toHaveBeenCalledWith("1");
  });

  it("double-click on a server connects", async () => {
    const onConnect = vi.fn();
    render(ServerTree, {
      props: { ...baseProps(), servers: [srv({ id: "1", alias: "Web" })], onConnect },
    });
    await userEvent.dblClick(screen.getByTestId("server-row"));
    expect(onConnect).toHaveBeenCalled();
  });

  it("collapsing a folder hides its servers", async () => {
    render(ServerTree, {
      props: {
        ...baseProps(),
        servers: [srv({ id: "1", alias: "Web", group: "Prod" })],
        folders: ["Prod"],
      },
    });
    expect(screen.getByTestId("server-row")).toBeInTheDocument();
    await userEvent.click(screen.getByLabelText("Toggle folder"));
    expect(screen.queryByTestId("server-row")).toBeNull();
  });

  it("filters by search query", async () => {
    render(ServerTree, {
      props: {
        ...baseProps(),
        servers: [srv({ id: "1", alias: "Alpha" }), srv({ id: "2", alias: "Beta" })],
      },
    });
    await userEvent.type(screen.getByTestId("server-search"), "alpha");
    const rows = screen.getAllByTestId("server-row");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toHaveAttribute("data-server-alias", "Alpha");
  });

  it("is content-only: the dock owns the header, the width and the collapse", () => {
    // v1.1: the tree is a tool panel that can sit in any dock, so it draws no
    // chrome of its own — its tab, collapse button and width are Dock.svelte's.
    render(ServerTree, { props: baseProps() });
    expect(screen.queryByText("Saved servers")).toBeNull();
    const root = screen.getByTestId("server-tree");
    expect(root.tagName).toBe("DIV");
    expect(root.getAttribute("style")).toBeNull();
    expect(root).toHaveClass("h-full");
  });

  it("the new-folder button requests a root folder", async () => {
    const onNewFolder = vi.fn();
    render(ServerTree, { props: { ...baseProps(), onNewFolder } });
    await userEvent.click(screen.getByLabelText("New folder"));
    expect(onNewFolder).toHaveBeenCalledWith("");
  });

  it("the toolbar add-server button (next to new-folder) requests a new server", async () => {
    const onAddServer = vi.fn();
    render(ServerTree, { props: { ...baseProps(), onAddServer } });
    await userEvent.click(screen.getByTestId("add-server"));
    expect(onAddServer).toHaveBeenCalledOnce();
  });

  it("shows a connection dot per open SSH tab of a server", () => {
    render(ServerTree, {
      props: {
        ...baseProps(),
        servers: [srv({ id: "1", alias: "Web" }), srv({ id: "2", alias: "Db" })],
        connections: { "1": ["Connected", "Connecting…"] },
      },
    });
    const dots = screen.getByTestId("conn-dots");
    // Two tabs → two dots (green + yellow); the connecting one pulses.
    const circles = dots.querySelectorAll("span.rounded-full");
    expect(circles).toHaveLength(2);
    expect(dots.querySelectorAll("span.pulse-dot")).toHaveLength(1);
    expect(dots.textContent).not.toContain("+"); // no overflow badge
  });

  it("caps the dots at 3 and shows a +N overflow badge", () => {
    render(ServerTree, {
      props: {
        ...baseProps(),
        servers: [srv({ id: "1", alias: "Web" })],
        connections: { "1": ["Connected", "Connected", "Connected", "Connected", "Connected"] },
      },
    });
    const dots = screen.getByTestId("conn-dots");
    expect(dots.querySelectorAll("span.rounded-full")).toHaveLength(3);
    expect(dots.textContent).toContain("+2");
  });

  it("renders no dots for a server with no open tabs", () => {
    render(ServerTree, {
      props: { ...baseProps(), servers: [srv({ id: "1", alias: "Web" })], connections: {} },
    });
    expect(screen.queryByTestId("conn-dots")).toBeNull();
  });

  it("clicking a folder row reports it as the selected folder", async () => {
    const onSelectFolder = vi.fn();
    render(ServerTree, {
      props: { ...baseProps(), folders: ["Prod"], onSelectFolder },
    });
    await userEvent.click(screen.getByTestId("folder-row"));
    expect(onSelectFolder).toHaveBeenCalledWith("Prod");
  });

  it("highlights the selected folder (aria-selected)", () => {
    render(ServerTree, {
      props: { ...baseProps(), folders: ["Prod", "Dev"], selectedFolder: "Prod" },
    });
    const rows = screen.getAllByTestId("folder-row");
    const prod = rows.find((r) => r.getAttribute("data-folder-path") === "Prod")!;
    const dev = rows.find((r) => r.getAttribute("data-folder-path") === "Dev")!;
    expect(prod).toHaveAttribute("aria-selected", "true");
    expect(prod.className).toContain("border-accent");
    expect(dev).toHaveAttribute("aria-selected", "false");
  });

  it("the folder toggle does not select the folder (stops propagation)", async () => {
    const onSelectFolder = vi.fn();
    render(ServerTree, {
      props: {
        ...baseProps(),
        servers: [srv({ id: "1", alias: "Web", group: "Prod" })],
        folders: ["Prod"],
        onSelectFolder,
      },
    });
    await userEvent.click(screen.getByLabelText("Toggle folder"));
    expect(onSelectFolder).not.toHaveBeenCalled();
    // …and it still collapsed the folder.
    expect(screen.queryByTestId("server-row")).toBeNull();
  });

  it("the row duplicate button requests a copy of that server (without selecting it via bubbling)", async () => {
    const onDuplicateServer = vi.fn();
    const onSelect = vi.fn();
    const server = srv({ id: "1", alias: "Web" });
    render(ServerTree, {
      props: { ...baseProps(), servers: [server], onDuplicateServer, onSelect },
    });
    await userEvent.click(screen.getByLabelText("Duplicate server"));
    expect(onDuplicateServer).toHaveBeenCalledWith(expect.objectContaining({ id: "1" }));
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("nothing is selected from the press on a row until its release", async () => {
    render(ServerTree, {
      props: { ...baseProps(), servers: [srv({ id: "1", alias: "Web" })] },
    });
    const list = screen.getByRole("tree");
    const held = () => document.documentElement.classList.contains(DRAGGING_CLASS);
    /** Whether a selection starting now would be refused. */
    const refused = () => {
      const e = new Event("selectstart", { bubbles: true, cancelable: true });
      list.dispatchEvent(e);
      return e.defaultPrevented;
    };
    expect(held()).toBe(false);
    expect(refused()).toBe(false);

    // Press on a server row → the drag that may follow selects nothing, in the
    // tree or anywhere the pointer goes (the shared hold, not a class on the list).
    await fireEvent.pointerDown(screen.getByTestId("server-row"));
    expect(held()).toBe(true);
    expect(refused()).toBe(true);

    // Releasing restores normal selection.
    await fireEvent.pointerUp(list);
    expect(held()).toBe(false);
    expect(refused()).toBe(false);
  });

  it("folder action buttons do not also select the folder", async () => {
    const onSelectFolder = vi.fn();
    const onRenameFolder = vi.fn();
    render(ServerTree, {
      props: { ...baseProps(), folders: ["Prod"], onSelectFolder, onRenameFolder },
    });
    await userEvent.click(screen.getByLabelText("Rename folder"));
    expect(onRenameFolder).toHaveBeenCalledWith("Prod");
    expect(onSelectFolder).not.toHaveBeenCalled();
  });

  // ── Keyboard navigation (arrows move a frame-cursor; Enter/Delete act) ──────
  it("ArrowDown from no selection moves the frame to the first row", async () => {
    const onSelect = vi.fn();
    render(ServerTree, {
      props: {
        ...baseProps(),
        servers: [srv({ id: "1", alias: "A" }), srv({ id: "2", alias: "B" })],
        onSelect,
      },
    });
    await fireEvent.keyDown(screen.getByRole("tree"), { key: "ArrowDown" });
    expect(onSelect).toHaveBeenCalledWith("1");
  });

  it("ArrowDown moves the frame to the next row", async () => {
    const onSelect = vi.fn();
    render(ServerTree, {
      props: {
        ...baseProps(),
        servers: [srv({ id: "1", alias: "A" }), srv({ id: "2", alias: "B" })],
        selectedId: "1",
        onSelect,
      },
    });
    await fireEvent.keyDown(screen.getByRole("tree"), { key: "ArrowDown" });
    expect(onSelect).toHaveBeenCalledWith("2");
  });

  it("ArrowUp moves the frame to the previous row", async () => {
    const onSelect = vi.fn();
    render(ServerTree, {
      props: {
        ...baseProps(),
        servers: [srv({ id: "1", alias: "A" }), srv({ id: "2", alias: "B" })],
        selectedId: "2",
        onSelect,
      },
    });
    await fireEvent.keyDown(screen.getByRole("tree"), { key: "ArrowUp" });
    expect(onSelect).toHaveBeenCalledWith("1");
  });

  it("ArrowDown steps from a folder row into its first server", async () => {
    const onSelect = vi.fn();
    render(ServerTree, {
      props: {
        ...baseProps(),
        servers: [srv({ id: "1", alias: "Web", group: "Prod" })],
        folders: ["Prod"],
        selectedFolder: "Prod",
        onSelect,
      },
    });
    await fireEvent.keyDown(screen.getByRole("tree"), { key: "ArrowDown" });
    expect(onSelect).toHaveBeenCalledWith("1");
  });

  it("Enter on a server row connects it", async () => {
    const onSelect = vi.fn();
    const onConnect = vi.fn();
    render(ServerTree, {
      props: {
        ...baseProps(),
        servers: [srv({ id: "1", alias: "Web" })],
        selectedId: "1",
        onSelect,
        onConnect,
      },
    });
    await fireEvent.keyDown(screen.getByRole("tree"), { key: "Enter" });
    expect(onSelect).toHaveBeenCalledWith("1");
    expect(onConnect).toHaveBeenCalled();
  });

  it("Enter on a folder row toggles its collapse", async () => {
    render(ServerTree, {
      props: {
        ...baseProps(),
        servers: [srv({ id: "1", alias: "Web", group: "Prod" })],
        folders: ["Prod"],
        selectedFolder: "Prod",
      },
    });
    expect(screen.getByTestId("server-row")).toBeInTheDocument();
    await fireEvent.keyDown(screen.getByRole("tree"), { key: "Enter" });
    expect(screen.queryByTestId("server-row")).toBeNull();
  });

  it("Delete on a server row requests its deletion", async () => {
    const onDeleteServer = vi.fn();
    render(ServerTree, {
      props: {
        ...baseProps(),
        servers: [srv({ id: "1", alias: "Web" })],
        selectedId: "1",
        onDeleteServer,
      },
    });
    await fireEvent.keyDown(screen.getByRole("tree"), { key: "Delete" });
    expect(onDeleteServer).toHaveBeenCalledWith(expect.objectContaining({ id: "1" }));
  });

  it("Delete on a folder row requests its deletion", async () => {
    const onDeleteFolder = vi.fn();
    render(ServerTree, {
      props: {
        ...baseProps(),
        folders: ["Prod"],
        selectedFolder: "Prod",
        onDeleteFolder,
      },
    });
    await fireEvent.keyDown(screen.getByRole("tree"), { key: "Delete" });
    expect(onDeleteFolder).toHaveBeenCalledWith("Prod");
  });

  it("Space does not change the selection (no space-select)", async () => {
    const onSelect = vi.fn();
    const onConnect = vi.fn();
    render(ServerTree, {
      props: {
        ...baseProps(),
        servers: [srv({ id: "1", alias: "Web" })],
        selectedId: "1",
        onSelect,
        onConnect,
      },
    });
    await fireEvent.keyDown(screen.getByRole("tree"), { key: " " });
    expect(onSelect).not.toHaveBeenCalled();
    expect(onConnect).not.toHaveBeenCalled();
  });

  it("draws an accent frame around the selected row", () => {
    render(ServerTree, {
      props: { ...baseProps(), servers: [srv({ id: "1", alias: "Web" })], selectedId: "1" },
    });
    expect(screen.getByTestId("server-row").className).toContain("outline-accent/70");
  });
});

describe("ServerTree — production badge", () => {
  it("shows a red prod badge for a flagged server, none for others", () => {
    render(ServerTree, {
      props: {
        ...baseProps(),
        servers: [
          srv({ id: "p", alias: "db", prod: true, tags: ["eu"] }),
          srv({ id: "n", alias: "web", prod: false, tags: ["prod"] }),
        ],
      },
    });
    const badges = screen.getAllByTestId("server-prod-badge");
    expect(badges).toHaveLength(1);
    expect(badges[0].className).toContain("text-bad");
    // An explicitly non-prod server keeps "prod" as a plain, muted tag.
    const plain = screen.getAllByText("prod").find((el) => el !== badges[0]);
    expect(plain?.className).toContain("text-muted");
  });
});
