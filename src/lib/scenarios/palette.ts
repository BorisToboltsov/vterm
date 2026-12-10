// The palette's commands over the library (ADR 0093): one for each recipe and
// playbook — its name, what it is, its file, its description and folder folded
// into the match. Choosing one opens the Scenarios panel with the item picked
// and its servers from the last run; nothing is run — the card's own questions
// stand. Pure: the page owns the panel and the ask.

import type { CommandItem } from "../app/command";
import { itemName, type LibraryItem } from "./recipelib";

/** The most library commands the palette offers. */
export const MAX_PALETTE_ITEMS = 50;

/**
 * The commands of `items`, newest list first: ⌘K on a recipe or a playbook
 * opens it — `onpick` says which, and is the only effect.
 */
export function libraryCommands(
  items: readonly LibraryItem[],
  kindLabel: (item: LibraryItem) => string,
  onpick: (id: string) => void,
  group: string,
): CommandItem[] {
  return items.slice(0, MAX_PALETTE_ITEMS).map((r) => ({
    id: `scn:${r.id}`,
    title: itemName(r),
    subtitle: `${kindLabel(r)} · ${r.file}`,
    icon: r.kind === "recipe" ? "script" : "gearPlay",
    group,
    keywords: `${r.kind === "recipe" ? (r.meta?.description ?? "") : r.description} ${r.dir}`,
    run: () => onpick(r.id),
  }));
}
