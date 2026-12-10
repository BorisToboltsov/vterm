import { describe, expect, it } from "vitest";
import type { ProjectBookmark, LibraryFolder } from "./bookmarks";
import { libraryRecipe } from "./recipelib";
import {
  buildLibraryRows,
  dropAllowed,
  insideDir,
  memberKeyOfItem,
  memberKeyOfProject,
  moveMembers,
  projectEntries,
  projectKey,
  removeFolder,
} from "./libtree";

const recipe = (file: string, name = file): ReturnType<typeof libraryRecipe> =>
  libraryRecipe("own", file, "/data/scripts", `/data/scripts/${file}`, `# vterm:\n#   name: ${name}\n`);

const pin = (root: string, serverId: string | null = null): ProjectBookmark => ({ kind: "ansible", root, serverId });
const folder = (id: string, name: string, parent: string | null = null): LibraryFolder => ({ id, name, parent });

const found = (root: string, source: string) => ({ kind: "terraform" as const, root, source });

const rowId = (r: unknown): string => {
  const o = r as { kind: string; name?: string; file?: string; item?: { file: string } };
  return `${o.kind}:${o.name ?? o.file ?? o.item?.file ?? ""}`;
};

describe("the rows of the Scenarios list (ADR 0091)", () => {
  it("folders, then projects, then loose files, each alphabetical; a folder counts its subtree", () => {
    const items = [recipe("zz.sh"), recipe("aa.sh"), recipe("mm.yml")];
    const projects = projectEntries([pin("/srv/b"), pin("/srv/a")], []);
    const rows = buildLibraryRows({
      folders: [folder("z", "Ze"), folder("a", "Apple")],
      members: { [memberKeyOfItem(items[0].id)]: "a", [memberKeyOfProject(projects[0].b)]: "a" },
      projects,
      items,
      collapsed: new Set(),
      playbooks: new Map(),
      query: "",
    });
    expect(rows.map(rowId)).toEqual([
      "folder:Apple",
      "project:b",
      "item:zz.sh",
      "folder:Ze",
      "project:a",
      "item:aa.sh",
      "item:mm.yml",
    ]);
    expect(rows.map((r) => r.depth)).toEqual([0, 1, 1, 0, 0, 0, 0]);
    // Apple holds a recipe and a project: the subtree counts both, itself not.
    expect(rows[0]).toMatchObject({ kind: "folder", name: "Apple", count: 2 });
    expect(rows[3]).toMatchObject({ kind: "folder", name: "Ze", count: 0 });
  });

  it("what is inside a folder stands inside it, deeper each level", () => {
    const items = [recipe("in.sh")];
    const rows = buildLibraryRows({
      folders: [folder("outer", "Outer"), folder("inner", "Inner", "outer")],
      members: { [memberKeyOfItem(items[0].id)]: "inner" },
      projects: projectEntries([], []),
      items,
      collapsed: new Set(),
      playbooks: new Map(),
      query: "",
    });
    expect(rows.map(rowId)).toEqual(["folder:Outer", "folder:Inner", "item:in.sh"]);
    expect(rows.map((r) => r.depth)).toEqual([0, 1, 2]);
  });

  it("a collapsed folder and a collapsed project hide what is under them", () => {
    const items = [recipe("in.sh")];
    const projects = projectEntries([pin("/srv/a")], []);
    const key = projectKey(projects[0].b);
    const rows = buildLibraryRows({
      folders: [folder("f", "Fold")],
      members: { [memberKeyOfItem(items[0].id)]: "f" },
      projects,
      items,
      collapsed: new Set(["f", key]),
      playbooks: new Map([[key, ["site.yml"]]]),
      query: "",
    });
    expect(rows.map(rowId)).toEqual(["folder:Fold", "project:a"]);
  });

  it("an expanded Ansible project shows its playbooks, or the row that says the place is unreachable", () => {
    const projects = projectEntries([pin("/srv/a"), pin("/srv/b", "s1")], []);
    const ka = projectKey(projects[0].b);
    const kb = projectKey(projects[1].b);
    const rows = buildLibraryRows({
      folders: [],
      members: {},
      projects,
      items: [],
      collapsed: new Set(),
      playbooks: new Map([
        [ka, ["site.yml", "other.yml"]],
        [kb, null],
      ]),
      query: "",
    });
    expect(rows.map(rowId)).toEqual(["project:a", "playbook:other.yml", "playbook:site.yml", "project:b", "playbook:"]);
    expect(rows[4]).toMatchObject({ kind: "playbook", file: "", parent: kb });
  });

  it("a search flattens the list: what matches stands, a project's playbook under its project", () => {
    const items = [recipe("docker.sh", "Install Docker"), recipe("backup.sh", "Backup all")];
    const projects = projectEntries([pin("/srv/ansible")], [found("/repo/tf", "/repo")]);
    const ka = projectKey(projects[0].b);
    const args = {
      folders: [folder("f", "Fold")],
      members: { [memberKeyOfItem(items[1].id)]: "f" },
      projects,
      items,
      collapsed: new Set<string>(),
      playbooks: new Map<string, string[] | null>([[ka, ["site.yml", "docker.yml"]]]),
    };
    // "docker": the playbook docker.yml brings its project, the recipe matches by name; folders never match.
    expect(buildLibraryRows({ ...args, query: "docker" }).map(rowId)).toEqual(["project:ansible", "playbook:docker.yml", "item:docker.sh"]);
    // "ansible": the project matches by its name — alone, without its playbooks.
    expect(buildLibraryRows({ ...args, query: "ansible" }).map(rowId)).toEqual(["project:ansible"]);
    expect(buildLibraryRows({ ...args, query: "nothing" }).map(rowId)).toEqual([]);
  });

  it("a member whose file or project is gone no longer makes a row — and nothing else loses its place", () => {
    const items = [recipe("here.sh")];
    const rows = buildLibraryRows({
      folders: [folder("f", "Fold")],
      members: { "item:/gone/long-ago.sh": "f", [memberKeyOfItem(items[0].id)]: "f" },
      projects: [],
      items,
      collapsed: new Set(),
      playbooks: new Map(),
      query: "",
    });
    expect(rows.map(rowId)).toEqual(["folder:Fold", "item:here.sh"]);
  });

  it("the key of a file and the key of a project do not collide", () => {
    expect(memberKeyOfItem("project:local:/repo")).toBe("item:project:local:/repo");
    expect(memberKeyOfProject(pin("/repo", "s1"))).toBe("project:s1:/repo");
    expect(memberKeyOfProject(pin("/repo"))).toBe("project:local:/repo");
    expect(memberKeyOfItem("project:local:/repo")).not.toBe(memberKeyOfProject(pin("/repo")));
  });

  it("pinned projects come first, found ones not pinned after, each once", () => {
    const entries = projectEntries([pin("/srv/a"), pin("/repo/tf")], [found("/repo/tf", "/repo"), found("/other/iac", "/other")]);
    expect(entries.map((e) => `${e.b.root}|${e.source ?? "-"}`)).toEqual(["/srv/a|-", "/repo/tf|-", "/other/iac|/other"]);
  });
});

describe("filing things into the folders of the list", () => {
  const folders = [folder("a", "A"), folder("b", "B", "a"), folder("c", "C")];

  it("a file or a project drops on any folder and into the root; a folder not on itself, a descendant, or its own parent", () => {
    for (const kind of ["item", "project"] as const) {
      expect(dropAllowed(folders, "a", kind, "x")).toBe(true);
      expect(dropAllowed(folders, "", kind, "x")).toBe(true);
      expect(dropAllowed(folders, null, kind, "x")).toBe(false);
    }
    expect(dropAllowed(folders, "a", "folder", "a")).toBe(false);
    expect(dropAllowed(folders, "b", "folder", "a")).toBe(false);
    expect(dropAllowed(folders, "c", "folder", "a")).toBe(true);
    // B lies in A: the root is a different parent, so it takes it; no target takes nothing.
    expect(dropAllowed(folders, "", "folder", "b")).toBe(true);
    expect(dropAllowed(folders, null, "folder", "a")).toBe(false);
  });

  it("moving files and projects rewrites only their membership", () => {
    const members = { "item:/a.sh": "a", "project:local:/p": "c" };
    expect(moveMembers(members, ["item:/a.sh"], "b")).toEqual({ "item:/a.sh": "b", "project:local:/p": "c" });
    expect(moveMembers(members, ["item:/a.sh"], null)).toEqual({ "project:local:/p": "c" });
    expect(moveMembers(members, ["item:/missing.sh"], "a")).toEqual({ ...members, "item:/missing.sh": "a" });
  });

  it("removing a folder lifts its folders and contents into its parent, deleting nothing but the folder", () => {
    const nested = [folder("a", "A"), folder("b", "B", "a"), folder("c", "C"), folder("d", "D", "b")];
    const members = { "item:/in-b.sh": "b", "item:/in-a.sh": "a", [memberKeyOfProject(pin("/p"))]: "b" };
    const out = removeFolder(nested, members, "b");
    expect(out.folders).toEqual([folder("a", "A"), folder("c", "C"), folder("d", "D", "a")]);
    expect(out.members).toEqual({ "item:/in-b.sh": "a", "item:/in-a.sh": "a", [memberKeyOfProject(pin("/p"))]: "a" });
    // A root-held folder's contents come out to the root of the list.
    const root = removeFolder(nested, members, "a");
    expect(root.folders).toEqual([folder("b", "B", null), folder("c", "C"), folder("d", "D", "b")]);
    expect(root.members).toEqual({ "item:/in-b.sh": "b", [memberKeyOfProject(pin("/p"))]: "b" });
  });
});

describe("the library's own folder (ADR 0095)", () => {
  it("a root inside it is the library's; the folder itself, a sibling prefix, and empty are not", () => {
    expect(insideDir("/data/projects/infra", "/data/projects")).toBe(true);
    expect(insideDir("/data/projects/a/b/site.yml", "/data/projects")).toBe(true);
    // Either side may be written with backslashes, and the folder may end in one.
    expect(insideDir("C:\\data\\projects\\infra", "C:\\data\\projects\\")).toBe(true);
    expect(insideDir("C:/data/projects/infra", "C:\\data\\projects")).toBe(true);
    expect(insideDir("/data/projects", "/data/projects")).toBe(false);
    expect(insideDir("/data/projects-x/infra", "/data/projects")).toBe(false);
    expect(insideDir("/data/projects/infra", "")).toBe(false);
  });
});
