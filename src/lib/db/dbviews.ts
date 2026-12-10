// The icon of a database document in the strip of views (ADR 0090): a table, a
// console and an activity view each carry their own — a file keeps `file`, which
// is what every document of a connection had before. Pure, so the strip's choice
// is testable without mounting the page.

import type { IconName } from "../ui/icons";

/** The icon a database document's view shows in the strip of views. */
export function dbViewIcon(view: "console" | "activity" | "table"): IconName {
  if (view === "table") return "table";
  if (view === "console") return "database";
  return "activity";
}
