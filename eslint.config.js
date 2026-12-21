// ESLint: the recommended sets for JS, TypeScript and Svelte, plus vterm's own
// rules (lint/vterm.js) — the invariants that used to be text gates. A rule that
// is switched off here says why; an exception inside the code is an
// `eslint-disable` comment with its reason, and one that suppresses nothing fails
// the run (reportUnusedDisableDirectives).

import js from "@eslint/js";
import { defineConfig } from "eslint/config";
import svelte from "eslint-plugin-svelte";
import ts from "typescript-eslint";
import vterm from "./lint/vterm.js";

const TESTS = ["**/*.test.ts", "**/*.spec.ts"];
const SOURCE = ["src/**/*.ts", "src/**/*.svelte"];
const MARKUP = ["src/**/*.svelte"];

/** One vterm rule on `files`, minus the modules that own what it guards. */
const own = (name, files, ignores = []) => ({
  files,
  ignores: [...TESTS, ...ignores],
  rules: { [`vterm/${name}`]: "error" },
});

export default defineConfig(
  { ignores: [".claude/", ".svelte-kit/", "build/", "coverage/", "node_modules/", "src-tauri/", "e2e/", "static/"] },
  { linterOptions: { reportUnusedDisableDirectives: "error", reportUnusedInlineConfigs: "error" } },

  js.configs.recommended,
  ts.configs.recommended,
  svelte.configs.recommended,
  {
    files: ["**/*.svelte", "**/*.svelte.ts"],
    languageOptions: { parserOptions: { parser: ts.parser, extraFileExtensions: [".svelte"] } },
  },
  {
    rules: {
      // TypeScript resolves names; the core rule knows neither DOM nor Node globals.
      "no-undef": "off",
      // Terminal output and file names are matched for control characters on purpose (ANSI, NUL).
      "no-control-regex": "off",
      "no-fallthrough": ["error", { allowEmptyCase: true }],
      "no-script-url": "error",
      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_", destructuredArrayIgnorePattern: "^_", ignoreRestSiblings: true },
      ],
      "@typescript-eslint/no-unused-expressions": ["error", { allowTernary: true }],
      // {@html} is held by vterm/md-links: markdown under use:mdLinks, the icon registry by name.
      "svelte/no-at-html-tags": "off",
      // A keyed {#each} recreates rows instead of reusing them — the terminal list must not
      // remount (INVARIANTS: «Центр — дерево областей»), so a key is a decision, not a default.
      "svelte/require-each-key": "off",
      // Maps and Sets inside functions are scratch, not state; reactive collections are chosen explicitly.
      "svelte/prefer-svelte-reactivity": "off",
      // A writable $derived is not deeply reactive: `bind:value={answers[i]}` would stop updating.
      "svelte/prefer-writable-derived": "off",
      // `{" "}` and quoted placeholders keep whitespace and quotes readable in markup.
      "svelte/no-useless-mustaches": "off",
    },
  },
  {
    files: TESTS,
    rules: {
      // Fixtures: u64 limits, aligned regexes of quoted source, loose mocks, javascript: URLs.
      "no-loss-of-precision": "off",
      "no-regex-spaces": "off",
      "no-script-url": "off",
      "@typescript-eslint/no-explicit-any": "off",
      "@typescript-eslint/no-this-alias": "off",
    },
  },

  { plugins: { vterm } },
  own("layers", ["src/lib/**/*.ts", "src/lib/**/*.svelte"]),
  own("invoke-in-api", SOURCE, ["src/lib/api/**"]),
  // Every rejected command is written by call() (ADR 0063): invoke is its alone.
  own("invoke-in-call", SOURCE, ["src/lib/api/call.ts"]),
  own("no-console", SOURCE),
  own("no-silent-catch", SOURCE),
  // The facade passes its callers' fields on; every caller is held here.
  own("diag-no-secret", SOURCE, ["src/lib/api/diag.ts"]),
  // Each of these opens a link on the user's click, after checking it.
  own("opener-on-click", SOURCE, [
    "src/lib/stores/linkopen.svelte.ts",
    "src/lib/actions/mdlinks.ts",
    "src/lib/app/HelpPanel.svelte",
    "src/lib/app/UpdatePanel.svelte",
  ]),
  own("no-network", SOURCE),
  own("no-scratch-path", SOURCE),
  own("password-input", MARKUP, ["src/lib/ui/PasswordInput.svelte"]),
  own("filter-field", MARKUP, ["src/lib/ui/FilterField.svelte"]),
  own("hotkey-letter", SOURCE, ["src/lib/app/appshortcuts.ts"]),
  own("submit-with-cr", SOURCE, ["src/lib/terminal/terminput.ts"]),
  own("terminal-write", SOURCE, ["src/lib/api/session.ts"]),
  own("highlight-stream", SOURCE, ["src/lib/terminal/highlight.ts"]),
  own("overlay-z-index", MARKUP),
  own("type-scale", SOURCE),
  own("rem-sizes", SOURCE),
  own("micro-label", SOURCE),
  own("motion-duration", MARKUP),
  own("locale-binding", MARKUP),
  own("md-links", MARKUP),
  own("backdrop-no-close", MARKUP),
  own("each-as-t", MARKUP),
  own("derived-no-create", SOURCE),
  own("path-sync-mode", SOURCE),
  own("theme-colors", SOURCE),
  own("virtual-scroll", MARKUP),
  own("paste-caret", SOURCE),
  // CodeQL reads tests and scripts too: the gates are where markup is cut from source.
  { files: [...SOURCE, "scripts/**/*.{js,mjs}", "lint/**/*.js"], rules: { "vterm/scan-blocks": "error" } },
  {
    files: SOURCE,
    ignores: TESTS,
    rules: {
      // A call one module owns, because the rule it keeps lives there.
      "vterm/owned-imports": [
        "error",
        {
          ...Object.fromEntries(
            ["dbConnect", "dbQuery", "dbApply", "dbCancel", "dbClose", "dbLocalList", "dbSaveLocal", "setServerDatabases", "dbForgetPassword"].map((name) => [
              name,
              {
                owners: ["src/lib/stores/db.svelte.ts"],
                why: "a database document runs one statement at a time, asks before lifting read-only and closes its connection with the tab — a second caller does neither (ADR 0080)",
              },
            ]),
          ),
          lspStart: {
            owners: ["src/lib/stores/lsp.svelte.ts"],
            why: "one language server per tab, folder and kind, stopped with the last editor and the tab — a second starter leaks servers (ADR 0079)",
          },
          formatRun: {
            owners: ["src/lib/editor/EditorTab.svelte"],
            why: "a format applies as one change after checking the buffer did not move on while the tool ran (ADR 0076)",
          },
          setServerPathSync: {
            owners: ["src/lib/page/pathsyncflow.svelte.ts"],
            why: "a server's path-sync answer is written by the form and by the path-sync question, nowhere else",
          },
          transferStart: {
            owners: ["src/lib/files/transferflow.ts"],
            why: "startTransfer asks before a file is replaced — a second starter replaces without asking (ADR 0025)",
          },
          transferResume: {
            owners: ["src/lib/files/transferflow.ts"],
            why: "resumeTransfer says why going on was refused and leaves the row — a second caller loses both (ADR 0060)",
          },
          importBackup: {
            owners: ["src/lib/servers/BackupSettings.svelte"],
            why: "an import writes the catalog the preview planned, after the user saw it",
          },
          startChat: {
            owners: ["src/lib/ai/AiChat.svelte", "src/lib/ai/AiQuickAsk.svelte"],
            why: "one AI turn at a time: each composer checks the chat first, and a raised question becomes a chip, never a send",
          },
          sftpOpenAs: {
            owners: ["src/lib/files/FileUserDialog.svelte"],
            why: "taking on another user is a question first: what the panel creates then belongs to them (ADR 0047)",
          },
          netcheckRun: {
            owners: ["src/lib/stores/netcheck.svelte.ts", "src/lib/netcheck/UtilNetCheck.svelte"],
            why: "a check runs from the store, with a stop handle; the tool only asks a server who it is",
          },
          dragOutBegin: {
            owners: ["src/lib/page/filedragflow.svelte.ts"],
            why: "files leave the app only through handToSystem, after dragOutBlocker said they can (ADR 0027)",
          },
          ciRun: {
            owners: ["src/lib/stores/ci.svelte.ts"],
            why: "every call to a forge goes through the CI store: its watches, its cache for the Git badges and its cleanup on close are one place (ADR 0069)",
          },
          // Scenarios (ADR 0071): a recipe reaches a server, a project's checks
          // run and a run's folder is made and removed only through the store.
          ...Object.fromEntries(
            ["recipeRun", "iacRun", "iacTemp", "iacRead", "iacCleanup", "recipeSave", "recipeDelete", "recipesScan"].map((name) => [
              name,
              {
                owners: ["src/lib/stores/scenarios.svelte.ts"],
                why: "a run's folder is removed when the run ends and when its tab closes, and the library is read again after a write: one place keeps both (ADR 0071)",
              },
            ]),
          ),
          fetchMetrics: {
            owners: ["src/lib/stores/metricsfeed.svelte.ts"],
            why: "one poll per session: the backend takes CPU% and rates from the previous call, so a second poller reads them over a fraction of a second",
          },
          fetchLiveExtras: {
            owners: ["src/lib/monitoring/MonitoringOverlay.svelte"],
            why: "GPUs and containers are polled only while their monitoring section is on screen (ADR 0052)",
          },
          fetchProcessDetail: {
            owners: ["src/lib/monitoring/MonProcesses.svelte"],
            why: "one process is read on a click, never in a poll loop (ADR 0052)",
          },
          // A tab between windows (ADR 0017, 0018): the trip and the offer are one flow's.
          ...Object.fromEntries(
            ["detachBegin", "detachCommit", "detachAbort", "takeHandoff", "declineHandoff", "announceWindow"].map((name) => [
              name,
              {
                owners: ["src/lib/page/windowflow.svelte.ts"],
                why: "a tab is held, snapshotted, handed over and let go in one order, and a window takes tabs only once it listens",
              },
            ]),
          ),
          // A sync run is the backend's (ADR 0058): started, and heard of, by its store alone.
          ...Object.fromEntries(
            ["sftpSyncStart", "syncRunOf"].map((name) => [
              name,
              {
                owners: ["src/lib/stores/syncjob.svelte.ts"],
                why: "a run is started once per plan and its end taken once — the store matches both to the job by run id",
              },
            ]),
          ),
          // The journal of notifications (ADR 0062): one for all the windows, the backend's.
          ...Object.fromEntries(
            ["journalNote", "journalList", "journalSummary", "journalMarkRead", "journalRemove", "journalClear", "journalConfigure"].map(
              (name) => [
                name,
                {
                  owners: ["src/lib/stores/journal.svelte.ts"],
                  why: "the journal store reads the list only while it is shown and takes every summary in revision order",
                },
              ],
            ),
          ),
          noteJournal: {
            owners: ["src/lib/stores/toasts.svelte.ts"],
            why: "a message enters the journal through notify, masked on the way — the journal is kept on disk",
          },
          closeTab: {
            owners: ["src/routes/+page.svelte"],
            why: "a tab closes through closeTabFully, which drops everything kept by its session id",
          },
          // The tabs of the previous launch: taken once, opened by the policy (ADR 0019).
          ...Object.fromEntries(
            ["takeSavedTabs", "startSavingTabs", "restoreSaved", "openRestored", "reopenWindows", "takeRestore"].map((name) => [
              name,
              {
                owners: ["src/lib/page/restoreflow.svelte.ts"],
                why: "the restore flow takes the slots once, writes the slot only after, and opens restored tabs only as waitReason allows",
              },
            ]),
          ),
          // What a tab printed and its conversation (ADR 0057): kept only past keepsContent.
          ...Object.fromEntries(
            ["tabContentSave", "tabContentLoad", "tabContentForget", "tabContentKeepOnly", "restoreChat"].map((name) => [
              name,
              {
                owners: ["src/lib/page/restoreflow.svelte.ts"],
                why: "what was printed reaches the disk only under restoreOutput and never for a production server — the restore flow asks keepsContent",
              },
            ]),
          ),
          // Where a tab was (ADR 0057): put back once, from a read slot.
          ...Object.fromEntries(
            ["restoreWorkspace", "restoreDockState"].map((name) => [
              name,
              {
                owners: ["src/lib/page/restoreflow.svelte.ts"],
                why: "a tab's files and dock come back from its parsed record, once, when the restore flow brings it back",
              },
            ]),
          ),
        },
      ],
      // A package the app carries only once it is needed (ADR 0068).
      "vterm/lazy-import": [
        "error",
        {
          yaml: {
            owner: "src/lib/pipeline/yamldoc.ts",
            why: "the YAML parser is loaded when a pipeline schema is first drawn, not with the app, and its options (alias cap, duplicate keys) are set in one place",
          },
          "@cfworker/json-schema": {
            owner: "src/lib/editor/yamlschema.ts",
            why: "the schema validator is loaded when a YAML file with a schema is first checked (ADR 0078)",
          },
          "@replit/codemirror-minimap": {
            owner: "src/lib/editor/minimap.ts",
            why: "the minimap is loaded when it is first switched on (ADR 0076)",
          },
          "@codemirror/lsp-client": {
            owner: "src/lib/editor/lspclient.ts",
            why: "the language server client is loaded when a language server is first started (ADR 0079)",
          },
        },
      ],
      // A setting one place decides: the Settings panel, and the question it silences.
      "vterm/owned-writes": [
        "error",
        {
          "settings.terminalLinks": {
            owners: ["src/lib/settings/SettingsPanel.svelte", "src/lib/stores/linkopen.svelte.ts"],
            why: "\"don't ask again\" is offered only where canSilence allows it — never for a link whose text names another site",
          },
          "settings.terminalFileLinks": {
            owners: ["src/lib/settings/SettingsPanel.svelte", "src/lib/page/filelinkflow.svelte.ts"],
            why: "only the answer to the file-link question silences it",
          },
        },
      ],
      "vterm/forbidden-imports": [
        "error",
        [
          {
            from: "src/lib/stores/tabs.svelte.ts",
            to: ["src/lib/stores/workspaces.svelte.ts", "src/lib/stores/aichat.svelte.ts"],
            why: "the centre holds connections; their files and chats sit above it, and closeTabFully ties them together",
          },
          {
            from: "src/lib/stores/tabincoming.svelte.ts",
            to: ["src/lib/stores/tabs.svelte.ts"],
            types: true,
            why: "the preview of a tab from another window cannot move the layout; the tab is placed once, when it arrives",
          },
        ],
      ],
    },
  },
);
