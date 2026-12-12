// Path sync, as the page drives it (v1.23, out of +page.svelte in v1.25.3): which
// sessions follow their terminal's folder, the command that makes an SSH shell
// report it, the question a server without an answer asks, and what a session's
// connect and end do to it. When to ask and whether to follow on connect is
// pathsync.ts; the folder the terminal reported is the page's.
//
// Following is this flow's own state and reads out read-only: it starts in
// `start` alone — by hand, from the question, on connect — so no path can skip
// the setup command or type it without the answer that allows it.
//
// The setup counts once the shell answers it with its folder: one that does not
// within SETUP_ANSWER_MS (not bash/zsh, or a program holding the terminal) has not
// taken it — following goes off with a word why, and turning it on types it again.
// It used to count once typed, and a shell that never answered kept path sync on
// and following nothing, with no way to type the setup again, for the whole session.
//
// Before it is typed the terminal is asked whether it is at its own prompt
// (`giveSetup`): a program holding it — the password change a login forces, vim,
// tmux — reads the line as its input. The line used to be typed at a fixed pause
// after the connect whatever stood in front, and a forced password change took it
// as the password (ADR 0096).

import { nullWrittenByCall, writtenByCall } from "../api/call";
import { setServerPathSync, shellUser, writeToTerminal } from "../api";
import { diag } from "../api/diag";
import { t } from "../i18n";
import type { PathSyncAsk } from "../pathsync/PathSyncDialog.svelte";
import {
  asksOnEnable,
  choiceMode,
  followsOnConnect,
  pathSyncMode,
  storedPathSync,
  type PathSyncChoice,
  type PathSyncMode,
} from "../pathsync/pathsync";
import { settings } from "../settings/settings.svelte";
import {
  needsShellSetup,
  OSC7_SETUP,
  SETUP_ANSWER_MS,
  SETUP_PAUSES_MS,
  SETUP_WAIT_MS,
  setupHeld,
  type Screen,
} from "../pathsync/shellintegration";
import { dockConnection, type Tab } from "../stores/tabs.svelte";
import { notifyError } from "../stores/toasts.svelte";
import { submitLine } from "../terminal/terminput";
import type { ServerProfile } from "../types";

/** What a session runs of its own once connected — the setup line would land there. */
export interface SessionRuns {
  attach: boolean;
  pendingCommand: boolean;
}

/** What the page tells the path-sync flow, each read when it is needed. */
export interface PathSyncDeps {
  findTab: (id: string) => Tab | null | undefined;
  servers: () => ServerProfile[];
  /** A profile the backend wrote back: the page puts it in its catalogue. */
  serverSaved: (server: ServerProfile) => void;
  isProd: (sessionId: string) => boolean;
  /** The folder the terminal of a session reported, if it did. */
  terminalCwd: (sessionId: string) => string | null;
  /** The session's shell is gone: forget the folder it reported. */
  forgetCwd: (sessionId: string) => void;
  /** The pause before typing into a freshly connected shell, so its prompt is up. */
  promptDelayMs: number;
  /** The buffer the terminal of a session shows; null — no terminal is there. */
  screen: (sessionId: string) => Screen | null;
  /** The text on the terminal's line up to its cursor. */
  promptLine: (sessionId: string) => string;
}

export function createPathSyncFlow(deps: PathSyncDeps) {
  const following = $state<Record<string, boolean>>({});
  // Sessions whose shell was given the setup command — it lasts as long as the shell,
  // once the shell answered it; until then `waiting` holds the time it has left.
  const integrated = $state<Record<string, boolean>>({});
  const waiting = new Map<string, ReturnType<typeof setTimeout>>();
  // Asks for a shell to come to its prompt, by session. A loop that sees its mark
  // gone stops: the session ended, or the line is being given anew.
  const settling = new Map<string, symbol>();
  let ask = $state<PathSyncAsk | null>(null);

  /** How path sync starts for a tab: the server's own answer from its profile; a
   *  local tab has no profile, so its answer lives in settings. */
  function modeOf(tab: Tab): PathSyncMode {
    if (tab.kind === "local") return settings.localPathSync;
    return pathSyncMode(deps.servers().find((s) => s.id === tab.serverId)?.pathSync);
  }

  /** Whether this session's shell still needs the setup command — never a local
   *  tab, whose folder comes from the OS. See needsShellSetup. */
  function needsSetup(id: string): boolean {
    return needsShellSetup(deps.findTab(id)?.kind, !!deps.terminalCwd(id), !!integrated[id]);
  }

  function stopWaiting(id: string) {
    clearTimeout(waiting.get(id));
    waiting.delete(id);
  }

  /**
   * The setup did not take: it counts as never typed, so the next turn-on types it
   * again, and following — on and following nothing — goes off. `said` is what the
   * user is told; a following they turned off themselves is told nothing.
   */
  function setupFailed(id: string, said: string) {
    stopWaiting(id);
    delete integrated[id];
    if (!following[id]) {
      diag.debug("terminal", "path sync setup did not take after following was turned off: it is typed again next time", undefined, {
        sid: id,
      });
      return;
    }
    following[id] = false;
    notifyError(said, { source: "terminal", sessionId: id });
  }

  /** The shell has SETUP_ANSWER_MS to report its folder after the setup. */
  function awaitAnswer(id: string) {
    stopWaiting(id);
    waiting.set(
      id,
      setTimeout(() => {
        waiting.delete(id);
        // Answered — or the session ended, which forgot it all.
        if (deps.terminalCwd(id) !== null || !integrated[id]) return;
        setupFailed(id, t("pathSync.noAnswer"));
      }, SETUP_ANSWER_MS),
    );
  }

  /**
   * Whether the terminal must not be typed into now (`setupHeld`). The server's
   * tree answers when it can — `shell_user`, the probe the file panel reads. One
   * that did not answer is no verdict (`call()` wrote it): the screen decides.
   */
  async function terminalHeld(id: string): Promise<boolean> {
    const report = await shellUser(id).catch(nullWrittenByCall);
    return setupHeld(report?.front ?? "unknown", deps.screen(id), deps.promptLine(id));
  }

  /**
   * Give the shell the setup command, once its terminal is at its own prompt. A
   * program holding the terminal would read the line as its input, so the
   * terminal is asked first (`terminalHeld`) and, while it is held, again after
   * each pause of `SETUP_PAUSES_MS` — for up to `SETUP_WAIT_MS`. A shell still
   * held then has not been given the command: following goes off with a word
   * why, and turning it on asks again.
   */
  async function giveSetup(id: string) {
    const mark = Symbol();
    settling.set(id, mark);
    // Whether this loop is still the one to type: the session ended, following
    // went off, or the line is being given anew.
    const mine = () => settling.get(id) === mark && !!following[id];
    let waited = 0;
    for (let round = 0; ; round++) {
      if (round > 0) {
        const pause = SETUP_PAUSES_MS[Math.min(round - 1, SETUP_PAUSES_MS.length - 1)];
        waited += pause;
        await new Promise<void>((done) => setTimeout(done, pause));
      }
      if (!mine()) return;
      // The shell reported its folder by itself meanwhile: nothing left to type.
      if (deps.terminalCwd(id) !== null) {
        settling.delete(id);
        return;
      }
      const held = await terminalHeld(id);
      if (!mine()) return;
      if (!held) break;
      if (round === 0) diag.info("terminal", "path sync waits: a program has the terminal", undefined, { sid: id });
      if (waited >= SETUP_WAIT_MS) {
        diag.warn("terminal", "path sync setup was not typed: the terminal stayed held", { waited }, { sid: id });
        return setupFailed(id, t("pathSync.held", { sec: waited / 1000 }));
      }
    }
    settling.delete(id);
    writeToTerminal(id, new TextEncoder().encode(submitLine(OSC7_SETUP)), true).catch((e: unknown) => {
      writtenByCall();
      if (integrated[id]) setupFailed(id, t("pathSync.setupNotSent", { error: String(e) }));
    });
    integrated[id] = true;
    awaitAnswer(id);
  }

  /**
   * The one place following starts. `typeSetup` has the shell given the setup
   * command first — once its terminal is at a prompt (`giveSetup`) — and waits
   * for the shell to answer it; for this session only, nothing is saved on the
   * server.
   */
  function start(id: string, typeSetup: boolean) {
    following[id] = true;
    if (typeSetup) void giveSetup(id);
  }

  /**
   * Turn path sync on for a session — the one dock-wide switch, whether it was
   * flipped in SFTP, in Git's toolbar or by Git's "Enable path sync" button. A
   * server without an answer asks first; one that has answered starts at once.
   */
  function enable(id: string) {
    if (following[id]) return;
    const tab = deps.findTab(id);
    if (!tab) return;
    if (!asksOnEnable(modeOf(tab))) {
      start(id, needsSetup(id));
      return;
    }
    ask = {
      sessionId: id,
      kind: tab.kind,
      target: tab.kind === "local" ? null : (deps.servers().find((s) => s.id === tab.serverId)?.alias ?? tab.alias),
      prod: deps.isProd(id),
      needsSetup: needsSetup(id),
    };
  }

  return {
    /** Which sessions follow their terminal. Read-only: following starts in this flow. */
    get following(): Readonly<Record<string, boolean>> {
      return following;
    },
    /** Whether this session's shell was given the setup command. */
    integrated(id: string): boolean {
      return !!integrated[id];
    },
    needsSetup,
    /** The question awaiting an answer (PathSyncDialog). */
    get ask(): PathSyncAsk | null {
      return ask;
    },
    enable,

    /** The dock's switch: off at once, on through `enable`. */
    toggle(id: string) {
      if (following[id]) {
        following[id] = false;
        return;
      }
      enable(id);
    },

    /** The question's answer: following starts either way — before a lasting
     *  answer is saved where this tab reads it, so a failed save leaves it on. */
    async answer(choice: PathSyncChoice) {
      const current = ask;
      ask = null;
      const tab = current ? deps.findTab(current.sessionId) : undefined;
      if (!current || !tab) return;
      start(current.sessionId, needsSetup(current.sessionId));
      const mode = choiceMode(choice);
      if (!mode) return;
      if (tab.kind === "local") {
        settings.localPathSync = mode;
        return;
      }
      try {
        deps.serverSaved(await setServerPathSync(tab.serverId, storedPathSync(mode)));
      } catch (e) {
        notifyError(t("pathSync.saveFailed", { error: String(e) }), { source: "terminal" });
      }
    },

    cancel() {
      ask = null;
    },

    /**
     * A session just connected: a server set to "always" starts following by
     * itself — typing the setup command into a fresh SSH shell, which has reported
     * no folder yet and knows nothing typed into the last one. Not in a shell
     * running a program of its own (container/pod, `port-forward`): the line would
     * land there — so `runs` is what the tab ran before its pending command was
     * consumed. Asked for after the same pause as a pending command, once the
     * prompt should be up; typed once the terminal is at that prompt (`giveSetup`).
     */
    connected(tab: Tab, runs: SessionRuns) {
      const id = tab.sessionId;
      if (following[id] || !followsOnConnect(modeOf(tab), runs)) return;
      if (!needsShellSetup(tab.kind, false, false)) {
        start(id, false);
        return;
      }
      setTimeout(() => {
        const now = deps.findTab(id);
        if (now && dockConnection(now.status) === "connected" && !following[id]) start(id, true);
      }, deps.promptDelayMs);
    },

    /** A session ended: its shell — and any command typed into it — is gone, so
     *  following stops; a reconnect starts it again only under "always". */
    closed(id: string) {
      following[id] = false;
      stopWaiting(id);
      settling.delete(id);
      delete integrated[id];
      deps.forgetCwd(id);
      if (ask?.sessionId === id) ask = null;
    },

    /** A tab arriving from another window carries what it had — not a start. A
     *  setup its shell has not answered yet goes on waiting here, and one still
     *  waiting for the terminal goes on being asked. */
    adopt(id: string, carried: { following: boolean; integrated: boolean }) {
      if (carried.following) following[id] = true;
      if (carried.integrated) {
        integrated[id] = true;
        if (deps.terminalCwd(id) === null) awaitAnswer(id);
      } else if (following[id] && needsShellSetup(deps.findTab(id)?.kind, false, false) && deps.terminalCwd(id) === null) {
        void giveSetup(id);
      }
    },

    /** The tab is gone from this window. */
    forget(id: string) {
      stopWaiting(id);
      settling.delete(id);
      delete following[id];
      delete integrated[id];
    },
  };
}

export type PathSyncFlow = ReturnType<typeof createPathSyncFlow>;
