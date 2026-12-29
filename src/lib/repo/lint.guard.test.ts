// @vitest-environment node
//
// vterm's own lint rules (lint/vterm.js) hold the invariants that used to be
// text gates. `pnpm lint` runs them over the tree; this file proves each one is
// switched on and still catches the violation it exists for — and stays quiet on
// the compliant shape and on prose that merely names the anti-pattern. An
// exception that no longer suppresses anything fails the run, as a stale
// exemption failed the gates.

import { ESLint, type Linter } from "eslint";
import { assert, describe, expect, it } from "vitest";

const eslint = new ESLint({ cwd: process.cwd() });

async function lint(filePath: string, code: string): Promise<Linter.LintMessage[]> {
  const [result] = await eslint.lintText(code, { filePath });
  return result.messages;
}

/** The vterm rules (and unused-directive reports) the snippet trips. */
async function tripped(filePath: string, code: string): Promise<string[]> {
  const messages = await lint(filePath, code);
  const fatal = messages.find((m) => m.fatal);
  if (fatal) throw new Error(`${filePath}: ${fatal.message}`);
  return messages
    .map((m) => m.ruleId ?? (/Unused eslint-disable/.test(m.message) ? "unused-directive" : null))
    .filter((id): id is string => id !== null && (id.startsWith("vterm/") || id === "unused-directive"));
}

const svelte = (script: string, markup = "") => `<script lang="ts">\n${script}\n</script>\n${markup}\n`;

/** For each rule: shapes it must catch, and shapes it must leave alone. */
const CASES: Record<string, { bad: [string, string][]; good: [string, string][] }> = {
  layers: {
    bad: [
      ["src/lib/ui/zz_probe.ts", `import { tabsState } from "../stores/tabs.svelte";\nexport const x = tabsState;`],
      ["src/lib/ui/zz_probe.ts", `import { settings } from "../settings/settings.svelte";\nexport const x = settings;`],
      ["src/lib/ui/zz_probe.ts", `import { listen } from "@tauri-apps/api/event";\nexport const x = listen;`],
      ["src/lib/ui/zz_probe.ts", `import { hostOs } from "../api";\nexport const x = hostOs;`],
      // The one module at the root (types.ts) is as pure as a subsystem's.
      ["src/lib/zz_probe.ts", `import { tabsState } from "./stores/tabs.svelte";\nexport const x = tabsState;`],
      ["src/lib/api/zz_probe.ts", `import { settings } from "../settings/settings.svelte";\nexport const x = settings;`],
      ["src/lib/stores/zz_probe.svelte.ts", `import Modal from "../ui/Modal.svelte";\nexport const x = Modal;`],
      ["src/lib/ui/ZzProbe.svelte", svelte(`import Page from "../../routes/+page.svelte";`, "<Page />")],
      // The `#lib/…` subpath import (with its extension) is the same file as the relative path.
      ["src/lib/ui/zz_probe.ts", `import { tabsState } from "#lib/stores/tabs.svelte.ts";\nexport const x = tabsState;`],
      ["src/lib/stores/zz_probe.svelte.ts", `import Modal from "#lib/ui/Modal.svelte";\nexport const x = Modal;`],
      // An exception whose module imports nothing impure any more.
      ["src/lib/windows/appwindow.ts", `export const x = 1;`],
    ],
    good: [
      ["src/lib/ui/zz_probe.ts", `import type { Tab } from "../stores/tabs.svelte";\nexport type X = Tab;`],
      ["src/lib/ui/zz_probe.ts", `import { t } from "../i18n";\nimport { joinPath } from "../files/fspath";\nexport const x = [t, joinPath];`],
      ["src/lib/ui/zz_probe.ts", `import { joinPath } from "#lib/files/fspath.ts";\nexport const x = joinPath;`],
      ["src/lib/stores/zz_probe.svelte.ts", `import { settings } from "../settings/settings.svelte";\nexport const x = settings;`],
      // A layer folder is not a subsystem: its .ts is not held to purity.
      ["src/lib/actions/zz_probe.ts", `import { tabsState } from "../stores/tabs.svelte";\nexport const x = tabsState;`],
    ],
  },
  "invoke-in-api": {
    bad: [["src/lib/ui/ZzProbe.svelte", svelte(`import { Channel } from "@tauri-apps/api/core";\nvoid Channel;`)]],
    good: [["src/lib/api/zz_probe.ts", `import { Channel } from "@tauri-apps/api/core";\nexport const x = Channel;`]],
  },
  "invoke-in-call": {
    bad: [
      ["src/lib/api/zz_probe.ts", `import { invoke } from "@tauri-apps/api/core";\nexport const x = invoke;`],
      ["src/lib/api/zz_probe.ts", `import * as core from "@tauri-apps/api/core";\nexport const x = core;`],
      ["src/lib/api/zz_probe.ts", `export const x = () => import("@tauri-apps/api/core");`],
    ],
    good: [
      ["src/lib/api/call.ts", `import { invoke } from "@tauri-apps/api/core";\nexport const x = invoke;`],
      ["src/lib/api/zz_probe.ts", `import { Channel } from "@tauri-apps/api/core";\nexport const x = Channel;`],
    ],
  },
  "no-console": {
    bad: [
      ["src/lib/ui/zz_probe.ts", `export const x = () => console.log("here");`],
      ["src/lib/ui/ZzProbe.svelte", svelte(`console.error("boom");`)],
    ],
    good: [
      ["src/lib/ui/zz_probe.ts", `const console = { log: (s: string) => s };\nexport const x = console.log("mine");`],
      ["src/lib/ui/zz_probe.ts", `// console.log is what the rule forbids\nexport const x = "console.log";`],
    ],
  },
  "no-silent-catch": {
    bad: [
      ["src/lib/ui/zz_probe.ts", `export const x = (f: () => void) => {\n  try {\n    f();\n  } catch {\n    /* ignore */\n  }\n};`],
      ["src/lib/ui/zz_probe.ts", `export const x = (p: Promise<void>) => p.catch(() => {});`],
      ["src/lib/ui/zz_probe.ts", `export const x = (p: Promise<void>) => p.catch(() => undefined);`],
      ["src/lib/ui/zz_probe.ts", `export const x = (p: Promise<number>) => p.catch(() => null);`],
      ["src/lib/ui/zz_probe.ts", `export const x = (p: Promise<number>) => p.then((n) => n, () => {});`],
    ],
    good: [
      ["src/lib/ui/zz_probe.ts", `export const x = (f: () => number) => {\n  try {\n    return f();\n  } catch {\n    return 0;\n  }\n};`],
      ["src/lib/ui/zz_probe.svelte.ts", `import { swallow } from "../api/diag";\nexport const x = (p: Promise<void>) => p.catch(swallow("app", "do it"));`],
      ["src/lib/ui/zz_probe.ts", `export const x = (p: Promise<string>) => p.catch(() => "");`],
    ],
  },
  "diag-no-secret": {
    bad: [
      ["src/lib/ui/zz_probe.svelte.ts", `import { diag } from "../api/diag";\nexport const x = (password: string) => diag.warn("connection", "login", { password });`],
      ["src/lib/ui/zz_probe.svelte.ts", `import { diag } from "../api/diag";\nexport const x = (o: object) => diag.info("files", "saved", o as never);`],
      ["src/lib/ui/zz_probe.svelte.ts", `import { diag } from "../api/diag";\nexport const x = (o: object) => diag.info("files", "saved", { ...o });`],
      ["src/lib/ui/zz_probe.svelte.ts", `import { diag } from "../api/diag";\nexport const x = (apiKey: string) => diag.error("ai", \`key \${apiKey} refused\`);`],
      ["src/lib/ui/zz_probe.svelte.ts", `import { diagEvent } from "../api/diag";\nexport const x = (t: string) => diagEvent("info", "ai", "x", { accessToken: t });`],
    ],
    good: [
      ["src/lib/ui/zz_probe.svelte.ts", `import { diag } from "../api/diag";\nexport const x = (path: string, n: number) => diag.warn("files", "listing failed", { path, tokensIn: n });`],
      ["src/lib/ui/zz_probe.svelte.ts", `import { diag } from "../api/diag";\nexport const x = (e: string) => diag.warn("docker", \`poll failed: \${e}\`, undefined, { sid: "s" });`],
    ],
  },
  "opener-on-click": {
    bad: [["src/lib/ui/ZzProbe.svelte", svelte(`import { openUrl } from "@tauri-apps/plugin-opener";\nvoid openUrl;`)]],
    good: [["src/lib/stores/linkopen.svelte.ts", `import { openUrl } from "@tauri-apps/plugin-opener";\nexport const x = openUrl;`]],
  },
  "no-network": {
    bad: [
      ["src/lib/ui/zz_probe.ts", `export const x = () => fetch("https://example.com");`],
      ["src/lib/ui/zz_probe.ts", `export const x = () => window.fetch("https://example.com");`],
      ["src/lib/ui/zz_probe.ts", `export const x = () => new WebSocket("wss://example.com");`],
      ["src/lib/ui/zz_probe.ts", `export const x = () => navigator.sendBeacon("https://example.com");`],
    ],
    good: [["src/lib/ui/zz_probe.ts", `function fetch(n: number) { return n; }\nexport const x = fetch(1);`]],
  },
  "no-scratch-path": {
    bad: [
      ["src/lib/ui/zz_probe.ts", `export const p = "/tmp/vterm-realtest.conf";`],
      ["src/lib/ui/zz_probe.ts", "export const p = (n: string) => `/tmp/vterm-${n}.json`;"],
    ],
    good: [["src/lib/ui/zz_probe.ts", `// a diagnostic once read /tmp/vterm-realtest.conf\nexport const p = "C:\\\\Temp";`]],
  },
  "password-input": {
    bad: [["src/lib/ui/ZzProbe.svelte", svelte(`let v = $state("");`, `<input type="password" bind:value={v} />`)]],
    good: [["src/lib/ui/ZzProbe.svelte", svelte(`let v = $state("");`, `<input type="text" bind:value={v} />`)]],
  },
  "filter-field": {
    bad: [
      ["src/lib/ui/ZzProbe.svelte", svelte(`import { t } from "../i18n";`, `<input placeholder={t("tree.searchPlaceholder")} />`)],
      ["src/lib/ui/ZzProbe.svelte", svelte(`import { t } from "../i18n";`, `<input aria-label={t("jsonlog.filter")} />`)],
      ["src/lib/ui/ZzProbe.svelte", svelte("", `<input type="search" />`)],
    ],
    good: [
      ["src/lib/ui/ZzProbe.svelte", svelte(`import { t } from "../i18n";`, `<input placeholder={t("tree.newFolderName")} />`)],
      ["src/lib/ui/ZzProbe.svelte", svelte("", `<input type="text" />`)],
    ],
  },
  "hotkey-letter": {
    bad: [
      ["src/lib/ui/zz_probe.ts", `export const f = (e: KeyboardEvent) => e.ctrlKey && e.key === "r";`],
      ["src/lib/ui/zz_probe.ts", `export const f = (e: KeyboardEvent) => e.key.toLowerCase() === "k";`],
      ["src/lib/ui/zz_probe.ts", `export function f(e: KeyboardEvent) { switch (e.key) { case "a": return 1; } return 0; }`],
    ],
    good: [["src/lib/ui/zz_probe.ts", `// e.key === "r" used to be here\nexport const f = (e: KeyboardEvent) => e.key === "Enter";`]],
  },
  "submit-with-cr": {
    bad: [
      ["src/lib/ui/zz_probe.ts", "const enc = new TextEncoder();\nexport const f = (a: string[]) => enc.encode(`git ${a.join(\" \")}\\n`);"],
      ["src/lib/ui/zz_probe.ts", `const enc = new TextEncoder();\nexport const f = () => enc.encode("ls\\n");`],
    ],
    good: [["src/lib/ui/zz_probe.ts", `const enc = new TextEncoder();\nexport const f = () => enc.encode("ls\\r");`]],
  },
  "terminal-write": {
    bad: [["src/lib/ui/zz_probe.ts", `declare const invoke: (c: string) => void;\nexport const f = () => invoke("write_to_terminal");`]],
    good: [["src/lib/ui/zz_probe.ts", `// "write_to_terminal" goes through api/session.ts\nexport const f = 1;`]],
  },
  "highlight-stream": {
    bad: [
      ["src/lib/ui/zz_probe.ts", `import { applyHighlight } from "../terminal/highlight";\nexport const f = applyHighlight;`],
      ["src/lib/terminal/ZzProbe.svelte", svelte(`import { applyHighlight, compileRules } from "./highlight";`, "")],
    ],
    good: [
      ["src/lib/ui/zz_probe.ts", `import { createHighlighter } from "../terminal/highlight";\nexport const f = createHighlighter;`],
      ["src/lib/terminal/ZzProbe.svelte", svelte(`import { compileRules, createHighlighter } from "./highlight";`, "")],
      // A prose mention is not an import.
      ["src/lib/ui/zz_probe.ts", `// applyHighlight is for whole lines only\nexport const f = 1;`],
    ],
  },
  "overlay-z-index": {
    bad: [["src/lib/ui/ZzProbe.svelte", svelte("", `<div class="fixed inset-0 bg-black/50"></div>`)]],
    good: [["src/lib/ui/ZzProbe.svelte", svelte("", `<div class="fixed inset-0 z-40 bg-black/50"></div>`)]],
  },
  "type-scale": {
    bad: [
      ["src/lib/ui/ZzProbe.svelte", svelte("", `<span class="text-[13px] text-muted">x</span>`)],
      ["src/lib/ui/zz_probe.ts", `export const cls = "text-[0.8rem] text-muted";`],
    ],
    good: [["src/lib/ui/ZzProbe.svelte", svelte("", `<span class="text-meta text-muted">x</span>`)]],
  },
  "rem-sizes": {
    bad: [
      ["src/lib/ui/ZzProbe.svelte", svelte("", `<label class="flex h-[22px] items-center">x</label>`)],
      ["src/lib/ui/zz_probe.ts", `export const cls = "@wide:w-[104px] truncate";`],
    ],
    good: [
      ["src/lib/ui/ZzProbe.svelte", svelte("", `<label class="flex h-[1.375rem] items-center">x</label>`)],
      ["src/lib/ui/ZzProbe.svelte", svelte("", `<div class="rounded-[2px] w-[2px]">x</div>`)],
    ],
  },
  "micro-label": {
    bad: [
      ["src/lib/ui/ZzProbe.svelte", svelte("", `<h3 class="text-meta uppercase tracking-wide">x</h3>`)],
      // Classes between them do not hide it (the recordings' section header did).
      ["src/lib/ui/ZzProbe.svelte", svelte("", `<h3 class="truncate text-meta font-medium uppercase tracking-wide">x</h3>`)],
      ["src/lib/ui/ZzProbe.svelte", svelte("", `<h3 class="uppercase text-caption tracking-wide">x</h3>`)],
    ],
    good: [
      ["src/lib/ui/ZzProbe.svelte", svelte("", `<h3 class="text-caption uppercase tracking-wider">x</h3>`)],
      ["src/lib/ui/ZzProbe.svelte", svelte("", `<h3 class="truncate text-caption font-medium uppercase tracking-wider">x</h3>`)],
    ],
  },
  "motion-duration": {
    bad: [
      ["src/lib/ui/ZzProbe.svelte", svelte(`import { slide } from "svelte/transition";`, `<div transition:slide>x</div>`)],
      ["src/lib/ui/ZzProbe.svelte", svelte(`import { fade } from "svelte/transition";`, `<div in:fade={{ duration: 200 }}>x</div>`)],
    ],
    good: [
      [
        "src/lib/ui/ZzProbe.svelte",
        svelte(`import { slide } from "svelte/transition";\nimport { motion } from "./motion";`, `<div transition:slide={motion({ duration: 200 })}>x</div>`),
      ],
    ],
  },
  "locale-binding": {
    bad: [["src/lib/ui/ZzProbe.svelte", svelte(`import { settings } from "../settings/settings.svelte";`, `<select bind:value={settings.language}></select>`)]],
    good: [["src/lib/ui/ZzProbe.svelte", svelte(`import { settings } from "../settings/settings.svelte";`, `<select value={settings.language}></select>`)]],
  },
  "md-links": {
    bad: [["src/lib/ui/ZzProbe.svelte", svelte(`let html = $state("");`, `<!-- use:mdLinks is not on this element -->\n<div>{@html html}</div>`)]],
    good: [["src/lib/ui/ZzProbe.svelte", svelte(`import { mdLinks } from "../actions/mdlinks";\nlet html = $state("");`, `<div use:mdLinks>{@html html}</div>`)]],
  },
  "backdrop-no-close": {
    bad: [
      ["src/lib/ui/ZzProbe.svelte", svelte(`let open = $state(true);`, `<button class="absolute inset-0 bg-black/50" aria-label="x" onclick={() => (open = false)}></button>`)],
      ["src/lib/ui/ZzProbe.svelte", svelte(`const close = () => {};`, `<div class="absolute inset-0 bg-black/50" role="none" onclick={close}></div>`)],
    ],
    good: [
      [
        "src/lib/ui/ZzProbe.svelte",
        svelte("", `<!-- <button class="inset-0 bg-black/50"> -->\n<div class="absolute inset-0 bg-black/50" aria-hidden="true"></div>`),
      ],
    ],
  },
  "owned-imports": {
    bad: [
      ["src/lib/ui/ZzProbe.svelte", svelte(`import { setServerPathSync } from "../api";\nvoid setServerPathSync;`)],
      ["src/lib/files/SftpPanel.svelte", svelte(`import { transferStart } from "../api";\nvoid transferStart;`)],
      // Under an alias, and through a namespace.
      ["src/lib/ui/zz_probe.ts", `import { closeTab as drop } from "../stores/tabs.svelte";\nexport const x = drop;`],
      ["src/lib/ui/zz_probe.ts", `import * as api from "../api";\nexport const x = () => api.importBackup("/b", null, true);`],
      ["src/lib/stores/zz_probe.svelte.ts", `import { netcheckRun } from "../api";\nexport const x = netcheckRun;`],
      ["src/lib/files/SftpPanel.svelte", svelte(`import { sftpOpenAs } from "../api";\nvoid sftpOpenAs;`)],
      ["src/routes/+page.svelte", svelte(`import { openRestored } from "#lib/stores/tabs.svelte.ts";\nvoid openRestored;`)],
      // A monitoring section polling GPUs itself, or reading a process in a loop.
      ["src/lib/monitoring/MonGpu.svelte", svelte(`import { fetchLiveExtras } from "../api";\nvoid fetchLiveExtras;`)],
      ["src/lib/monitoring/MonitoringOverlay.svelte", svelte(`import { fetchProcessDetail } from "../api";\nvoid fetchProcessDetail;`)],
      // A database asked past its store: no question, no turn, no end with the tab (ADR 0080).
      ["src/lib/db/DbConsole.svelte", svelte(`import { dbQuery } from "../api/db";\nvoid dbQuery;`)],
      ["src/lib/db/DbPanel.svelte", svelte(`import { dbConnect } from "../api/db";\nvoid dbConnect;`)],
      // A second poller of the basic metrics — the status bar asking on its own timer.
      ["src/lib/monitoring/StatusBar.svelte", svelte(`import { fetchMetrics } from "../api";\nvoid fetchMetrics;`)],
      // A message slipped into the journal unmasked, or the list read past the store.
      ["src/lib/docker/DockerPanel.svelte", svelte(`import { noteJournal } from "../stores/journal.svelte";\nvoid noteJournal;`)],
      ["src/lib/notifications/JournalPanel.svelte", svelte(`import { journalList } from "../api/journal";\nvoid journalList;`)],
    ],
    good: [
      ["src/lib/stores/metricsfeed.svelte.ts", `import { fetchMetrics } from "../api";\nexport const x = fetchMetrics;`],
      ["src/lib/monitoring/MonitoringOverlay.svelte", svelte(`import { fetchLiveExtras } from "../api";\nvoid fetchLiveExtras;`)],
      ["src/lib/monitoring/MonProcesses.svelte", svelte(`import { fetchProcessDetail } from "../api";\nvoid fetchProcessDetail;`)],
      ["src/lib/page/pathsyncflow.svelte.ts", `import { setServerPathSync } from "../api";\nexport const x = setServerPathSync;`],
      ["src/lib/files/transferflow.ts", `import { transferStart } from "../api";\nexport const x = transferStart;`],
      ["src/lib/files/FileUserDialog.svelte", svelte(`import { sftpOpenAs } from "../api";\nvoid sftpOpenAs;`)],
      ["src/lib/ui/ZzProbe.svelte", svelte(`import { setServerNotes } from "../api";\nvoid setServerNotes;`)],
      ["src/lib/stores/toasts.svelte.ts", `import { noteJournal } from "./journal.svelte";\nexport const x = noteJournal;`],
      ["src/lib/stores/journal.svelte.ts", `import { journalList } from "../api/journal";\nexport const x = journalList;`],
    ],
  },
  "owned-writes": {
    bad: [
      ["src/lib/terminal/Terminal.svelte", svelte(`import { settings } from "../settings/settings.svelte";\nsettings.terminalLinks = "direct";`)],
      ["src/routes/+page.svelte", svelte(`import { settings } from "#lib/settings/settings.svelte.ts";\nconst silence = () => (settings.terminalFileLinks = "direct");\nvoid silence;`)],
      ["src/lib/ui/ZzProbe.svelte", svelte(`import { settings } from "../settings/settings.svelte";`, `<select bind:value={settings.terminalLinks}></select>`)],
    ],
    good: [
      ["src/lib/page/filelinkflow.svelte.ts", `import { settings } from "../settings/settings.svelte";\nexport const f = () => (settings.terminalFileLinks = "direct");`],
      ["src/lib/settings/SettingsPanel.svelte", svelte(`import { settings } from "./settings.svelte";`, `<select bind:value={settings.terminalLinks}></select>`)],
      ["src/lib/ui/ZzProbe.svelte", svelte(`import { settings } from "../settings/settings.svelte";\nconst on = $derived(settings.terminalLinks !== "off");\nvoid on;`)],
    ],
  },
  "theme-colors": {
    bad: [
      ["src/lib/ui/ZzProbe.svelte", svelte("", `<span class="text-amber-400">M</span>`)],
      // The helper as it was until v1.15: a class returned from a script lands in markup.
      ["src/lib/ui/zz_probe.ts", `export const color = (s: string) => (s === "M" ? "text-amber-400" : "text-muted");`],
      // The pinned button's class is no licence in a script (the connection dots, until v1.15).
      ["src/lib/ui/zz_probe.ts", `export const dot = "bg-green-500";`],
      ["src/lib/ui/ZzProbe.svelte", svelte("", `<span class="rounded bg-accent/10 text-white">x</span>`)],
    ],
    good: [
      ["src/lib/ui/ZzProbe.svelte", svelte("", `<button class="bg-green-600 text-white">Save</button>`)],
      ["src/lib/ui/ZzProbe.svelte", svelte("", `<button class="bg-danger text-white">Delete</button>`)],
      ["src/lib/ui/zz_probe.ts", `// was \`text-amber-400\` — a smudge on a cream panel\nexport const c = "text-warn"; // not text-green-400`],
    ],
  },
  "virtual-scroll": {
    bad: [
      [
        "src/lib/ui/ZzProbe.svelte",
        svelte(`import { windowRange } from "./virtuallist";\nconst w = windowRange(0, 1, 1, 1);`, `<!-- overflow-anchor: none -->\n<div class="overflow-auto">{w}</div>`),
      ],
    ],
    good: [
      [
        "src/lib/ui/ZzProbe.svelte",
        svelte(`import { windowRange } from "./virtuallist";\nconst w = windowRange(0, 1, 1, 1);`, `<div class="overflow-auto [overflow-anchor:none]">{w}</div>`),
      ],
    ],
  },
  "scan-blocks": {
    bad: [
      // The gates' helpers as CodeQL failed them — in tests, which it reads too.
      ["src/lib/ui/zz_probe.guard.test.ts", `export const strip = (s: string) => s.replace(/<!--[^]*?-->/g, "");`],
      ["src/lib/ui/zz_probe.guard.test.ts", `export const css = (s: string) => s.replace(/<style[^]*?<\\/style>/, "");`],
      ["src/lib/ui/zz_probe.guard.test.ts", `export const js = (s: string) => s.replace(/<script[^]*?<\\/script>/, "");`],
      ["src/lib/ui/zz_probe.ts", `export const tag = (s: string) => /<SCRIPT\\b/.exec(s);`],
      ["src/lib/ui/zz_probe.guard.test.ts", `export const esc = (s: string) => s.replace(/[.[\\]()]/g, "\\\\$&");`],
      ["scripts/zz_probe.mjs", `export const strip = (s) => s.replace(/<!--[\\s\\S]*?-->/g, "");`],
    ],
    good: [
      ["src/lib/ui/zz_probe.guard.test.ts", `export const markup = (s: string) => s.slice(s.lastIndexOf("</script>") + 9);`],
      ["src/lib/ui/zz_probe.guard.test.ts", `export const esc = (s: string) => s.replace(/[.*+?^\${}()|[\\]\\\\]/g, "\\\\$&");`],
      // Finding a comment is not cutting it (the markdown reader asks whether a line opens one).
      ["src/lib/ui/zz_probe.ts", `export const opens = (line: string) => /^\\s*<!--/.test(line);`],
      // Nor is a mutation that keeps the comment (a gate's self-test).
      ["src/lib/ui/zz_probe.guard.test.ts", `export const m = (s: string) => s.replace(/(\\s*<!-- Frame)/, "x$1");`],
      // A string that names the anti-pattern proves nothing.
      ["src/lib/ui/zz_probe.guard.test.ts", `export const doc = "s.replace(/<!--[^]*?-->/g, '')";`],
    ],
  },
  "paste-caret": {
    bad: [
      // cmPaste in EditorTab as it was: CRLF text lands shorter, the anchor past the end.
      [
        "src/lib/ui/zz_probe.ts",
        `declare const view: { dispatch(t: unknown): void };\nexport const paste = (from: number, text: string) =>\n  view.dispatch({ changes: { from, to: from, insert: text }, selection: { anchor: from + text.length } });`,
      ],
      ["src/lib/ui/zz_probe.ts", `let caret = 0;\nexport const f = (a: number, pasted: string) => (caret = a + pasted.length);\nvoid caret;`],
    ],
    good: [
      [
        "src/lib/ui/zz_probe.ts",
        `declare const view: { dispatch(t: unknown): void; state: { replaceSelection(t: string): unknown } };\nexport const paste = (text: string) => view.dispatch(view.state.replaceSelection(text));`,
      ],
    ],
  },
  "lazy-import": {
    bad: [
      ["src/lib/pipeline/yamldoc.ts", `import { parse } from "yaml";\nexport const p = parse;`],
      ["src/lib/editor/zz_probe.ts", `import * as Y from "yaml";\nexport const p = Y;`],
      ["src/lib/editor/zz_probe.ts", `export const load = () => import("yaml");`],
    ],
    good: [
      ["src/lib/pipeline/yamldoc.ts", `import type * as Y from "yaml";\nexport type T = typeof Y;\nexport const load = () => import("yaml");`],
      ["src/lib/editor/zz_probe.ts", `import type { Document } from "yaml";\nexport type D = Document;`],
      // The name of the package in prose is not an import.
      ["src/lib/editor/zz_probe.ts", `// the yaml package is loaded by yamldoc.ts\nexport const x = "yaml";`],
    ],
  },
  "forbidden-imports": {
    bad: [
      ["src/lib/stores/tabs.svelte.ts", `import { getWorkspace } from "./workspaces.svelte";\nexport const x = getWorkspace;`],
      ["src/lib/stores/tabs.svelte.ts", `import type { SessionChat } from "./aichat.svelte";\nexport type X = SessionChat;`],
      ["src/lib/stores/tabincoming.svelte.ts", `import { dropTab, type Tab } from "./tabs.svelte";\nexport const x: [unknown, Tab?] = [dropTab];`],
    ],
    good: [
      ["src/lib/stores/tabincoming.svelte.ts", `import type { Tab } from "./tabs.svelte";\nexport type X = Tab;`],
      // Prose in a comment is not a dependency.
      ["src/lib/stores/tabs.svelte.ts", `// a connection's files live in ./workspaces.svelte\nexport const x = 1;`],
    ],
  },
  "path-sync-mode": {
    bad: [
      ["src/lib/ui/zz_probe.ts", `declare const srv: { pathSync?: string } | undefined;\nexport const auto = srv?.pathSync === "auto";`],
      ["src/lib/ui/zz_probe.ts", `declare const srv: { pathSync?: string };\nexport const raw = String(srv.pathSync);`],
    ],
    good: [
      [
        "src/lib/ui/zz_probe.ts",
        `import { pathSyncMode } from "../pathsync/pathsync";\ndeclare const list: { pathSync?: string }[];\nexport const m = pathSyncMode(list.find(Boolean)?.pathSync);`,
      ],
    ],
  },
  "derived-no-create": {
    bad: [
      // DockPanel as it was: a restored tab's first file panel read this before the entry existed.
      ["src/lib/files/ZzProbe.svelte", svelte(`import { dockState, peekDockState } from "../stores/dockstate.svelte";\nlet { sessionId }: { sessionId: string } = $props();\nconst ctx = $derived(dockState(sessionId).k8sScope?.context ?? null);\nvoid ctx; void peekDockState;`)],
      ["src/lib/files/ZzProbe.svelte", svelte(`import { dockState, peekDockState } from "../stores/dockstate.svelte";\nlet { sessionId }: { sessionId: string } = $props();\nconst cwd = $derived.by(() => dockState(sessionId).cwd);\nvoid cwd; void peekDockState;`)],
      ["src/lib/files/ZzProbe.svelte", svelte(`import { dockState, peekDockState } from "../stores/dockstate.svelte";\nlet { sessionId }: { sessionId: string } = $props();\nvoid peekDockState;`, `<span>{dockState(sessionId).cwd}</span>`)],
    ],
    good: [
      ["src/lib/files/ZzProbe.svelte", svelte(`import { dockState, peekDockState } from "../stores/dockstate.svelte";\nlet { sessionId }: { sessionId: string } = $props();\nconst ctx = $derived(peekDockState(sessionId)?.k8sScope?.context ?? null);\nvoid ctx; void dockState;`)],
      // At init and in a handler the write is the component's own, not a derived's.
      ["src/lib/files/ZzProbe.svelte", svelte(`import { dockState, peekDockState } from "../stores/dockstate.svelte";\nlet { sessionId }: { sessionId: string } = $props();\nconst saved = dockState(sessionId).cwd;\nvoid saved; void peekDockState;`, `<button onclick={() => (dockState(sessionId).cwd = "/")}>x</button>`)],
    ],
  },
  "each-as-t": {
    bad: [["src/lib/ui/ZzProbe.svelte", svelte(`const tags = ["a"];`, `{#each tags as t}<span>{t}</span>{/each}`)]],
    good: [["src/lib/ui/ZzProbe.svelte", svelte(`const tags = ["a"];`, `{#each tags as tag}<span>{tag}</span>{/each}`)]],
  },
};

describe("vterm lint rules", () => {
  it("every rule of the plugin is switched on and has its cases here", async () => {
    const config = await eslint.calculateConfigForFile("src/lib/ui/zz_probe.ts");
    assert(config, "ESLint must resolve a config for source TypeScript files");
    const plugin = (config.plugins as Record<string, { rules: Record<string, unknown> }>).vterm;
    expect(Object.keys(plugin.rules).sort()).toEqual(Object.keys(CASES).sort());
  });

  for (const [name, { bad, good }] of Object.entries(CASES)) {
    it(`${name}: catches the shapes it exists for, and leaves the compliant ones alone`, async () => {
      for (const [file, code] of bad) {
        expect(await tripped(file, code), `${file}:\n${code}`).toContain(`vterm/${name}`);
      }
      for (const [file, code] of good) {
        expect(await tripped(file, code), `${file}:\n${code}`).toEqual([]);
      }
    });
  }

  it("leaves tests alone: fixtures name the violations on purpose", async () => {
    expect(await tripped("src/lib/zz_probe.test.ts", `export const p = "/tmp/vterm-x";`)).toEqual([]);
    // All but `scan-blocks`: CodeQL reads the tests, and fails the PR on a gate's regex.
    expect(await tripped("src/lib/zz_probe.test.ts", `export const s = (x: string) => x.replace(/<!--[^]*?-->/g, "");`)).toEqual([
      "vterm/scan-blocks",
    ]);
  });

  it("fails an exception that no longer suppresses anything", async () => {
    const stale = `// eslint-disable-next-line vterm/no-scratch-path -- was a diagnostic path\nexport const p = "/var/x";`;
    expect(await tripped("src/lib/ui/zz_probe.ts", stale)).toEqual(["unused-directive"]);
    const live = `// eslint-disable-next-line vterm/no-scratch-path -- a fixture path\nexport const p = "/tmp/x";`;
    expect(await tripped("src/lib/ui/zz_probe.ts", live)).toEqual([]);
  });
});
