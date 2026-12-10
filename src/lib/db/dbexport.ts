// Copying an answer's rows in a format (ADR 0090): the one path of the
// console's «Copy as» button and the cell menu's item of that name — one
// clipboard write, one toast. The toast is the call the databases guard lists;
// any other `notify…` in this subsystem it stops.

import { writeClipboard } from "../app/clipboard";
import { t } from "../i18n";
import { notifySuccess } from "../stores/toasts.svelte";
import type { DbKind, DbOutcome } from "../types";
import { exportRows, type ExportFormat } from "./dbgrid";

/** The rows shown, in a format, onto the clipboard — and said so. `table` names the INSERT's table. */
export function copyExport(out: DbOutcome, format: ExportFormat, kind: DbKind, sessionId: string, table?: { schema: string | null; name: string }): void {
  void writeClipboard(exportRows(out, format, kind, table)).then(() =>
    notifySuccess(t("db.export.copied", { rows: out.rows.length }), { source: "db", sessionId }),
  );
}
