// The pure model of the Scenarios list (ADR 0091): one tree — the folders the
// user made (membership in the settings, files stay where they are), the
// projects pinned or found, an Ansible project's playbooks under it, and the
// loose recipes and playbooks. A filter flattens the list to what matches.
// Moving a thing changes only its membership; removing a folder lifts what it
// held into its parent. Pure, like the server tree's tree.ts.
import { folderName, type LibraryFolder, type ProjectBookmark } from "./bookmarks";
import { itemMatches, itemName, type FoundProject, type LibraryItem } from "./recipelib";

/** The key a project is known by in the list: its place, apart from any file path. */
export const projectKey = (b: ProjectBookmark): string => `${b.serverId ?? "local"}:${b.root}`;

/** Whether `root` lies under `dir` (either written with `\` or `/`), and is not the folder itself. */
export function insideDir(root: string, dir: string): boolean {
  if (!dir) return false;
  const norm = (p: string): string => p.replace(/\\/g, "/").replace(/\/+$/, "");
  const a = norm(root);
  const b = norm(dir);
  return a !== b && a.startsWith(`${b}/`);
}

/** The settings' key of a library file. */
export const memberKeyOfItem = (id: string): string => `item:${id}`;

/** The settings' key of a project. The namespaces differ, so a file path never poses as one. */
export const memberKeyOfProject = (b: ProjectBookmark): string => `project:${projectKey(b)}`;

/** A project as the list shows it: pinned, found in a source, or both. */
export interface ProjectEntry {
  b: ProjectBookmark;
  /** The source folder it was found in; null — pinned by hand. */
  source: string | null;
}

/** Every project of the list: pinned first, then found ones that are not pinned. */
export function projectEntries(pinned: readonly ProjectBookmark[], found: readonly FoundProject[]): ProjectEntry[] {
  const isPinned = (b: ProjectBookmark): boolean => pinned.some((p) => projectKey(p) === projectKey(b));
  return [
    ...pinned.map((b) => ({ b, source: null })),
    ...found
      .filter((p) => !isPinned({ kind: p.kind, root: p.root, serverId: null }))
      .map((p) => ({ b: { kind: p.kind, root: p.root, serverId: null }, source: p.source })),
  ];
}

export type LibRow =
  | { kind: "folder"; key: string; name: string; count: number; depth: number }
  | { kind: "project"; key: string; entry: ProjectEntry; name: string; depth: number }
  | { kind: "playbook"; key: string; file: string; parent: string; depth: number }
  | { kind: "item"; key: string; item: LibraryItem; depth: number };

/** What stands in the card: a loose item, a project, or one playbook of a project. */
export type Pick = { kind: "item"; id: string } | { kind: "project"; key: string } | { kind: "playbook"; parent: string; file: string } | null;

const byName = (a: { name: string }, b: { name: string }): number => a.name.localeCompare(b.name);

/**
 * The rows of the list. Without a query — the tree: folders, then projects,
 * then loose files, each level alphabetical; a collapsed folder or project
 * shows nothing of what it holds; an expanded Ansible project with no session
 * on its server shows one row that says so (`file: ""`). With a query — a flat
 * list of what matches (a project by its name, root or kind; a file through
 * `itemMatches`; a project's playbook by its file name, then under its
 * project's row). A member whose file or project is gone finds no pair and
 * makes no row.
 */
export function buildLibraryRows(args: {
  folders: readonly LibraryFolder[];
  members: Readonly<Record<string, string>>;
  projects: ProjectEntry[];
  items: readonly LibraryItem[];
  collapsed: ReadonlySet<string>;
  /** A project's playbook file names by `projectKey`; null — its place is not reachable. */
  playbooks: ReadonlyMap<string, string[] | null>;
  query: string;
}): LibRow[] {
  const { folders, members, projects, items, collapsed, playbooks } = args;
  const q = args.query.trim().toLowerCase();
  if (q) {
    const out: LibRow[] = [];
    for (const entry of [...projects].sort((a, b) => byName({ name: folderName(a.b.root) }, { name: folderName(b.b.root) }))) {
      const key = projectKey(entry.b);
      const name = folderName(entry.b.root);
      const matches = [name, entry.b.root, entry.b.kind].some((x) => x.toLowerCase().includes(q));
      const files = [...(playbooks.get(key) ?? [])].sort((a, b) => a.localeCompare(b)).filter((f) => f.toLowerCase().includes(q));
      if (!matches && !files.length) continue;
      out.push({ kind: "project", key, entry, name, depth: 0 });
      out.push(...files.map((file): LibRow => ({ kind: "playbook", key: `${key}:${file}`, file, parent: key, depth: 1 })));
    }
    out.push(
      ...items
        .filter((r) => itemMatches(r, args.query))
        .sort((a, b) => byName({ name: itemName(a) }, { name: itemName(b) }))
        .map((r): LibRow => ({ kind: "item", key: r.id, item: r, depth: 0 })),
    );
    return out;
  }

  // What each element is filed under: its member key, when it has one that names a folder.
  const placeOf = new Map<string, string | null>();
  for (const r of items) {
    const at = members[memberKeyOfItem(r.id)];
    placeOf.set(memberKeyOfItem(r.id), at !== undefined ? at : null);
  }
  for (const e of projects) {
    const key = memberKeyOfProject(e.b);
    const at = members[key];
    placeOf.set(key, at !== undefined ? at : null);
  }

  const projectRows = (list: ProjectEntry[], depth: number): LibRow[] =>
    list.flatMap((entry): LibRow[] => {
      const key = projectKey(entry.b);
      const head: LibRow = { kind: "project", key, entry, name: folderName(entry.b.root), depth };
      if (entry.b.kind !== "ansible" || collapsed.has(key)) return [head];
      const files = playbooks.get(key);
      if (files === undefined) return [head];
      if (files === null) return [head, { kind: "playbook", key: `${key}:-`, file: "", parent: key, depth: depth + 1 }];
      return [
        head,
        ...[...files].sort((a, b) => a.localeCompare(b)).map((file): LibRow => ({ kind: "playbook", key: `${key}:${file}`, file, parent: key, depth: depth + 1 })),
      ];
    });

  // The elements a folder of the list holds: those filed into it. Subfolders count their subtrees.
  const projectsIn = (id: string | null): ProjectEntry[] => projects.filter((e) => (placeOf.get(memberKeyOfProject(e.b)) ?? null) === id);
  const itemsIn = (id: string | null): LibraryItem[] => items.filter((r) => (placeOf.get(memberKeyOfItem(r.id)) ?? null) === id);
  const subtreeCount = (id: string): number => {
    let n = projectsIn(id).length + itemsIn(id).length;
    for (const f of folders.filter((x) => x.parent === id)) n += subtreeCount(f.id);
    return n;
  };

  const walk = (parent: string | null, depth: number): LibRow[] => {
    const out: LibRow[] = [];
    for (const f of folders.filter((x) => x.parent === parent).sort(byName)) {
      out.push({ kind: "folder", key: f.id, name: f.name, count: subtreeCount(f.id), depth });
      if (!collapsed.has(f.id)) out.push(...walk(f.id, depth + 1));
    }
    out.push(...projectRows([...projectsIn(parent)].sort((a, b) => byName({ name: folderName(a.b.root) }, { name: folderName(b.b.root) })), depth));
    out.push(
      ...itemsIn(parent)
        .sort((a, b) => byName({ name: itemName(a) }, { name: itemName(b) }))
        .map((r): LibRow => ({ kind: "item", key: r.id, item: r, depth })),
    );
    return out;
  };
  return walk(null, 0);
}

/**
 * Whether the drag may be dropped on `target`: a folder id, "" — the root of
 * the list, null — nowhere. A file or a project drops anywhere; a folder not
 * on itself, on a descendant, or on its own current parent (a move that would
 * change nothing).
 */
export function dropAllowed(folders: readonly LibraryFolder[], target: string | null, dragKind: "item" | "project" | "folder" | null, dragId: string | null): boolean {
  if (target === null || dragKind === null) return false;
  if (dragKind === "item" || dragKind === "project") return true;
  if (dragKind !== "folder" || !dragId) return false;
  const parentOf = (id: string): string | null => folders.find((f) => f.id === id)?.parent ?? null;
  if (parentOf(dragId) === target) return false;
  for (let at: string | null = target; at !== null; at = parentOf(at)) if (at === dragId) return false;
  return true;
}

/** The membership after `keys` are filed into `target` — null takes them out of every folder. */
export function moveMembers(members: Readonly<Record<string, string>>, keys: readonly string[], target: string | null): Record<string, string> {
  const out = { ...members };
  for (const key of keys) {
    if (target === null) delete out[key];
    else out[key] = target;
  }
  return out;
}

/**
 * The list without the folder: its subfolders and what it held move into its
 * parent (the root when it had none). Nothing goes but the folder's own record.
 */
export function removeFolder(folders: readonly LibraryFolder[], members: Readonly<Record<string, string>>, id: string): { folders: LibraryFolder[]; members: Record<string, string> } {
  const gone = folders.find((f) => f.id === id) ?? null;
  const nextFolders = folders
    .filter((f) => f.id !== id)
    .map((f) => (f.parent === id ? { ...f, parent: gone?.parent ?? null } : f));
  const out: Record<string, string> = {};
  for (const [key, at] of Object.entries(members)) {
    if (at === id) {
      if (gone?.parent) out[key] = gone.parent;
      continue;
    }
    out[key] = at;
  }
  return { folders: nextFolders, members: out };
}
