<script lang="ts">
  import { writtenByCall } from "../api/call";
  import { orNull, swallow, swallowed } from "../api/diag";
  import { onDestroy, onMount } from "svelte";
  import { tooltip } from "../actions/tooltip";
  import { Terminal, type IDecoration, type IDisposable, type IMarker } from "@xterm/xterm";
  import { FitAddon } from "@xterm/addon-fit";
  import { WebglAddon } from "@xterm/addon-webgl";
  import { SearchAddon } from "@xterm/addon-search";
  import { SerializeAddon } from "@xterm/addon-serialize";
  import { listen, type UnlistenFn } from "@tauri-apps/api/event";
  import "@xterm/xterm/css/xterm.css";
  import { debounce } from "../ui/util";
  import { parseOsc7, parseOsc9 } from "./osc";
  import Icon from "../ui/Icon.svelte";
  import { t } from "../i18n";
  import { dismissToast, notifyError, notifyInfo, notifySuccess } from "../stores/toasts.svelte";
  import { clickLink, terminalLinkGate, terminalLinkHandler } from "../stores/linkopen.svelte";
  import { modifierHeld } from "../stores/linkhint.svelte";
  import { createFileLinks, type FileLinks, type SavedBlock } from "./filelinkprovider";
  import { createUrlLinks } from "./urllinks";
  import type { FileLinkTarget } from "./termfiles";
  import { buildMatcher, contextSnippet, findMatchRows, matchCountLabel } from "./search";
  import {
    isAppShortcut,
    isFindChord,
    isHistoryChord,
    isMacHistoryChord,
    isPlainCtrlVChord,
    isTermCopyChord,
    isTermPasteChord,
  } from "../app/appshortcuts";
  import { compileRules, createHighlighter, type Highlighter } from "./highlight";
  import { toLogEntry, type JsonLogEntry } from "./jsonlog";
  import JsonLogView from "./JsonLogView.svelte";
  import CommandHistory from "./CommandHistory.svelte";
  import TerminalPasteDialog from "./TerminalPasteDialog.svelte";
  import ContextMenu from "../ui/ContextMenu.svelte";
  import type { MenuItem, OpenMenu } from "../ui/ctxmenu";
  import { ctrlVPastes, rightClickEffect } from "./termmouse";
  import { recentUniqueCommands, mergeCommands, createCommandCapture } from "./history";
  import {
    completionEligible,
    completionOutcome,
    completionToastKind,
    adaptiveCompletionDelay,
    historySuggestion,
    isAcceptSuggestionKey,
    isModifierOnlyKey,
    isRequestAiKey,
    remainingAiDelay,
    reusableAiSuffix,
    truncateGhost,
    type Suggestion,
    type CompletionProblem,
  } from "./autocomplete";
  import {
    COMPLETION_TAIL_LINES,
    COMPLETION_MIN_CHARS,
    completionCacheKey,
    completionConsentKey,
    completionHasProject,
    completionHasTail,
    completionUserMessage,
    declineCompletionConsent,
    grantCompletionConsent,
    hasCompletionConsent,
    isCompletionDeclined,
    lineSafeForCompletion,
    type CompletionHandle,
    type CompletionInput,
  } from "../ai/aicomplete";
  import { completionEndpoint, completionReady } from "../ai/ai";
  import { collectCompletionProjectContext, localProjectPathSuffix, localProjectTargetSuffix, projectFilesMatchShell, type CompletionProjectContext } from "../ai/completioncontext";
  import { recordCompletionStat } from "../ai/completionstats.svelte";
  import { describeAiError } from "../ai/aierror";
  import AiInlineConsentDialog from "../ai/AiInlineConsentDialog.svelte";
  import {
    attachSession,
    closedEvent,
    connectSession,
    localList,
    localSubmittedCwd,
    readLocalText,
    onSessionSubmit,
    openLocalTerminal,
    outputEvent,
    phaseEvent,
    authEvent,
    readShellHistory,
    resizePty,
    sftpList,
    sftpReadText,
    shellUser,
    startCompletion,
    watchLocalSubmits,
    writeToTerminal,
  } from "../api";
  import type { ConnPhase } from "../connect/connphase";
  import type { AuthPromptRequest, TabLogin } from "../types";
  import type { TermSnapshot } from "../windows/tabhandoff";
  import { cutBlocks, RESTORE_SCROLLBACK, separatorLine } from "../tabs/tabcontent";
  import type { RestoredOutput } from "../stores/tabs.svelte";
  import { accumulatePinch } from "./termzoom";
  import { resolveLocalShell } from "./localshell";
  import { cdShellKind, type CdShell } from "../pathsync/cdterminal";
  import { hostEnv } from "../stores/hostenv.svelte";
  import { settings, activeTerminalTheme, activeFontFamily, activeFontSize } from "../settings/settings.svelte";
  import { terminalBackground, type ProdTint } from "../appearance/prodtint";
  import { readClipboard, writeClipboard } from "../app/clipboard";
  import { textLines } from "../ai/aicontext";
  import { isMultilinePaste, transformTerminalPaste } from "./termpaste";

  type Status = "connecting" | "connected" | "closed" | "error";

  let {
    sessionId,
    serverId,
    login,
    secret,
    remember,
    local = false,
    pasteShell = "posix",
    tint = null,
    prod = false,
    noAi = false,
    focusOnConnect = true,
    adopt = null,
    replay = null,
    startDir = null,
    shellCwd = null,
    waiting = false,
    onadopted,
    onadoptfailed,
    onstatus,
    onphase,
    onauthprompt,
    onresize,
    onactivity,
    onoutput,
    oncwd,
    onExplain,
    onAskInline,
    onselection,
    onlocalshell,
    onviewmode,
    onfilelink,
    filelinkDirs = true,
    onkeys,
    ongrouphistory,
    onscreen,
  }: {
    sessionId: string;
    serverId: string;
    /** Which login of the server it connects with (ADR 0074); absent — the default. */
    login?: TabLogin;
    secret: string | null;
    remember: boolean;
    /** Local-shell PTY tab instead of an SSH connection. */
    local?: boolean;
    /** Dialect of the prompt receiving a transformed multi-line paste. */
    pasteShell?: CdShell;
    /** Background tint of a prod session (prodtint.ts); null = theme as is. */
    tint?: ProdTint | null;
    /** The server carries a prod tag — AI completion is off unless allowed in settings. */
    prod?: boolean;
    /** The server is `noAi`: the AI completion must not send anything. */
    noAi?: boolean;
    /** Take the keyboard once the session connects. Only the pane in focus does
     *  (v1.2): a terminal reconnecting in the pane next to it must not pull the
     *  cursor out from under whatever the user is typing. Read at connect time. */
    focusOnConnect?: boolean;
    /**
     * The tab came from another window (ADR 0017): its session is already live.
     * Instead of connecting, the terminal replays this snapshot and takes the
     * session over. Read once, at mount.
     */
    adopt?: TermSnapshot | null;
    /**
     * What the terminal showed at the end of the previous launch (v1.36, ADR
     * 0057 — kept only under `restoreOutput`): replayed first, under a line
     * that says so, and then the session opens as any other. Read once, at mount.
     */
    replay?: RestoredOutput | null;
    /** Local tabs: the folder to start the shell in (where it was at the end of
     *  the previous launch); the backend takes it only if it still exists. */
    startDir?: string | null;
    /** Trusted shell cwd from OSC 7 / OSC 9;9 or the local process. */
    shellCwd?: string | null;
    /**
     * The tab came back from the previous launch and waits for its button
     * (ADR 0019): the terminal mounts — the list of terminals is flat — but
     * opens no session. Opening it is a reconnect, which mounts a new terminal.
     * Read once, at mount.
     */
    waiting?: boolean;
    /** The session was taken over — the tab is this window's now. */
    onadopted?: () => void;
    /** It could not be: the tab stays with the window that was giving it up. */
    onadoptfailed?: (reason: string) => void;
    onstatus?: (status: Status, detail?: string) => void;
    /** Reports SSH connection-phase progress for the connecting overlay. */
    onphase?: (phase: ConnPhase) => void;
    /** The server asked login questions vterm can't answer itself (SSH only). */
    onauthprompt?: (req: AuthPromptRequest) => void;
    /** Reports the live terminal grid size (used for the recording header). */
    onresize?: (cols: number, rows: number) => void;
    /** Fired on user keystrokes (used to re-arm the recording idle timer). */
    onactivity?: () => void;
    /** Fired when the session produces output (used to keep the idle screensaver
     *  from covering a terminal that's actively printing — the "no output" rule). */
    onoutput?: () => void;
    /** The shell's cwd, parsed from an OSC 7 sequence (shell integration). */
    oncwd?: (path: string) => void;
    /** Hand the current selection to the AI assistant (Phase 41). Omitted when the
     *  assistant is unavailable, which also hides the menu item. */
    onExplain?: (selection: string) => void;
    /** `?` at an empty prompt opens the quick-ask overlay. Omitted when the
     *  assistant is unavailable or the prefix is disabled in settings. */
    onAskInline?: () => void;
    /** Lines in the current selection (0 = none) — drives the session bar's "Ask
     *  AI" and the AI chat's "what will be sent" caption. */
    onselection?: (lines: number) => void;
    /** Local tabs only: which `cd` dialect the spawned shell speaks, reported once
     *  at spawn so two-way follow can build a correct command (Phase 39.4). */
    onlocalshell?: (kind: CdShell) => void;
    /** Raw (false) ↔ structured table (true) — the session bar in +page.svelte
     *  shows the switch, the terminal owns the state and the parsed entries. */
    onviewmode?: (structured: boolean) => void;
    /** A file link in the output was clicked (v1.24, ADR 0035). Omitted where
     *  the output is no file of this session's — a shell inside a container —
     *  which leaves the output without file links. */
    onfilelink?: (target: FileLinkTarget) => void;
    /** Folders are links too: the file panel can show them (it is not hidden). */
    filelinkDirs?: boolean;
    /**
     * Keys mode of synchronous input (ADR 0064): this terminal is the one typed
     * into, and what it is given goes on to the group. Only the terminal in focus
     * gets it; every other terminal leaves it unset.
     */
    onkeys?: (data: string) => void;
    /** This terminal is in a synchronous-input group: ⌘R opens the group's history, not its own. */
    ongrouphistory?: () => void;
    /** The buffer on screen changed: a full-screen program started or ended. */
    onscreen?: (screen: "normal" | "alternate") => void;
  } = $props();

  let container: HTMLDivElement;
  let term: Terminal;
  let fit: FitAddon;
  // The theme as this terminal paints it: a prod session's background is tinted.
  // One source for xterm's canvas AND the container's padding strip (markup
  // below), so the inset around the text matches the canvas instead of the panel.
  function paintedTheme() {
    const th = activeTerminalTheme();
    return { ...th, background: terminalBackground(th.background ?? "", tint) };
  }
  const termBg = $derived(paintedTheme().background ?? "");
  let webgl: WebglAddon | undefined;
  let serializer: SerializeAddon | undefined;
  let observer: ResizeObserver;
  let pendingPaste = $state<string | null>(null);
  let safePaste = $state(false);

  // ── Handing the tab to another window (ADR 0017) ───────────────────────────
  // Output events seen since this terminal started listening. The backend holds
  // the session's output while the tab moves and says how many events it sent
  // before the hold; once that many arrived (and xterm parsed them) the buffer
  // holds everything up to the hold, and nothing after it.
  let received = 0;
  let awaited: { count: number; arrived: () => void } | null = null;
  // An adopted terminal keeps the grid its snapshot was taken at until the
  // snapshot is written: replayed at another width, its lines would wrap
  // differently and the cursor would land elsewhere.
  let replaying = false;

  /**
   * What is kept of this terminal across a restart (v1.36, ADR 0057): the last
   * `RESTORE_SCROLLBACK` rows and the screen of the normal buffer, without the
   * modes — a program full-screen at the time (an editor, `top`) is not
   * replayed into the next session's shell. Null while it is still replaying.
   */
  export async function keepsake(): Promise<TermSnapshot | null> {
    if (!term || !serializer || replaying) return null;
    await new Promise<void>((parsed) => term.write("", parsed));
    const length = term.buffer.normal.length;
    const kept = Math.min(length, RESTORE_SCROLLBACK + term.rows);
    return {
      cols: term.cols,
      rows: term.rows,
      data: serializer.serialize({ scrollback: RESTORE_SCROLLBACK, excludeAltBuffer: true, excludeModes: true }),
      commands: [...capturedCommands],
      lines: kept,
      fileBlocks: cutBlocks(fileLinks?.blocks() ?? [], length, kept),
    };
  }

  /**
   * The terminal as another window can restore it: screen, scrollback, colours
   * and modes. `sent` is the number of output events the backend sent before it
   * started holding; resolves null if they do not all arrive in `timeoutMs`
   * (the handoff is then rolled back, never done on a partial buffer).
   */
  export async function snapshot(sent: number, timeoutMs = 3000): Promise<TermSnapshot | null> {
    if (!term || !serializer) return null;
    if (received < sent) {
      const caughtUp = await new Promise<boolean>((resolve) => {
        const timer = setTimeout(() => {
          awaited = null;
          resolve(false);
        }, timeoutMs);
        awaited = {
          count: sent,
          arrived: () => {
            clearTimeout(timer);
            resolve(true);
          },
        };
      });
      if (!caughtUp) return null;
    }
    // xterm parses what it is given asynchronously; the callback of an empty
    // write runs once everything queued before it is in the buffer.
    await new Promise<void>((parsed) => term.write("", parsed));
    return {
      cols: term.cols,
      rows: term.rows,
      data: serializer.serialize(),
      commands: capturedCommands,
      lines: term.buffer.active.length,
      fileBlocks: fileLinks?.blocks() ?? [],
    };
  }
  let flashing = $state(false);
  const unlisten: UnlistenFn[] = [];
  const encoder = new TextEncoder();

  // ── Full-buffer search (Phase 10) ──────────────────────────────────────────
  // The SearchAddon handles scroll-to-match + highlight decorations; the pure
  // helpers in search.ts power "copy match with context". Gated by settings so
  // the master toggle returns the terminal to its plain behaviour.
  let searchAddon: SearchAddon | undefined;
  let searchInput = $state<HTMLInputElement>();
  // Match options live in settings (remembered across opens, tabs and restarts).
  const opts = $derived(settings.searchOptions);
  const search = $state({
    open: false,
    query: "",
    index: -1,
    count: 0,
  });
  const searchEnabled = $derived(settings.smartLogs.enabled);
  const countLabel = $derived(matchCountLabel(search.index, search.count));
  // In regex mode, a malformed pattern matches nothing — surface that instead of
  // failing silently (mirrors the highlight-rules editor).
  const searchInvalid = $derived(
    opts.regex &&
      search.query.length > 0 &&
      buildMatcher(search.query, {
        regex: true,
        caseSensitive: opts.caseSensitive,
        wholeWord: opts.wholeWord,
      }) === null,
  );

  // ── Ctrl+R command-history overlay (Phase 23) ──────────────────────────────
  // Reverse-search over the session's shell history file (read on open via the
  // backend). Gated by settings.historySearch; when off, Ctrl+R passes through to
  // the remote shell's own reverse-search. Accepting a command clears the current
  // prompt line and types it (no newline) — the user reviews and runs it.
  const historyEnabled = $derived(settings.historySearch);
  let history = $state({
    open: false,
    loading: false,
    error: null as string | null,
    items: [] as string[],
  });

  // Client-side capture (source A): commands typed in this session, newest-first,
  // so the Ctrl+R list has the current session's history before the shell flushes
  // its file on exit. Fed from `term.onData`; merged above the file history.
  const capture = createCommandCapture();
  let capturedCommands: string[] = [];
  const CAPTURE_CAP = 500;

  function recordTyped(data: string) {
    for (const cmd of capture.feed(data)) {
      capturedCommands = [cmd, ...capturedCommands.filter((c) => c !== cmd)].slice(0, CAPTURE_CAP);
    }
  }

  // ── Inline completion (v1.37) ───────────────────────────────────────────────
  // Ghost text after the cursor: the user's own history first (offline, instant),
  // then the model for the rest. Accepting writes only the suffix into the shell
  // line; Enter still runs exactly what was typed.
  let connected = false;
  let ghost = $state<Suggestion | null>(null);
  let ghostDecoration: IDecoration | undefined;
  let ghostMarker: IMarker | undefined;
  let completionHandle: CompletionHandle | undefined;
  let completionHandleEndpointId: string | null = null;
  let completionTimer: ReturnType<typeof setTimeout> | undefined;
  let thinkingTimer: ReturnType<typeof setTimeout> | undefined;
  let thinkingToastId: string | null = null;
  let refreshGen = 0;
  let completionFailureNotified = false;
  let completionError: string | null = null;
  let lastInputAt = Date.now();
  let typingStreak = 0;
  let aiAttemptedLine: string | null = null;
  /** The user asked for the AI (Ctrl+Shift+Space): skip history until the line
   *  changes, so a history match cannot overwrite the AI answer. */
  let preferAi = false;
  let completionPending = $state(false);
  let lastAiCandidate: { line: string; suffix: string; endpointId: string | null; model: string | null; scope: string; cwd: string | null; expiresAt: number } | null = null;
  let inlineConsent = $state<CompletionInput | null>(null);
  let inlineConsentExplicit = false;
  /** The shell's history file, loaded once per session and merged with the live
   *  capture on every lookup. */
  let autoCompleteHistory: string[] = [];
  let autoCompleteHistoryPromise: Promise<void> | null = null;
  /** Suffixes by request shape: a line typed again is answered from memory. */
  const completionCache = new Map<string, string>();
  const COMPLETION_CACHE_MAX = 100;

  const autoCompleteOn = $derived(settings.ai.inlineComplete !== "off");
  const aiCompleteOn = $derived(
    settings.ai.inlineComplete === "ai" || settings.ai.inlineComplete === "both",
  );
  const endpoint = $derived(completionEndpoint(settings.ai));
  const aiCompleteAllowed = $derived(
    aiCompleteOn &&
      !noAi &&
      (!prod || settings.ai.inlineCompleteOnProd) &&
      completionReady(settings.ai),
  );
  const completionConsent = $derived(
    completionConsentKey(sessionId, endpoint?.id, settings.ai.inlineCompleteContext),
  );

  /** The line as the shell shows it: what was typed, whether the cursor is at
   *  its end, and whether the line was edited only by typing (arrows, Tab and
   *  Ctrl-A/E make the capture unreliable — then no suggestion). */
  function promptLineState(): { typed: string; atEnd: boolean; clean: boolean } | null {
    if (!term) return null;
    const buf = term.buffer.active;
    if (buf.type !== "normal") return null;
    const line = buf.getLine(buf.baseY + buf.cursorY);
    if (!line) return null;
    // `translateToString` takes cell columns, so a wide glyph in the prompt
    // (powerline, emoji) does not shift the cut the way a string slice would.
    const before = line.translateToString(false, 0, buf.cursorX);
    const peek = capture.peek();
    // A right prompt (zsh RPROMPT, p10k) paints text after the cursor; what
    // matters is that the *typed* text ends at the cursor, not that the row does.
    // The same check lets a line that was only navigated (End, arrows back to the
    // end) still complete: the capture's text matches what the shell shows.
    const atEnd = peek.line.length > 0 && before.endsWith(peek.line);
    return { typed: peek.line, atEnd, clean: !peek.dirty || atEnd };
  }

  /** `?` at an empty, untouched prompt — the quick-ask leader. The prompt itself
   *  is not in the capture, so an empty capture means nothing typed on this line. */
  function atEmptyPrompt(): boolean {
    if (!term || term.buffer.active.type !== "normal" || term.hasSelection()) return false;
    const peek = capture.peek();
    return peek.line === "" && !peek.dirty;
  }

  function clearGhost() {
    if (completionHandle) recordCompletionStat(completionHandleEndpointId, "canceled");
    refreshGen++;
    preferAi = false;
    completionPending = false;
    stopThinkingIndicator();
    aiAttemptedLine = null;
    completionHandle?.cancel();
    completionHandle = undefined;
    completionHandleEndpointId = null;
    if (completionTimer) clearTimeout(completionTimer);
    completionTimer = undefined;
    ghostDecoration?.dispose();
    ghostDecoration = undefined;
    ghostMarker?.dispose();
    ghostMarker = undefined;
    ghost = null;
  }

  function stopThinkingIndicator() {
    if (thinkingTimer) clearTimeout(thinkingTimer);
    thinkingTimer = undefined;
    if (thinkingToastId) dismissToast(thinkingToastId);
    thinkingToastId = null;
  }

  /** Draw the suffix after the cursor. The decoration starts one cell later so
   *  it never covers the cursor (block or bar) with ghost text. */
  function showGhost(s: Suggestion): boolean {
    if (!term) return false;
    const buf = term.buffer.active;
    const cursorX = buf.cursorX;
    const gap = 1;
    const x = cursorX + gap;
    const room = term.cols - x;
    if (room <= 0) return false;
    const display = truncateGhost(s.text, term.cols, cursorX + gap);
    if (!display) return false;

    ghostDecoration?.dispose();
    ghostMarker?.dispose();
    ghostMarker = term.registerMarker(0);
    const decoration = term.registerDecoration({
      marker: ghostMarker,
      x,
      width: Math.min(display.length, room),
      layer: "top",
    });
    if (!decoration) {
      ghostMarker.dispose();
      ghostMarker = undefined;
      return false;
    }
    ghostDecoration = decoration;
    // The full suffix stays in state: accepting it types the whole command, not
    // the ellipsis the row had room for.
    ghost = { ...s };

    const paint = (el: HTMLElement) => {
      el.textContent = display;
      el.style.color = "var(--color-muted, #91a1b8)";
      el.style.opacity = "0.72";
      el.style.pointerEvents = "none";
      el.style.userSelect = "none";
      el.style.whiteSpace = "pre";
      el.style.fontFamily = term.options.fontFamily ?? "";
      el.style.fontSize = `${term.options.fontSize}px`;
      el.style.lineHeight = `${term.options.lineHeight ?? 1}`;
      el.style.backgroundColor = "transparent";
    };
    if (decoration.element) paint(decoration.element);
    decoration.onRender(paint);
    return true;
  }

  /** Type the accepted suffix into the shell line — no Enter, no execution. */
  function acceptGhost() {
    if (!ghost) return;
    const source = ghost.source;
    const state = promptLineState();
    const suffix = ghost.text;
    clearGhost();
    if (!state?.atEnd || !suffix) return;
    if (source === "ai") recordCompletionStat(endpoint?.id, "accepted");
    lastAiCandidate = null;
    aiAttemptedLine = state.typed + suffix;
    // The capture sees only user keystrokes; feed the accepted suffix so the
    // line it reconstructs still matches what the shell shows.
    recordTyped(suffix);
    lastInputAt = Date.now();
    typingStreak = 0;
    writeToTerminal(sessionId, encoder.encode(suffix)).catch(writtenByCall);
    onactivity?.();
  }

  function scheduleGhostRefresh(delay = 40) {
    if (completionTimer) clearTimeout(completionTimer);
    completionTimer = setTimeout(() => {
      completionTimer = undefined;
      void refreshGhost();
    }, delay);
  }

  function ensureAutoCompleteHistory(): Promise<void> {
    if (!autoCompleteHistoryPromise) {
      autoCompleteHistoryPromise = (async () => {
        try {
          autoCompleteHistory = recentUniqueCommands(await readShellHistory(sessionId));
          // The first refresh may have gone on without the history (timeout);
          // once it lands, give the current line another chance.
          scheduleGhostRefresh(10);
        } catch {
          autoCompleteHistory = [];
        }
      })();
      // A slow or stuck history read (an SSH host that is slow to answer) must
      // not hold the AI suggestion hostage: after a short wait the refresh goes
      // on with what it has, and the read fills the cache when it lands.
      autoCompleteHistoryPromise = Promise.race([
        autoCompleteHistoryPromise,
        new Promise<void>((resolve) => setTimeout(resolve, 1500)),
      ]);
    }
    return autoCompleteHistoryPromise;
  }

  async function readCompletionProject(line: string): Promise<CompletionProjectContext | null> {
    let project: CompletionProjectContext | null = null;
    const path = shellCwd;
    if (path) {
      // The SFTP channel can be elevated independently of the shell. Its
      // listing is only suitable for AI when both identities are known and equal.
      const report = local ? null : await shellUser(sessionId).catch(orNull("ai", "remote completion file identity was not read"));
      const sameUser = local || (report !== null && projectFilesMatchShell(report));
      if (sameUser) {
        project = await collectCompletionProjectContext(path, line, {
          list: (dir) => local ? localList(dir) : sftpList(sessionId, dir),
          read: async (file, maxBytes) => {
            const result = local
              ? await readLocalText(file, maxBytes)
              : await sftpReadText(sessionId, file, maxBytes);
            return result.content;
          },
        });
        if (!local && project) {
          const after = await shellUser(sessionId).catch(orNull("ai", "remote completion file identity was not rechecked"));
          const stillSameUser = after !== null && projectFilesMatchShell(after);
          if (!stillSameUser) project = null;
        }
      }
    }
    return project;
  }

  async function prepareCompletionInput(line: string): Promise<CompletionInput> {
    const scope = settings.ai.inlineCompleteContext;
    let project: CompletionProjectContext | null = null;
    if (completionHasProject(scope)) {
      let timeout: ReturnType<typeof setTimeout> | undefined;
      project = await Promise.race([
        readCompletionProject(line),
        new Promise<null>((resolve) => { timeout = setTimeout(() => resolve(null), 1200); }),
      ]);
      if (timeout) clearTimeout(timeout);
    }
    return {
      settings: $state.snapshot(settings.ai),
      line,
      tail: completionHasTail(scope) ? bufferText(COMPLETION_TAIL_LINES) : "",
      shell: pasteShell,
      isLocal: local,
      scope,
      project,
    };
  }

  function consentMatchesInput(input: CompletionInput): boolean {
    return completionConsent === completionConsentKey(
      sessionId, completionEndpoint(input.settings)?.id, input.scope,
    );
  }

  async function refreshGhost() {
    const gen = ++refreshGen;
    if (!autoCompleteOn || !connected) return;
    if (search.open || history.open || structured) return clearGhost();
    if (!term || term.hasSelection()) return clearGhost();
    const focused =
      document.activeElement === term.textarea ||
      !!term.element?.contains(document.activeElement);
    if (!focused) return clearGhost();
    const state = promptLineState();
    if (!state || !state.atEnd || !state.clean) return clearGhost();
    if (!completionEligible(state.typed)) return clearGhost();

    await ensureAutoCompleteHistory();
    // The read can take a moment on first use; the line may have moved on.
    if (gen !== refreshGen) return;
    const now = promptLineState();
    if (!now || !now.atEnd || !now.clean || now.typed !== state.typed) return clearGhost();
    if (completionPending) return;
    if (lastAiCandidate) {
      const candidate = lastAiCandidate;
      if (candidate.expiresAt > Date.now() && candidate.endpointId === (endpoint?.id ?? null) && candidate.model === (endpoint?.model ?? null) &&
        candidate.scope === settings.ai.inlineCompleteContext && candidate.cwd === shellCwd) {
        const remaining = reusableAiSuffix(candidate.line, candidate.suffix, now.typed);
        if (remaining) return showGhost({ text: remaining, source: "ai" });
      }
      lastAiCandidate = null;
    }
    if (!preferAi) {
      const hist = historySuggestion(
        mergeCommands(capturedCommands, autoCompleteHistory),
        now.typed,
      );
      if (hist) return showGhost({ text: hist, source: "history" });
    }
    // Echo and output events can refresh the display without changing the line.
    // A completed or failed request must not be sent again for that same input.
    if (aiAttemptedLine === now.typed) return;
    if (!aiCompleteAllowed) return clearGhost();
    if (now.typed.trim().length < COMPLETION_MIN_CHARS) return clearGhost();
    if (!lineSafeForCompletion(now.typed)) return clearGhost();
    const wait = remainingAiDelay(lastInputAt, Date.now(), adaptiveCompletionDelay(typingStreak));
    if (!preferAi && wait > 0) {
      scheduleGhostRefresh(wait);
      return;
    }
    const input = await prepareCompletionInput(now.typed);
    if (gen !== refreshGen || capture.peek().line !== now.typed || !consentMatchesInput(input) ||
      !aiCompleteAllowed || (input.project && shellCwd && input.project.cwd !== shellCwd)) return;
    const pathSuffix = localProjectPathSuffix(now.typed, input.project ?? null);
    if (pathSuffix) return showGhost({ text: pathSuffix, source: "files" });
    const targetSuffix = localProjectTargetSuffix(now.typed, input.project ?? null);
    if (targetSuffix) return showGhost({ text: targetSuffix, source: "files" });
    if (!hasCompletionConsent(completionConsent)) {
      if (!isCompletionDeclined(completionConsent)) {
        inlineConsent = input;
        inlineConsentExplicit = false;
        // While the consent is open, do not let a history match replace the
        // answer the user is about to allow.
        clearGhost();
        preferAi = true;
        return;
      }
      return clearGhost();
    }
    await startAiCompletion(input);
  }

  /** The explicit "ask the AI" chord: history is skipped for this line, so a
   *  history match cannot hide the answer the user asked for. */
  function rejectAiRequest(message: string) {
    clearGhost();
    notifyInfo(message, { source: "ai", sessionId });
  }

  function reportCompletionProblem(problem: CompletionProblem, explicit: boolean) {
    const kind = completionToastKind(problem, explicit);
    if (!kind || (!explicit && completionFailureNotified)) return;
    if (!explicit) completionFailureNotified = true;
    const message = problem === "failed" && completionError
      ? describeAiError(completionError)
      : t(problem === "failed" ? "ai.inline.failed" :
        problem === "invalid" ? "ai.inline.invalidSuggestion" :
        problem === "noSuggestion" ? "ai.inline.noSuggestion" :
        problem === "lineChanged" ? "ai.inline.lineChanged" : "ai.inline.cannotDisplay");
    if (kind === "error") notifyError(message, { source: "ai", sessionId });
    else notifyInfo(message, { source: "ai", sessionId });
  }

  async function requestAiGhost() {
    if (!aiCompleteAllowed) {
      rejectAiRequest(t("ai.inline.aiOff"));
      return;
    }
    const state = promptLineState();
    if (!state || !completionEligible(state.typed)) {
      rejectAiRequest(t("ai.inline.empty"));
      return;
    }
    if (!state.atEnd || !state.clean) {
      rejectAiRequest(t("ai.inline.cursor"));
      return;
    }
    if (!lineSafeForCompletion(state.typed)) {
      rejectAiRequest(t("ai.inline.secretLine"));
      return;
    }
    const input = await prepareCompletionInput(state.typed);
    const still = promptLineState();
    if (!still?.atEnd || !still.clean || still.typed !== state.typed || !aiCompleteAllowed || !consentMatchesInput(input) ||
      (input.project && shellCwd && input.project.cwd !== shellCwd)) return;
    if (!hasCompletionConsent(completionConsent)) {
      if (!isCompletionDeclined(completionConsent)) {
        inlineConsent = input;
        inlineConsentExplicit = true;
        clearGhost();
        preferAi = true;
      } else {
        rejectAiRequest(t("ai.inline.declined"));
      }
      return;
    }
    lastAiCandidate = null;
    clearGhost();
    preferAi = true;
    void startAiCompletion(input, true);
  }

  /** The session toolbar offers the same manual request as Ctrl+Shift+Space. */
  export function requestAiCompletion() {
    void requestAiGhost();
  }

  /** Handle the chord before xterm processes the Space key. */
  function onCompletionShortcut(e: KeyboardEvent) {
    if (!isRequestAiKey(e)) return;
    e.preventDefault();
    e.stopPropagation();
    if (!e.repeat) requestAiGhost();
  }

  async function startAiCompletion(input: CompletionInput, explicit = false) {
    const line = input.line;
    const statsEndpointId = completionEndpoint(input.settings)?.id ?? null;
    if (completionHandle) {
      recordCompletionStat(completionHandleEndpointId, "canceled");
      completionHandle.cancel();
      completionHandle = undefined;
      completionHandleEndpointId = null;
    }
    stopThinkingIndicator();
    completionError = null;
    aiAttemptedLine = line;
    const key = completionCacheKey(input);
    const cached = completionCache.get(key);
    if (cached) {
      completionPending = false;
      if (!showGhost({ text: cached, source: "ai" })) {
        reportCompletionProblem("cannotDisplay", explicit);
      } else {
        lastAiCandidate = { line, suffix: cached, endpointId: endpoint?.id ?? null, model: endpoint?.model ?? null,
          scope: settings.ai.inlineCompleteContext, cwd: shellCwd, expiresAt: Date.now() + 5000 };
      }
      return;
    }

    completionPending = true;
    const requestStarted = Date.now();
    recordCompletionStat(statsEndpointId, "requests");
    thinkingTimer = setTimeout(() => {
      thinkingTimer = undefined;
      if (completionPending && explicit) {
        thinkingToastId = notifyInfo(t("ai.inline.thinking"), { source: "ai", sessionId, ttl: 0 });
      }
    }, 300);
    const handle = startCompletion(input, (message) => {
      completionError = message;
    });
    completionHandle = handle;
    completionHandleEndpointId = statsEndpointId;
    const raw = await handle.promise;
    if (completionHandle !== handle) return;
    completionHandle = undefined;
    completionHandleEndpointId = null;
    completionPending = false;
    stopThinkingIndicator();
    if (!consentMatchesInput(input)) return;
    const now = promptLineState();
    if (!now?.atEnd || !now.clean || now.typed !== line) {
      reportCompletionProblem("lineChanged", explicit);
      return;
    }
    const outcome = completionOutcome(raw, line);
    if (outcome.kind !== "suggestion") {
      recordCompletionStat(statsEndpointId, outcome.kind === "noSuggestion" ? "empty" : outcome.kind, Date.now() - requestStarted);
      reportCompletionProblem(outcome.kind, explicit);
      return;
    }
    const suffix = outcome.suffix;
    if (completionCache.size >= COMPLETION_CACHE_MAX) {
      completionCache.delete(completionCache.keys().next().value as string);
    }
    completionCache.set(key, suffix);
    if (!showGhost({ text: suffix, source: "ai" })) {
      reportCompletionProblem("cannotDisplay", explicit);
    } else {
      recordCompletionStat(statsEndpointId, "shown", Date.now() - requestStarted);
      lastAiCandidate = { line, suffix, endpointId: endpoint?.id ?? null, model: endpoint?.model ?? null,
        scope: settings.ai.inlineCompleteContext, cwd: shellCwd, expiresAt: Date.now() + 5000 };
    }
  }

  function confirmInlineConsent() {
    const pending = inlineConsent;
    const explicit = inlineConsentExplicit;
    inlineConsent = null;
    inlineConsentExplicit = false;
    if (pending) {
      if (capture.peek().line === pending.line && aiCompleteAllowed && consentMatchesInput(pending) &&
        (!pending.project || !shellCwd || pending.project.cwd === shellCwd)) {
        grantCompletionConsent(completionConsent);
        void startAiCompletion(pending, explicit);
      }
      else rejectAiRequest(t("ai.inline.lineChanged"));
    }
  }

  function cancelInlineConsent() {
    const pending = inlineConsent;
    if (pending && consentMatchesInput(pending)) declineCompletionConsent(completionConsent);
    inlineConsent = null;
    inlineConsentExplicit = false;
    preferAi = false;
    notifyInfo(t("ai.inline.declined"), { source: "ai", sessionId });
  }

  async function openHistory() {
    history.open = true;
    history.loading = true;
    history.error = null;
    try {
      const raw = await readShellHistory(sessionId);
      // Live-typed commands first, then the shell history file (deduped).
      history.items = mergeCommands(capturedCommands, recentUniqueCommands(raw));
    } catch (e) {
      // Even if the file read fails, still show what we captured this session.
      history.items = capturedCommands;
      history.error = capturedCommands.length ? null : String(e);
    } finally {
      history.loading = false;
    }
  }

  /** Put a recalled command on the prompt: clear the line (Ctrl-A, Ctrl-K) then
   *  type it, leaving the cursor at the end for review — never auto-runs. */
  function acceptHistory(command: string) {
    history.open = false;
    writeToTerminal(sessionId, encoder.encode(`\x01\x0b${command}`)).catch(writtenByCall);
    term?.focus();
  }

  // ── Regex highlighting (Phase 10) ───────────────────────────────────────────
  // Output is decoded with a streaming decoder (handles multibyte chars split
  // across chunks) and, when highlighting is on and we're on the normal screen
  // buffer (not a full-screen TUI), matched tokens are wrapped in ANSI colours
  // before reaching xterm. Pure logic lives in highlight.ts.
  const decoder = new TextDecoder();
  const highlightEnabled = $derived(settings.smartLogs.enabled);
  const compiledRules = $derived(
    highlightEnabled ? compileRules(settings.highlightRules) : [],
  );
  // The highlighter keeps the escape-sequence state across chunks, so an OSC cut
  // by a packet is never coloured inside (ADR 0101), and holds a cut word's tail
  // only for a chunk the transport could have cut, never longer than HOLD_MS —
  // a tail the timer releases goes straight to `term.write`, unhighlighted, so
  // no byte waits on the user (ADR 0102). It is rebuilt when the rules change; a
  // word held from the last chunk goes out first, unhighlighted, exactly once
  // (the flush also cancels the pending release). The teardown of a rebuild is
  // why the timer is not stopped here: it runs before this body, and stopping it
  // there would drop a word the flush below is about to let out.
  let highlighter: Highlighter | null = null;
  $effect(() => {
    const rules = compiledRules;
    const held = highlighter?.flush() ?? "";
    highlighter = rules.length ? createHighlighter(rules, (text) => term.write(text)) : null;
    if (held) term.write(held);
  });
  // URLs found in the text are clickable under their own setting (v1.20), not
  // the highlight toggle; every click goes to `clickLink`, which asks or opens.
  const linksEnabled = $derived(settings.terminalLinks !== "off");
  // Every link of this terminal — found, OSC 8, file — passes one gate (v1.36):
  // ⌘/Ctrl-click opens, a plain click shows the hint (`linkgate.ts`).
  const linkGate = terminalLinkGate(() => term?.hasSelection() ?? false);
  // In modifier mode a hovered link shows the hand only while ⌘/Ctrl is held:
  // a plain click would show the hint, not open it.
  const linksQuiet = $derived(settings.terminalLinkClick === "modifier" && !modifierHeld());
  let webLinks: IDisposable | undefined;
  const fileLinksOn = $derived(!!onfilelink && settings.terminalFileLinks !== "off");
  // Where each command ran is noted whenever the page gives this terminal file
  // links at all, whatever the setting (v1.35): turned on later, the links find
  // the folders of what came before. The provider — hovering, asking listings —
  // is registered only while the setting is on.
  const fileLinksTracked = $derived(!!onfilelink);
  let fileLinks: FileLinks | undefined;
  let fileLinkProvider: IDisposable | undefined;
  // Blocks a snapshot brought from another window, until the notes exist here.
  let adoptedBlocks: SavedBlock[] | null = null;
  // The session is open — a local one can be asked to note folders from now on.
  let live = $state(false);

  // ── Structured JSON log view (Phase 10) ────────────────────────────────────
  // A raw↔structured toggle; in structured mode the output stream is parsed line
  // by line into a filterable table (JsonLogView). Parsing only runs while the
  // structured view is open (zero overhead otherwise); toggling it on first
  // seeds from the existing scrollback so recent logs show immediately.
  const MAX_JSON_ENTRIES = 2000;
  const jsonViewEnabled = $derived(settings.smartLogs.enabled);
  let structured = $state(false);
  let jsonEntries = $state<JsonLogEntry[]>([]);
  let jsonBuffer = "";
  let jsonSeq = 0;
  // After "Clear", a marker at the then-current bottom: re-seeding reads only
  // lines after it, so cleared output stays gone and we wait for new output.
  let seedMark: IMarker | undefined;

  function pushEntry(line: string) {
    const entry = toLogEntry(line, jsonSeq);
    if (!entry) return;
    jsonSeq++;
    jsonEntries.push(entry);
    if (jsonEntries.length > MAX_JSON_ENTRIES) {
      jsonEntries.splice(0, jsonEntries.length - MAX_JSON_ENTRIES);
    }
  }

  /** Feed live output (already decoded) to the JSON parser, line by line. */
  function feedJson(text: string) {
    jsonBuffer += text;
    let nl: number;
    while ((nl = jsonBuffer.indexOf("\n")) >= 0) {
      pushEntry(jsonBuffer.slice(0, nl).replace(/\r$/, ""));
      jsonBuffer = jsonBuffer.slice(nl + 1);
    }
  }

  /**
   * Seed the table from the current scrollback when structured mode opens.
   * Long lines wrap across several buffer rows (`isWrapped`), so rows are
   * stitched back into their logical line before parsing — otherwise a wrapped
   * JSON object would be split into unparseable fragments.
   */
  function seedJsonFromBuffer() {
    jsonEntries = [];
    jsonSeq = 0;
    jsonBuffer = "";
    const buf = term.buffer.active;
    // Start after the "cleared" watermark (if still in scrollback) so previously
    // cleared output isn't re-read; otherwise seed the whole scrollback.
    const start =
      seedMark && !seedMark.isDisposed && seedMark.line >= 0 ? seedMark.line + 1 : 0;
    let acc = "";
    for (let i = start; i < buf.length; i++) {
      const line = buf.getLine(i);
      if (!line) continue;
      const text = line.translateToString(false);
      if (line.isWrapped) {
        acc += text; // continuation of the previous row
      } else {
        if (acc) pushEntry(acc);
        acc = text;
      }
    }
    if (acc) pushEntry(acc);
  }

  function setStructured(on: boolean) {
    if (on === structured) return;
    if (on) seedJsonFromBuffer();
    structured = on;
    onviewmode?.(on);
  }

  /** Switch Raw ↔ Table from outside (the session bar). */
  export function setViewMode(on: boolean) {
    setStructured(on && jsonViewEnabled);
  }

  /** Put the keyboard in this terminal (moving the focus to its pane from a key). */
  export function focus() {
    term?.focus();
  }

  /** Open full-buffer search from outside (the session bar's search button). */
  export function find() {
    if (searchEnabled && !structured) openSearch();
  }

  /**
   * Wipe accumulated entries — a clean slate before viewing a different log.
   * Drops a watermark at the current bottom so leaving and re-entering the
   * structured view doesn't re-read the just-cleared output (only newer lines).
   */
  function clearJson() {
    jsonEntries = [];
    jsonSeq = 0;
    jsonBuffer = "";
    seedMark?.dispose();
    seedMark = term.registerMarker(0) ?? undefined;
  }

  /** The current theme's accent colour (the UI palette's `--color-accent`). */
  function accentColor(): string {
    if (typeof document !== "undefined") {
      const v = getComputedStyle(document.documentElement)
        .getPropertyValue("--color-accent")
        .trim();
      if (v) return v;
    }
    return activeTerminalTheme().foreground;
  }

  /**
   * Search options incl. highlight decoration colours (xterm wants #RRGGBB).
   * The fill is the theme's own `selectionBackground` — it's coordinated with
   * each theme and, being the colour text is already shown selected on, keeps
   * the terminal's light glyphs readable (a yellow fill washed them out). Solid,
   * no transparency. The active match is marked by a border in the theme's
   * **accent** colour plus the grow-in pulse (see the style block), so it stands
   * out in-theme without an unreadable fill.
   */
  function searchOpts() {
    const th = activeTerminalTheme();
    const accent = accentColor();
    return {
      regex: opts.regex,
      caseSensitive: opts.caseSensitive,
      wholeWord: opts.wholeWord,
      decorations: {
        matchBackground: th.selectionBackground,
        matchOverviewRuler: th.selectionBackground,
        activeMatchBackground: th.selectionBackground,
        activeMatchBorder: accent,
        activeMatchColorOverviewRuler: accent,
      },
    };
  }

  function runSearch() {
    if (!searchAddon) return;
    if (!search.query || searchInvalid) {
      // Empty query or a malformed regex: clear highlights, show no count.
      searchAddon.clearDecorations();
      search.index = -1;
      search.count = 0;
      return;
    }
    searchAddon.findNext(search.query, { ...searchOpts(), incremental: true });
  }

  function nextMatch() {
    if (search.query) searchAddon?.findNext(search.query, searchOpts());
  }
  function prevMatch() {
    if (search.query) searchAddon?.findPrevious(search.query, searchOpts());
  }

  function openSearch() {
    search.open = true;
    const sel = term.getSelection();
    if (sel && !sel.includes("\n")) search.query = sel;
    // Wait for the input to render before focusing/searching.
    queueMicrotask(() => {
      searchInput?.focus();
      searchInput?.select();
      runSearch();
    });
  }

  function closeSearch() {
    search.open = false;
    searchAddon?.clearDecorations();
    search.index = -1;
    search.count = 0;
    term?.focus();
  }

  function onSearchKey(e: KeyboardEvent) {
    if (e.key === "Escape") {
      e.preventDefault();
      closeSearch();
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (e.shiftKey) prevMatch();
      else nextMatch();
    }
  }

  /** Copy the active match's line plus ±5 lines of context to the clipboard. */
  function copyContext() {
    if (!search.query || search.count === 0) return;
    const buf = term.buffer.active;
    const lines: string[] = [];
    for (let i = 0; i < buf.length; i++) {
      lines.push(buf.getLine(i)?.translateToString(true) ?? "");
    }
    const rows = findMatchRows(lines, search.query, {
      caseSensitive: opts.caseSensitive,
      wholeWord: opts.wholeWord,
      regex: opts.regex,
    });
    if (rows.length === 0) return;
    // Map the addon's per-match active index onto a matching row (best-effort;
    // a row with several matches collapses to one, which is fine for context).
    const i = search.index >= 0 ? Math.min(search.index, rows.length - 1) : 0;
    writeClipboard(contextSnippet(lines, rows[i], 5));
    notifySuccess(t("search.copied"), { source: "terminal", sessionId: sessionId });
  }

  function copySelection() {
    const sel = term.getSelection();
    if (sel) writeClipboard(sel);
  }

  // Through xterm's own paste, never straight to the PTY: it wraps the text in
  // bracketed-paste markers when the shell asked for them, so a multi-line paste
  // lands in the prompt for review instead of running line by line, and it turns
  // LF into CR (what Enter sends). The bytes then reach the PTY via onData.
  async function paste() {
    const text = await readClipboard();
    if (!text) return;
    if (isMultilinePaste(text)) {
      safePaste = false;
      pendingPaste = text;
    } else term?.paste(text);
  }

  function finishPaste(text: string) {
    const pasted = safePaste ? transformTerminalPaste(text, "single") : text;
    pendingPaste = null;
    safePaste = false;
    term?.paste(pasted);
    term?.focus();
  }

  function cancelPaste() {
    pendingPaste = null;
    safePaste = false;
    term?.focus();
  }

  /** Paste external text through the same multi-line review as clipboard text. */
  export function pasteText(text: string, singleLineOnly = false) {
    if (!text) return;
    if (isMultilinePaste(text)) {
      safePaste = singleLineOnly;
      pendingPaste = text;
    } else {
      term?.paste(text);
      term?.focus();
    }
  }

  /**
   * Paste `text` without taking the keyboard (ADR 0064: "paste into all", and a
   * paste typed into the group's source in keys mode) — the same xterm paste,
   * bracketed if the program here asked for it, whatever the others asked.
   */
  export function pasteInto(text: string) {
    if (text) term?.paste(text);
  }

  /** Which buffer is on screen: a full-screen program (vim, nano, less) is in the alternate one. */
  export function screen(): "normal" | "alternate" | null {
    return term ? term.buffer.active.type : null;
  }

  /** What was typed into this session's shell this run, newest first (the Ctrl+R capture). */
  export function typedCommands(): string[] {
    return [...capturedCommands];
  }

  /** Wipe the scrollback from outside (the session bar). */
  export function clear() {
    term?.clear();
    term?.focus();
  }

  // ── Right-click menu (Phase 30) ─────────────────────────────────────────────
  // Right-click pastes or opens the terminal menu per settings.rightClick, and
  // Shift+right-click gives the other one (termmouse.ts); the native WebView menu
  // is suppressed globally regardless. Middle-click paste stays a separate setting
  // for terminal-users who prefer that muscle memory.
  let ctxMenu = $state<OpenMenu | null>(null);
  function onContextMenu(e: MouseEvent) {
    e.preventDefault();
    const hasSelection = !!term?.getSelection();
    const effect = rightClickEffect({
      setting: settings.rightClick,
      shift: e.shiftKey,
      hasSelection,
      copyOnSelect: settings.copyOnSelect,
    });
    if (effect !== "menu") {
      if (effect === "copy") {
        copySelection();
        term?.clearSelection();
      } else {
        void paste();
      }
      term?.focus();
      return;
    }
    const items: MenuItem[] = [
      { icon: "copy", label: t("ctx.copy"), disabled: !hasSelection, onSelect: () => copySelection() },
      { icon: "paperclip", label: t("ctx.paste"), onSelect: () => paste() },
      { icon: "check", label: t("ctx.selectAll"), onSelect: () => term?.selectAll() },
      { kind: "separator" },
    ];
    // The selected name, opened the way a click on it would (v1.24) — for a
    // name the hover did not underline, or a hand that prefers the menu.
    const selected = fileLinksOn && fileLinks && hasSelection ? term.getSelection() : "";
    // xterm reports the selection's row 0-based, whatever its typings say.
    const row = term?.getSelectionPosition()?.start.y;
    if (selected.trim() && !selected.includes("\n") && row !== undefined) {
      items.splice(3, 0, {
        icon: "file",
        label: t("ctx.openPath"),
        onSelect: () => void openSelected(selected, row),
      });
    }
    if (searchEnabled) {
      items.push({ icon: "search", label: t("ctx.find"), onSelect: () => openSearch() });
    }
    items.push({ icon: "trash", label: t("ctx.clear"), onSelect: () => term?.clear() });
    // "Explain" (Phase 41): hands the selection to the assistant instead of making
    // the user copy it into the chat. Only offered when there is something to
    // explain and the assistant can actually take it.
    if (onExplain) {
      items.push(
        { kind: "separator" },
        {
          icon: "aiMark",
          label: t("ctx.explain"),
          disabled: !hasSelection,
          onSelect: () => onExplain?.(term?.getSelection() ?? ""),
        },
      );
    }
    ctxMenu = { x: e.clientX, y: e.clientY, items };
  }

  /** What the selected text names, opened as a click on it would be. */
  async function openSelected(text: string, row: number) {
    const target = await fileLinks?.targetOf(text, row);
    if (target) onfilelink?.(target);
    else notifyInfo(t("filelink.notFound", { name: text.trim() }), { source: "terminal", sessionId: sessionId });
  }

  /**
   * The text on the current cursor line up to the cursor — i.e. the live shell
   * prompt the user is about to type after. Used to seed a recording so its first
   * command has a prompt in front of it (the prompt was printed before REC). The
   * cursor column bound keeps the prompt's trailing space without padding.
   */
  export function currentPromptLine(): string {
    if (!term) return "";
    const buf = term.buffer.active;
    const line = buf.getLine(buf.baseY + buf.cursorY);
    return line ? line.translateToString(false, 0, buf.cursorX) : "";
  }

  /** The current text selection (empty when nothing is selected). For AI context. */
  export function selectionText(): string {
    return term?.getSelection() ?? "";
  }

  /**
   * Plain-text scrollback, wrapped rows stitched back into logical lines and
   * trailing blank lines trimmed. With `maxLines`, only the last N lines are
   * returned (the recent output tail — the default AI context tier). Feeds the
   * assistant; redaction + consent happen before anything leaves the machine.
   */
  export function bufferText(maxLines?: number): string {
    if (!term) return "";
    const buf = term.buffer.active;
    const lines: string[] = [];
    let acc = "";
    let started = false;
    for (let i = 0; i < buf.length; i++) {
      const line = buf.getLine(i);
      const text = line?.translateToString(true) ?? "";
      if (line?.isWrapped) {
        acc += line.translateToString(false);
      } else {
        if (started) lines.push(acc);
        acc = text;
        started = true;
      }
    }
    if (started) lines.push(acc);
    while (lines.length && lines[lines.length - 1].trim() === "") lines.pop();
    const slice = maxLines && maxLines > 0 ? lines.slice(-maxLines) : lines;
    return slice.join("\n");
  }

  onMount(async () => {
    const theme = paintedTheme();
    term = new Terminal({
      // Right-click is ours (paste or menu, termmouse.ts). xterm's macOS default
      // selects the word under the pointer first — with copy-on-select that word
      // replaced the clipboard right before the paste read it.
      rightClickSelectsWord: false,
      fontFamily: activeFontFamily(),
      fontSize: activeFontSize(),
      lineHeight: settings.lineHeight,
      cursorBlink: settings.cursorBlink,
      cursorStyle: settings.cursorStyle,
      scrollback: settings.scrollback,
      // Search highlight decorations (addon-search) use xterm's decoration API,
      // which is still "proposed" in xterm 6 and throws unless opted in.
      allowProposedApi: true,
      // OSC 8 hyperlinks set what is shown apart from where it leads, so they
      // take the same question as found URLs, with the text shown — never
      // xterm's own English confirm() and window.open().
      linkHandler: terminalLinkHandler(() => term?.buffer.active, linkGate),
      theme,
      ...(adopt
        ? { cols: adopt.cols, rows: adopt.rows }
        : replay
          ? { cols: replay.term.cols, rows: replay.term.rows }
          : {}),
    });
    replaying = adopt !== null || replay !== null;
    fit = new FitAddon();
    term.loadAddon(fit);
    // Loaded up front (cheap): the snapshot a tab handoff takes of this terminal.
    serializer = new SerializeAddon();
    term.loadAddon(serializer);
    // Search addon is always loaded (cheap); the UI/hotkey are gated by settings
    // so toggling the feature off at runtime needs no remount.
    searchAddon = new SearchAddon();
    term.loadAddon(searchAddon);
    searchAddon.onDidChangeResults((e) => {
      search.index = e.resultIndex;
      search.count = e.resultCount;
    });
    term.open(container);
    container.addEventListener("keydown", onCompletionShortcut, { capture: true });
    if (!replaying) fit.fit();
    onresize?.(term.cols, term.rows);

    // Moving focus back to the terminal (e.g. a click on the console) closes the
    // Ctrl+R history palette — xterm focuses its hidden textarea on such clicks.
    term.textarea?.addEventListener("focus", () => {
      if (history.open) history.open = false;
    });

    // Capture-phase, non-passive so preventDefault beats xterm's scroll + page zoom.
    container.addEventListener("wheel", onZoomWheel, { capture: true, passive: false });

    // Shell integration: OSC 7 reports the shell's cwd (file:// URI) on `cd`. We
    // surface it so the file panels can follow the terminal (opt-in per tab). No-op
    // when the shell doesn't emit it — we never guess the path from the prompt.
    term.parser.registerOscHandler(7, (payload) => {
      const path = parseOsc7(payload);
      if (path) {
        oncwd?.(path);
        fileLinks?.noteCwd(path);
      }
      return true;
    });
    // OSC 9;9 is the same fact in the Windows dialect (Phase 39.3): PowerShell
    // shell integration reports the cwd this way, since OSC 7 wants a file:// URI
    // that is awkward to build for `C:\…`. Returning false leaves other OSC 9
    // subtypes (9;4 progress, notifications) to whoever else handles them.
    term.parser.registerOscHandler(9, (payload) => {
      const path = parseOsc9(payload);
      if (path) {
        oncwd?.(path);
        fileLinks?.noteCwd(path);
      }
      return path !== null;
    });

    // GPU-accelerated rendering for smooth output under heavy load. Falls back
    // to the DOM renderer if WebGL is unavailable or its context is lost.
    //
    // Under WebDriver (E2E) we skip WebGL and keep xterm's DOM renderer: the
    // canvas renderer draws glyphs to <canvas>, leaving no .xterm-rows text for
    // the suite to read. This is xterm's own supported fallback — the output is
    // identical, only the draw backend differs. The guard fires only when
    // `navigator.webdriver` is explicitly true, so real users (false/undefined)
    // always get WebGL.
    if (!navigator.webdriver) {
      try {
        const addon = new WebglAddon();
        addon.onContextLoss(() => {
          addon.dispose();
          webgl = undefined;
        });
        term.loadAddon(addon);
        webgl = addon;
      } catch (e) {
        /* no WebGL — xterm keeps its default renderer */
        swallowed("terminal", "WebGL is off: the terminal draws without it", e);
      }
    }

    // Forward keystrokes to the remote shell.
    term.onData((d) => {
      onactivity?.();
      const now = Date.now();
      typingStreak = now - lastInputAt < 500 ? Math.min(typingStreak + 1, 5) : 1;
      lastInputAt = now;
      // `?` on an empty prompt is the quick-ask leader (v1.37): it never reaches
      // the shell, so the line stays empty and the overlay opens over it.
      if (onAskInline && settings.ai.askPrefix && d === "?" && atEmptyPrompt()) {
        onAskInline();
        return;
      }
      if (historyEnabled || autoCompleteOn || onAskInline) recordTyped(d);
      clearGhost();
      writeToTerminal(sessionId, encoder.encode(d)).catch(writtenByCall);
      onkeys?.(d);
      if (autoCompleteOn) scheduleGhostRefresh(60);
    });

    // Which screen is up — a full-screen program or the shell — for keys mode of
    // synchronous input (ADR 0064): the group's keys go only where it matches.
    onscreen?.(term.buffer.active.type);
    term.buffer.onBufferChange((b) => onscreen?.(b.type));

    // Copy-on-select (optional) and bell handling.
    term.onSelectionChange(() => {
      if (settings.copyOnSelect) copySelection();
      onselection?.(textLines(term.getSelection()));
    });
    term.onBell(() => {
      if (settings.bell === "visual") {
        flashing = true;
        setTimeout(() => (flashing = false), 160);
      } else if (settings.bell === "sound") {
        beep();
      }
    });

    // Clipboard shortcuts: Cmd+C/V (macOS) or Ctrl+Shift+C/V (Win/Linux), plus
    // plain Ctrl+V on Win/Linux unless settings.ctrlVPaste is off.
    // Plain Ctrl+C is left untouched so it still sends SIGINT.
    term.attachCustomKeyEventHandler((e) => {
      if (e.type !== "keydown") return true;
      // Ctrl+Shift+Space — ask the AI for this line even when a history
      // suggestion is on screen. Works with or without a ghost.
      if (isRequestAiKey(e)) {
        e.preventDefault();
        requestAiGhost();
        return false;
      }
      // A ghost suggestion owns → / End / Ctrl+F and Esc. Any other key dismisses
      // it and goes on to the shell — Enter included, so a suggestion is never
      // run by reflex.
      if (ghost) {
        if (isModifierOnlyKey(e)) return true;
        if (isAcceptSuggestionKey(e)) {
          e.preventDefault();
          acceptGhost();
          return false;
        }
        if (e.key === "Escape") {
          e.preventDefault();
          clearGhost();
          return false;
        }
        clearGhost();
      }
      // Window-level app shortcuts — new tab (⌘T / Ctrl+Shift+T) and command palette
      // (⌘K / Ctrl+Shift+K). Release them so xterm doesn't consume Ctrl+Shift+<key>
      // as a control code (byte to the PTY + stopPropagation); the event then bubbles
      // to the window handler (+page.svelte onGlobalKey). Plain Ctrl+T / Ctrl+K are
      // deliberately NOT here — they stay with the shell. Single source of truth in
      // appshortcuts.ts, shared with the window handler.
      if (isAppShortcut(e)) return false;
      // Cmd+F (macOS) or Ctrl+Shift+F (Win/Linux) opens full-buffer search.
      // Plain Ctrl+F is left for the remote shell (readline forward-char).
      if (isFindChord(e) && searchEnabled) {
        e.preventDefault();
        openSearch();
        return false;
      }
      // Ctrl+R opens our command-history overlay instead of the shell's
      // reverse-search (opt-out via settings.historySearch).
      // Matched by letter, not raw `e.key`, so the Russian layout (key "к") works too.
      if (historyEnabled && isHistoryChord(e)) {
        e.preventDefault();
        openHistory();
        return false;
      }
      // ⌘R on macOS (ADR 0064): in a synchronous-input group, the group's history
      // in its line; otherwise this terminal's own, as Ctrl+R. It has no meaning
      // to a shell, so the group's needs no setting to take it.
      if (isMacHistoryChord(e, hostEnv.os) && (ongrouphistory || historyEnabled)) {
        e.preventDefault();
        if (ongrouphistory) ongrouphistory();
        else openHistory();
        return false;
      }
      if (isTermCopyChord(e) && term.hasSelection()) {
        // preventDefault stops the browser's native copy from also firing.
        e.preventDefault();
        copySelection();
        return false;
      }
      if (isTermPasteChord(e) || (isPlainCtrlVChord(e) && ctrlVPastes(settings.ctrlVPaste, hostEnv.os))) {
        // Without preventDefault the browser also fires a native `paste`,
        // which xterm handles too — pasting the text twice.
        e.preventDefault();
        paste();
        return false;
      }
      return true;
    });

    // Every line sent to the session — typed, pasted, broadcast — starts a
    // block of output whose folder the file links read names in (v1.24).
    unlisten.push(onSessionSubmit(sessionId, (written, setup) => fileLinks?.noteSubmit(written, setup)));

    // Stream output and close events BEFORE connecting (don't miss the banner).
    unlisten.push(
      await listen<number[]>(outputEvent(sessionId), (e) => {
        received += 1;
        if (awaited && received >= awaited.count) {
          const { arrived } = awaited;
          awaited = null;
          arrived();
        }
        const text = decoder.decode(new Uint8Array(e.payload), { stream: true });
        // Only colour the normal buffer — never a full-screen app (vim/htop).
        const onNormalBuffer = term.buffer.active.type === "normal";
        const hl = highlightEnabled && onNormalBuffer ? highlighter : null;
        // Leaving the highlighted path (TUI took the screen, highlighting went
        // off) lets go of the word held from the last big chunk, once; a held
        // tail otherwise goes out by itself after HOLD_MS (ADR 0102).
        const held = hl ? "" : (highlighter?.flush() ?? "");
        term.write(held + (hl ? hl.feed(text) : text));
        // Mirror raw output into the structured view while it's open.
        if (structured) feedJson(text);
        onoutput?.();
        // The echo of a keystroke (or the end of a command) is when the prompt
        // line is stable enough to suggest against.
        if (autoCompleteOn) scheduleGhostRefresh(30);
      }),
    );
    unlisten.push(
      await listen(closedEvent(sessionId), () => {
        connected = false;
        onstatus?.("closed");
        const msg = local ? "[shell exited]" : "[connection closed]";
        term.write(`\r\n\x1b[33m${msg}\x1b[0m\r\n`);
      }),
    );
    // Real SSH connection-phase progress for the connecting overlay (SSH only).
    if (!local) {
      unlisten.push(
        await listen<ConnPhase>(phaseEvent(sessionId), (e) => onphase?.(e.payload)),
      );
      unlisten.push(
        await listen<AuthPromptRequest>(authEvent(sessionId), (e) => onauthprompt?.(e.payload)),
      );
    }

    if (!adopt && replay) {
      // The previous launch's output (v1.36): put back at the grid it was
      // taken at, then fitted here — xterm rewraps it — and closed by a line,
      // so where this launch begins is never in doubt.
      capturedCommands = replay.term.commands.slice(0, CAPTURE_CAP);
      const before = replay.term.data;
      await new Promise<void>((done) => term.write(before, done));
      if (term.buffer.active.length === replay.term.lines && replay.term.fileBlocks.length > 0) {
        if (fileLinks) fileLinks.restore(replay.term.fileBlocks);
        else adoptedBlocks = replay.term.fileBlocks;
      }
      replaying = false;
      try {
        fit.fit();
        onresize?.(term.cols, term.rows);
      } catch (e) {
        /* container not measurable yet */
        swallowed("terminal", "the terminal was not fitted to its area", e);
      }
      const time = new Date(replay.savedAt).toLocaleString(settings.language);
      term.write(separatorLine(t("restore.previousOutput", { time })));
    }

    if (adopt) {
      // The session is live and its output is being held for us. Put back what
      // its terminal showed, then take it over: from that call on the held
      // output — and everything after it — comes to the listener above.
      capturedCommands = adopt.commands.slice(0, CAPTURE_CAP);
      try {
        const data = adopt.data;
        await new Promise<void>((written) => term.write(data, written));
        // The folders of the output it brought: good only for a buffer that came
        // out as long as it was — a shorter or longer one has its rows elsewhere.
        if (term.buffer.active.length === adopt.lines && adopt.fileBlocks.length > 0) {
          if (fileLinks) fileLinks.restore(adopt.fileBlocks);
          else adoptedBlocks = adopt.fileBlocks;
        }
        await attachSession(sessionId);
      } catch (err) {
        onadoptfailed?.(String(err));
        return;
      }
      replaying = false;
      live = true;
      connected = true;
      onadopted?.();
      if (focusOnConnect) term.focus();
      if (autoCompleteOn) void ensureAutoCompleteHistory();
    } else if (waiting) {
      return;
    } else if (!(await connect())) {
      return;
    }

    // Keep the remote PTY in sync with the widget size. Debounced so a burst of
    // resize callbacks (e.g. while dragging a panel divider) triggers a single
    // refit + one resize round-trip to the server. Observing reports the current
    // size once — which is also how an adopted terminal, restored at the grid of
    // its old window, takes the size of this one.
    const refit = debounce(() => {
      try {
        fit.fit();
        resizePty(sessionId, term.cols, term.rows).catch(writtenByCall);
        onresize?.(term.cols, term.rows);
      } catch (e) {
        /* container not measurable yet */
        swallowed("terminal", "the terminal was not fitted to its area", e);
      }
    }, 80);
    observer = new ResizeObserver(() => refit());
    observer.observe(container);
  });

  /** Open the session this tab asked for; false when it could not be. */
  async function connect(): Promise<boolean> {
    connected = false;
    onstatus?.("connecting");
    try {
      if (local) {
        const os = await hostEnv.resolve();
        const shell = resolveLocalShell(os, settings.windowsShell, settings.localShellPath);
        // Report the actual program we're about to spawn, not the current setting:
        // a tab keeps its shell even if the preference changes later.
        onlocalshell?.(cdShellKind(os, shell));
        await openLocalTerminal(sessionId, term.cols, term.rows, shell, startDir);
      } else {
        const outcome = await connectSession(
          sessionId,
          serverId,
          login,
          secret,
          remember,
          term.cols,
          term.rows,
          {
            termType: settings.termType,
            connectTimeout: settings.connectTimeout,
            keepaliveInterval: settings.keepaliveInterval,
            hostKeyPolicy: settings.hostKeyPolicy,
          },
        );
        // The session is up; only the keychain save failed — say so, keep the shell.
        if (outcome?.rememberFailed) {
          notifyError(t("page.rememberFailed", { reason: outcome.rememberFailed }), { source: "terminal", sessionId: sessionId });
        }
      }
      live = true;
      connected = true;
      onstatus?.("connected");
      if (focusOnConnect) term.focus();
      if (autoCompleteOn) void ensureAutoCompleteHistory();
      return true;
    } catch (err) {
      connected = false;
      onstatus?.("error", String(err));
      term.write(`\r\n\x1b[31m${String(err)}\x1b[0m\r\n`);
      return false;
    }
  }

  /** Middle-click paste (optional) — classic X11 terminal behavior. */
  function onMouseDown(e: MouseEvent) {
    if (e.button === 1 && settings.middleClickPaste) {
      e.preventDefault();
      paste();
    }
  }

  // Trackpad pinch (and Ctrl+wheel) zoom the console font. The browser reports
  // both as a wheel event with ctrlKey set. Handled in the capture phase so we
  // preventDefault before xterm's own viewport handler scrolls the buffer, and
  // before the WebView zooms the whole page. Stepping math lives in termzoom.ts.
  let pinchAccum = 0;
  function onZoomWheel(e: WheelEvent) {
    if (!e.ctrlKey) return;
    e.preventDefault();
    e.stopPropagation();
    const { size, accum } = accumulatePinch(settings.fontSize, pinchAccum, e.deltaY);
    pinchAccum = accum;
    // The appearance $effect live-applies the new size and refits the terminal.
    if (size !== settings.fontSize) settings.fontSize = size;
  }

  // A short WebAudio blip for the audible bell (no asset needed).
  function beep() {
    try {
      const ctx = new AudioContext();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.frequency.value = 880;
      gain.gain.value = 0.05;
      osc.connect(gain).connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + 0.08);
      osc.onended = () => ctx.close();
    } catch (e) {
      /* audio unavailable */
      swallowed("terminal", "the bell did not ring", e);
    }
  }

  /** Re-measure after a (possibly async-loaded) font is ready and refit. */
  function applyFontAndFit() {
    if (replaying) return;
    try {
      fit?.fit();
      term.refresh(0, term.rows - 1);
      resizePty(sessionId, term.cols, term.rows).catch(writtenByCall);
      onresize?.(term.cols, term.rows);
    } catch (e) {
      /* not measurable yet */
      swallowed("terminal", "the terminal was not fitted to its area", e);
    }
  }

  // Live-apply appearance settings to the running terminal.
  $effect(() => {
    if (!term) return;
    const t = paintedTheme();
    const fontFamily = activeFontFamily();
    const fontSize = activeFontSize();
    term.options.theme = t;
    term.options.fontFamily = fontFamily;
    term.options.fontSize = fontSize;
    term.options.lineHeight = settings.lineHeight;
    term.options.cursorBlink = settings.cursorBlink;
    term.options.cursorStyle = settings.cursorStyle;
    term.options.scrollback = settings.scrollback;
    applyFontAndFit();
    // Bundled fonts load asynchronously — once the chosen face is ready,
    // re-measure so xterm doesn't stay on the fallback glyphs.
    if (typeof document !== "undefined" && document.fonts) {
      document.fonts.load(`${fontSize}px ${fontFamily}`).then(applyFontAndFit).catch(swallow("terminal", "the terminal's font did not load: another one is used"));
    }
  });

  // Closing the search box when the feature is disabled mid-session keeps the
  // terminal in its plain state the moment the master toggle flips off.
  $effect(() => {
    if (!searchEnabled && search.open) closeSearch();
  });

  $effect(() => {
    if (!term) return;
    if (linksEnabled && !webLinks) {
      webLinks = term.registerLinkProvider(
        createUrlLinks(term, (event, uri) => linkGate.activate(event, "web", () => clickLink(uri))),
      );
    } else if (!linksEnabled && webLinks) {
      webLinks.dispose();
      webLinks = undefined;
    }
  });

  // Names of files in the output (v1.24, ADR 0035), under their own setting.
  // Off registers no provider at all: the terminal draws and asks nothing. A
  // tab whose output is not this session's files does not even note blocks.
  $effect(() => {
    if (!term) return;
    if (fileLinksTracked && !fileLinks) {
      fileLinks = createFileLinks(term, {
        local,
        style: () => (local && hostEnv.os === "windows" ? "windows" : "posix"),
        shell: () => pasteShell,
        dirs: () => filelinkDirs,
        gate: linkGate,
        open: (target) => onfilelink?.(target),
        list: (dir) => (local ? localList(dir) : sftpList(sessionId, dir)),
        submittedCwd: () => localSubmittedCwd(sessionId),
      });
      if (adoptedBlocks) fileLinks.restore(adoptedBlocks);
      adoptedBlocks = null;
    } else if (!fileLinksTracked && fileLinks) {
      fileLinkProvider?.dispose();
      fileLinkProvider = undefined;
      fileLinks.dispose();
      fileLinks = undefined;
    }
    if (fileLinksOn && fileLinks && !fileLinkProvider) {
      fileLinkProvider = term.registerLinkProvider(fileLinks.provider);
    } else if (!fileLinksOn && fileLinkProvider) {
      fileLinkProvider.dispose();
      fileLinkProvider = undefined;
    }
  });

  // A local shell notes the folder each line runs in only while it is asked
  // to (the note costs a look at the process on every Enter): while blocks are.
  $effect(() => {
    if (!local || !live) return;
    void watchLocalSubmits(sessionId, fileLinksTracked).catch(writtenByCall);
  });

  // Leaving the structured view (and dropping its data) the moment the feature
  // is switched off keeps the terminal in its plain state.
  $effect(() => {
    if (!jsonViewEnabled && structured) setStructured(false);
  });

  onDestroy(() => {
    observer?.disconnect();
    container?.removeEventListener("wheel", onZoomWheel, { capture: true });
    container?.removeEventListener("keydown", onCompletionShortcut, { capture: true });
    unlisten.forEach((u) => u());
    // The highlighter's release timer stops with the terminal: its callback
    // writes to a `term` that is about to be disposed (ADR 0102).
    highlighter?.reset();
    completionHandle?.cancel();
    stopThinkingIndicator();
    if (completionTimer) clearTimeout(completionTimer);
    ghostDecoration?.dispose();
    ghostMarker?.dispose();
    // The session is NOT ended here (ADR 0017): it belongs to the tab, not to
    // this component — `closeTabFully` ends it. A tab handed to another window
    // unmounts its terminal while the session lives on.
    searchAddon?.dispose();
    serializer?.dispose();
    webLinks?.dispose();
    linkGate.dispose();
    fileLinkProvider?.dispose();
    fileLinks?.dispose();
    seedMark?.dispose();
    webgl?.dispose();
    term?.dispose();
  });
</script>

<div class="relative h-full w-full" class:vt-links-quiet={linksQuiet}>
  <!-- px-2 pt-1: lift the console text off the left edge and the tab-bar border.
       The padding lives on this OUTER wrapper, never on `container`: FitAddon sizes
       the grid from its parent's getComputedStyle height/width, which under
       border-box INCLUDES padding — padded, the grid came out up to 4px too tall and
       its (positioned) canvas painted over the status bar's top border. The strip is
       tinted with the terminal bg to blend; overflow-hidden clips any sub-pixel rest
       (fractional Windows scaling). -->
  <div
    onmousedown={onMouseDown}
    oncontextmenu={onContextMenu}
    role="presentation"
    class="h-full w-full overflow-hidden px-2 pt-1"
    style="background-color: {termBg}"
  >
    <div bind:this={container} class="h-full w-full"></div>
  </div>
  <!-- Closing the menu hands focus back to the terminal: otherwise copy/paste
       from the menu leaves keystrokes going nowhere. Actions that move focus on
       purpose (find, explain) run after `onclose` and take it from here. -->
  <ContextMenu
    menu={ctxMenu}
    onclose={() => {
      ctxMenu = null;
      term?.focus();
    }}
  />
  <!-- Structured JSON log view (Phase 10). The Raw ↔ Table switch lives in the
       session bar above the terminal (+page.svelte), not floating over it. -->
  {#if structured}
    <div class="absolute inset-0 z-10">
      <JsonLogView entries={jsonEntries} onClear={clearJson} />
    </div>
  {/if}
  <!-- Ctrl+R command-history overlay (Phase 23). -->
  <CommandHistory
    open={history.open}
    items={history.items}
    loading={history.loading}
    error={history.error}
    onaccept={acceptHistory}
    onclose={() => {
      history.open = false;
      term?.focus();
    }}
  />
  <TerminalPasteDialog
    open={pendingPaste !== null}
    text={pendingPaste ?? ""}
    continuation={pasteShell === "posix"}
    singleLineOnly={safePaste}
    onpaste={finishPaste}
    oncancel={cancelPaste}
  />
  <!-- The first AI completion of a session asks once: what leaves, to which
       endpoint, and that a suggestion never runs by itself. -->
  <AiInlineConsentDialog
    open={inlineConsent !== null}
    endpointName={inlineConsent ? completionEndpoint(inlineConsent.settings)?.name ?? "" : ""}
    endpointUrl={inlineConsent ? completionEndpoint(inlineConsent.settings)?.baseUrl ?? "" : ""}
    scope={settings.ai.inlineCompleteContext}
    preview={inlineConsent ? completionUserMessage(inlineConsent) : ""}
    onconfirm={confirmInlineConsent}
    oncancel={cancelInlineConsent}
  />
  <!-- Full-buffer search overlay (Phase 10). It never grows past its pane: the
       field shrinks first, then the buttons wrap to a second row, and that row
       wraps too where even it does not fit — a narrow pane otherwise saw the bar,
       then the row of buttons, spill over the docks beside it. -->
  {#if search.open}
    <div
      class="absolute right-2 top-2 z-20 flex max-w-[calc(100%-1rem)] flex-wrap items-center justify-end gap-1 rounded border border-edge bg-panel-alt/95 px-2 py-1 shadow-lg"
      data-testid="terminal-search"
    >
      <div class="flex min-w-0 flex-[1_1_9rem] items-center gap-1">
        <Icon name="search" size={14} class="shrink-0 text-muted" />
        <!-- eslint-disable-next-line vterm/filter-field -- the terminal's search in the scrollback (Cmd+F), not a filter of a list -->
        <input
          bind:this={searchInput}
          bind:value={search.query}
          oninput={runSearch}
          onkeydown={onSearchKey}
          type="text"
          spellcheck="false"
          placeholder={t("search.placeholder")}
          aria-label={t("search.placeholder")}
          class="w-44 min-w-0 flex-1 bg-transparent text-sm text-text outline-none placeholder:text-muted"
        />
        <span
          role="status"
          aria-live="polite"
          class="min-w-14 text-right text-xs tabular-nums {searchInvalid ? 'text-danger' : 'text-muted'}"
        >
          {#if searchInvalid}
            {t("search.invalidRegex")}
          {:else if search.query}{countLabel || t("search.noResults")}{/if}
        </span>
      </div>
      <div class="flex min-w-0 flex-wrap items-center justify-end gap-1">
        <button
          type="button"
          onclick={() => {
            settings.searchOptions.caseSensitive = !opts.caseSensitive;
            runSearch();
          }}
          use:tooltip={t("search.caseSensitive")}
          aria-label={t("search.caseSensitive")}
          aria-pressed={opts.caseSensitive}
          class="rounded px-1 text-xs font-medium {opts.caseSensitive
            ? 'bg-edge text-accent'
            : 'text-muted hover:text-accent'}">Aa</button
        >
        <button
          type="button"
          onclick={() => {
            settings.searchOptions.wholeWord = !opts.wholeWord;
            runSearch();
          }}
          use:tooltip={t("search.wholeWord")}
          aria-label={t("search.wholeWord")}
          aria-pressed={opts.wholeWord}
          class="rounded px-1 text-xs font-medium {opts.wholeWord
            ? 'bg-edge text-accent'
            : 'text-muted hover:text-accent'}">W</button
        >
        <button
          type="button"
          onclick={() => {
            settings.searchOptions.regex = !opts.regex;
            runSearch();
          }}
          use:tooltip={t("search.regex")}
          aria-label={t("search.regex")}
          aria-pressed={opts.regex}
          class="rounded px-1 text-xs font-medium {opts.regex
            ? 'bg-edge text-accent'
            : 'text-muted hover:text-accent'}">.*</button
        >
        <button
          type="button"
          onclick={prevMatch}
          use:tooltip={t("search.prev")}
          aria-label={t("search.prev")}
          class="rounded p-0.5 text-muted hover:text-accent"
        >
          <Icon name="chevronUp" size={14} />
        </button>
        <button
          type="button"
          onclick={nextMatch}
          use:tooltip={t("search.next")}
          aria-label={t("search.next")}
          class="rounded p-0.5 text-muted hover:text-accent"
        >
          <Icon name="chevronDown" size={14} />
        </button>
        <button
          type="button"
          onclick={copyContext}
          use:tooltip={t("search.copyContext")}
          aria-label={t("search.copyContext")}
          class="rounded p-0.5 text-muted hover:text-accent"
        >
          <Icon name="copy" size={13} />
        </button>
        <button
          type="button"
          onclick={closeSearch}
          use:tooltip={t("search.close")}
          aria-label={t("search.close")}
          class="rounded p-0.5 text-muted hover:text-danger"
        >
          <Icon name="close" size={14} />
        </button>
      </div>
    </div>
  {/if}
  <!-- Visual bell: a brief flash drawn on top of the terminal. -->
  {#if flashing}
    <div
      class="pointer-events-none absolute inset-0 bg-accent/25 ring-2 ring-inset ring-accent"
    ></div>
  {/if}
</div>

<style>
  /* addon-search renders match highlights as global DOM decorations
     (.xterm-find-result-decoration; the active one also gets
     .xterm-find-active-result-decoration), so these need :global. The active
     match grows in briefly when we navigate to it, making the jump obvious.
     Honors reduced motion (`data-motion`) via the global guard in app.css plus the
     explicit override below. */
  :global(.xterm-find-result-decoration) {
    border-radius: 2px;
  }
  :global(.xterm-find-active-result-decoration) {
    border-radius: 2px;
    transform-origin: center;
    animation: vterm-find-active-in var(--motion-base, 200ms) ease-out;
  }
  @keyframes -global-vterm-find-active-in {
    from {
      transform: scale(0.5);
    }
    60% {
      transform: scale(1.18);
    }
    to {
      transform: scale(1);
    }
  }
  :global(:root[data-motion="reduce"] .xterm-find-active-result-decoration) {
    animation: none;
  }
</style>
