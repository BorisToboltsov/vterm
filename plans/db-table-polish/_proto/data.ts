// Temporary render page of the branch zcode/db-table-polish: a mock answer and
// the colour arithmetic behind the stills. Deleted before the PR.
import type { DbOutcome } from "#lib/types";
import type { Edits } from "#lib/db/dbedit";
import type { TableKeys } from "#lib/db/dbcatalog";
import { contrastRatio, mixHex } from "#lib/appearance/colormix.ts";
import type { UiPalette } from "#lib/appearance/themes.ts";

const T = "16400";
const col = (name: string, typeName: string, numeric: boolean, column: string) => ({ name, typeName, numeric, table: T, column, key: name === "id" });

/** `public.deployments` as PostgreSQL prints it. */
export const outcome: DbOutcome = {
  columns: [
    col("id", "int8", true, "1"),
    col("service", "varchar", false, "2"),
    col("status", "varchar", false, "3"),
    col("attempts", "int4", true, "4"),
    col("owner_id", "int8", true, "5"),
    col("created_at", "timestamptz", false, "6"),
    col("updated_at", "timestamp", false, "7"),
    col("planned_for", "date", false, "8"),
  ],
  rows: [
    ["1042", "api-gateway", "failed", null, "17", "2026-12-10 09:14:03.512+03", "2026-12-10 09:20:41", "2026-12-11"],
    ["1041", "billing-worker", "succeeded", "1", "17", "2026-12-10 08:02:11.09+03", "2026-12-10 08:04:37", "2026-12-11"],
    ["1040", "auth-service", "succeeded", "1", "4", "2026-12-09 23:41:57.001+03", "2026-12-09 23:43:02", "2026-12-18"],
    ["1039", "notifications", "failed", "3", "9", "2026-12-09 21:18:20.4+03", "2026-12-09 21:31:09", "2026-12-11"],
    ["1038", "api-gateway", "rolled_back", "4", "17", "2026-12-09 18:55:02+03", "2026-12-09 19:12:48", "2026-12-12"],
    ["1037", "search-index", "succeeded", "1", "4", "2026-12-09 16:30:44.77+03", "2026-12-09 16:34:10", "2026-12-18"],
    ["1036", "billing-worker", "succeeded", "2", "17", "2026-12-09 14:02:19+03", "2026-12-09 14:07:55", "2026-12-11"],
    ["1035", "auth-service", "succeeded", "1", "4", "2026-12-09 11:47:36+03", "2026-12-09 11:49:58", "2026-12-18"],
    ["1034", "notifications", "succeeded", "1", "9", "2026-12-09 10:21:08.3+03", "2026-12-09 10:22:41", "2026-12-11"],
    ["1033", "api-gateway", "succeeded", "1", "17", "2026-12-09 08:05:52+03", "2026-12-09 08:08:19", "2026-12-12"],
    ["1032", "search-index", "failed", "5", "4", "2026-12-08 23:59:13+03", "2026-12-09 00:14:27", "2026-12-11"],
    ["1031", "billing-worker", "succeeded", "1", "17", "2026-12-08 20:44:31+03", "2026-12-08 20:46:02", "2026-12-11"],
    ["1030", "auth-service", "succeeded", "1", "4", "2026-12-08 18:12:07+03", "2026-12-08 18:13:40", "2026-12-18"],
    ["1029", "notifications", "succeeded", "1", "9", "2026-12-08 15:38:55+03", "2026-12-08 15:40:12", "2026-12-11"],
  ],
  cut: [],
  truncated: false,
  affected: null,
  elapsedMs: 41,
  notices: [],
  error: null,
  read: true,
  tx: "none",
  backslashEscapes: false,
};

/** Four cells set in three rows, one row marked for deletion. */
export const edits: Edits = {
  set: { 0: { 2: "deploying", 3: "3" }, 2: { 6: "2026-12-10 11:00:00" }, 5: { 1: "billing-worker-v2" } },
  deleted: [3],
};

export const keys: TableKeys = {
  primary: ["id"],
  foreign: [{ name: "deployments_owner_id_fkey", columns: ["owner_id"], ref: { schema: "public", name: "users" }, refColumns: ["id"] }],
};

// ── Colour arithmetic ────────────────────────────────────────────────────────

const rgb = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const lin = (v: number) => {
  const s = v / 255;
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
};
const XYZ = [
  [0.4124, 0.3576, 0.1805],
  [0.2126, 0.7152, 0.0722],
  [0.0193, 0.1192, 0.9505],
];
function lab(hex: string): number[] {
  const c = rgb(hex).map(lin);
  const xyz = XYZ.map((row) => row[0] * c[0] + row[1] * c[1] + row[2] * c[2]);
  const w = [0.95047, 1.0, 1.08883];
  const f = (t: number) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  const [fx, fy, fz] = xyz.map((v, i) => f(v / w[i]));
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}

/** How far apart two colours are (CIE76): under 10 — hardly at a glance, 20 — clearly, 30 — different blocks. */
export const dE = (a: string, b: string): number => {
  const A = lab(a);
  const B = lab(b);
  return Math.hypot(A[0] - B[0], A[1] - B[1], A[2] - B[2]);
};

/** The accent as a solid mark: itself where it reads on both panels (3:1), else moved toward the text until it does. */
export function editedMark(ui: UiPalette): string {
  const reads = (x: string) => Math.min(contrastRatio(x, ui.panel)!, contrastRatio(x, ui.panelAlt)!) >= 3;
  let c = ui.accent;
  for (let p = 0; p <= 100 && !reads(c); p += 5) c = mixHex(ui.accent, ui.text, p);
  return c;
}

/** How far the tint of an edited cell is from the panel when the theme allows it. */
export const EDIT_VISIBLE = 22;

export interface EditedTint {
  tint: string;
  dE: number;
  text: number;
  /** How far the accent was moved toward the text, and how much of it the tint holds. */
  toward: number;
  alpha: number;
}

/**
 * The background of an edited cell: the accent over the panel, as far from the
 * panel as the theme's text allows — the text keeps AA on the tint where it had
 * it on the panel, and never loses what it had.
 */
export function editedTint(ui: UiPalette): EditedTint {
  // The text keeps AA on the tint where the accent at 15 % (the tint of today)
  // already leaves it AA; a theme whose text that tint takes under AA (Solarized
  // Light) loses no more than it loses today.
  const floor = Math.min(4.5, contrastRatio(ui.text, mixHex(ui.panel, ui.accent, 15))!);
  let best: EditedTint | null = null;
  for (let toward = 0; toward <= 100; toward += 5) {
    const c = mixHex(ui.accent, ui.text, toward);
    for (let alpha = 15; alpha <= 70; alpha += 5) {
      const tint = mixHex(ui.panel, c, alpha);
      const text = contrastRatio(ui.text, tint)!;
      if (text < floor) break;
      const d = dE(tint, ui.panel);
      const next = { tint, dE: d, text, toward, alpha };
      if (!best || d > best.dE + 0.5) best = next;
      if (d >= EDIT_VISIBLE) return next;
    }
  }
  return best ?? { tint: ui.panel, dE: 0, text: contrastRatio(ui.text, ui.panel)!, toward: 0, alpha: 0 };
}
