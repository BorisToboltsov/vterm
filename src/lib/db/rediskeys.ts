// The key tree of a Redis logical database (ADR 0099): folders by prefix, a
// folder only where at least two keys lie under its prefix (with the colon),
// and a chain of unambiguous nodes collapsed into one (`rate:` + `limit:` →
// `rate:limit:`). Keys without a colon stand at the top. In a folder a key is
// shown by the rest of its name; the full name stands in the hint and in the
// key's document.
//
// Pure model over a list of names: the index is read by the store (`SCAN`,
// never `KEYS`), kept in the window's memory and capped.

/** A folder of keys sharing a prefix (with its colon). */
export interface RedisFolder {
  kind: "folder";
  /** The prefix itself, `rate:limit:`. */
  prefix: string;
  /** Keys under it, the folder's own subtrees included. */
  total: number;
  tree: RedisTree;
}

/** A key, by its full name. */
export interface RedisKey {
  kind: "key";
  name: string;
}

export type RedisNode = RedisFolder | RedisKey;

/** The rows of one level: folders first, then keys, both by name. */
export interface RedisTree {
  folders: RedisFolder[];
  keys: RedisKey[];
}

/** How many rows of a level are drawn before «more»: a base may hold millions. */
export const KEY_STEP = 500;

/** The tree of `names` (unique, any order): folders where two keys share a
 *  prefix, single-child chains collapsed. */
export function redisTree(names: readonly string[]): RedisTree {
  return build([...new Set(names)].sort(), "");
}

function build(sorted: string[], prefix: string): RedisTree {
  const tree: RedisTree = { folders: [], keys: [] };
  let i = 0;
  while (i < sorted.length) {
    const rest = sorted[i].slice(prefix.length);
    const colon = rest.indexOf(":");
    if (colon < 0) {
      // No colon beyond the prefix: a key of this level.
      tree.keys.push({ kind: "key", name: sorted[i] });
      i++;
      continue;
    }
    const segment = rest.slice(0, colon);
    const at = `${prefix}${segment}:`;
    // Everything under `at` — the segment may also be a key of its own
    // (`rate` beside `rate:limit:x`).
    let j = i;
    const under: string[] = [];
    while (j < sorted.length) {
      const r = sorted[j].slice(prefix.length);
      if (r === segment) {
        tree.keys.push({ kind: "key", name: sorted[j] });
      } else if (r.startsWith(`${segment}:`)) {
        under.push(sorted[j]);
      } else {
        break;
      }
      j++;
    }
    if (under.length >= 2) {
      let inner = build(under, at);
      let deep = at;
      // Collapse while the folder holds nothing of its own and one folder
      // alone stands under it: `rate:` + `limit:` reads as `rate:limit:`.
      while (inner.keys.length === 0 && inner.folders.length === 1) {
        deep = inner.folders[0].prefix;
        const one = inner.folders[0].tree;
        inner = { folders: one.folders, keys: one.keys };
      }
      tree.folders.push({ kind: "folder", prefix: deep, total: under.length, tree: inner });
    } else {
      // One key alone: a row of this level, by its full name.
      for (const name of under) tree.keys.push({ kind: "key", name });
    }
    i = j;
  }
  return tree;
}

/** A key's row label inside `prefix`: the rest of its name. */
export const keyLabel = (name: string, prefix: string): string =>
  prefix && name.startsWith(prefix) ? name.slice(prefix.length) : name;

/** The names a tree shows on screen: the keys of every level cut to what it
 *  draws, and the open folders' levels under them — what the lazy read of the
 *  rows' types and TTLs asks for. */
export function shownKeys(tree: RedisTree, cut: (prefix: string) => number, isOpen: (prefix: string) => boolean): string[] {
  const walk = (level: RedisTree, prefix: string): string[] => {
    const names = level.keys.slice(0, cut(prefix)).map((k) => k.name);
    for (const f of level.folders) if (isOpen(f.prefix)) names.push(...walk(f.tree, f.prefix));
    return names;
  };
  return walk(tree, "");
}

/** The units a TTL is said with, as the language on screen spells them. */
export interface TtlUnits {
  sec: string;
  min: string;
  hour: string;
  day: string;
}

/** A TTL in milliseconds, as a few characters: `∞`, `45 s`, `23 min`, `14 h`, `3 d`.
 *  A negative answer is no expiry either: the server says -1 for none and -2
 *  for a key already gone. */
export function ttlText(ms: number | null, u: TtlUnits): string {
  if (ms === null || ms < 0) return "∞";
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s} ${u.sec}`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m} ${u.min}`;
  const h = Math.round(m / 60);
  if (h < 48) return `${h} ${u.hour}`;
  return `${Math.round(h / 24)} ${u.day}`;
}
