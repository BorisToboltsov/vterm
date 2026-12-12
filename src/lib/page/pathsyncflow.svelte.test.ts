import { flushSync } from "svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  writeToTerminal: vi.fn(async (_id: string, _data: Uint8Array, _setup?: boolean) => {}),
  setServerPathSync: vi.fn(async (id: string, mode: string | null) => ({ id, pathSync: mode }) as unknown),
  /** The server's word on the terminal (`shell_user`): what `frontOf` says, by session. */
  shellUser: vi.fn(async (_id: string): Promise<ShellUserReport> => ({ files: "u", login: "u", shell: "u", hidden: false, front: "prompt" })),
}));
vi.mock("../api", () => api);
const toasts = vi.hoisted(() => ({ notifyError: vi.fn() }));
vi.mock("../stores/toasts.svelte", () => toasts);

import { createPathSyncFlow, type PathSyncFlow } from "./pathsyncflow.svelte";
import { settings } from "../settings/settings.svelte";
import type { ShellFront, ShellUserReport } from "../files/fileuser";
import {
  OSC7_SETUP,
  SETUP_ANSWER_MS,
  SETUP_PAUSES_MS,
  SETUP_WAIT_MS,
  type Screen,
} from "../pathsync/shellintegration";
import { captureDiag, setDiagThreshold } from "../api/diag";
import { submitLine } from "../terminal/terminput";
import type { Tab } from "../stores/tabs.svelte";
import type { ServerProfile } from "../types";

const DELAY = 500;

const tab = (sessionId: string, over: Partial<Tab> = {}): Tab =>
  ({
    sessionId,
    kind: "ssh",
    serverId: `srv-${sessionId}`,
    alias: sessionId,
    status: "Connected",
    gen: 0,
    ...over,
  }) as Tab;

const server = (id: string, pathSync: string | null | undefined): ServerProfile =>
  ({ id, alias: `alias-${id}`, pathSync }) as ServerProfile;

/** The bytes of the setup command, as typed into a shell. */
const SETUP = Array.from(new TextEncoder().encode(submitLine(OSC7_SETUP)));
const typed = () => api.writeToTerminal.mock.calls.map(([id, data]) => [id, Array.from(data)]);
const asks = () => api.shellUser.mock.calls.length;

/** What the terminal is, as the page reads it: its buffer and its cursor line. */
interface OnScreen {
  screen: Screen | null;
  line: string;
}

let frontOf: (id: string) => ShellFront;
let onScreen: (id: string) => OnScreen;
const AT_PROMPT: OnScreen = { screen: "normal", line: "user@host:~$ " };

/** Let the asks of the terminal answer — the line is typed only once they have. */
const answered = () => vi.advanceTimersByTimeAsync(0);
/** The next ask of a held terminal comes after this pause. */
const waits = (round: number) => vi.advanceTimersByTimeAsync(SETUP_PAUSES_MS[Math.min(round, SETUP_PAUSES_MS.length - 1)]);

function harness(tabs: Tab[], servers: ServerProfile[], cwd: Record<string, string> = {}) {
  const state = $state({ tabs, servers });
  const saved = vi.fn((s: ServerProfile) => {
    state.servers = state.servers.map((x) => (x.id === s.id ? s : x));
  });
  const forgetCwd = vi.fn((id: string) => delete cwd[id]);
  let flow!: PathSyncFlow;
  const cleanup = $effect.root(() => {
    flow = createPathSyncFlow({
      findTab: (id) => state.tabs.find((t) => t.sessionId === id),
      servers: () => state.servers,
      serverSaved: saved,
      isProd: (id) => id === "prod",
      terminalCwd: (id) => cwd[id] ?? null,
      forgetCwd,
      promptDelayMs: DELAY,
      screen: (id) => onScreen(id).screen,
      promptLine: (id) => onScreen(id).line,
    });
  });
  flushSync();
  return { flow, state, saved, forgetCwd, cleanup };
}

/** An "always" server, connected: the first ask of its terminal just answered `front`. */
async function connectedAt(front: ShellFront, shown: OnScreen = AT_PROMPT) {
  frontOf = () => front;
  onScreen = () => shown;
  const h = harness([tab("a")], [server("srv-a", "auto")]);
  h.flow.connected(tab("a"), { attach: false, pendingCommand: false });
  await vi.advanceTimersByTimeAsync(DELAY);
  return h;
}

const localBefore = settings.localPathSync;
beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  frontOf = () => "prompt";
  onScreen = () => AT_PROMPT;
  api.shellUser.mockImplementation(async (id) => ({ files: "u", login: "u", shell: "u", hidden: false, front: frontOf(id) }));
});
afterEach(() => {
  vi.useRealTimers();
  settings.localPathSync = localBefore;
});

describe("path sync flow: turning it on", () => {
  it("a server without an answer asks first and follows nothing until answered", () => {
    const { flow, cleanup } = harness([tab("a"), tab("prod")], [server("srv-a", null), server("srv-prod", null)]);
    flow.enable("a");
    expect(flow.ask).toEqual({ sessionId: "a", kind: "ssh", target: "alias-srv-a", prod: false, needsSetup: true });
    expect(flow.following.a).toBeFalsy();
    expect(typed()).toEqual([]);
    flow.cancel();
    flow.enable("prod");
    expect(flow.ask?.prod).toBe(true);
    cleanup();
  });

  it("an answer it does not know reads as no answer — it asks, never types unasked", () => {
    const { flow, cleanup } = harness([tab("a")], [server("srv-a", "always-and-forever")]);
    flow.enable("a");
    expect(flow.ask?.sessionId).toBe("a");
    expect(typed()).toEqual([]);
    cleanup();
  });

  it("a server that answered starts at once, typing the setup into a shell that reported nothing", async () => {
    const { flow, cleanup } = harness([tab("a"), tab("b")], [server("srv-a", "auto"), server("srv-b", "manual")], {
      b: "/srv",
    });
    flow.enable("a");
    flow.enable("b");
    expect(flow.ask).toBeNull();
    expect([flow.following.a, flow.following.b]).toEqual([true, true]);
    // Both at their prompt: nothing to wait for.
    await answered();
    // b's shell already reports its folder: nothing to type there.
    expect(typed()).toEqual([["a", SETUP]]);
    expect(asks()).toBe(1);
    // Said to be the setup line: what the shell answers places the command before it.
    expect(api.writeToTerminal.mock.calls[0][2]).toBe(true);
    expect(flow.integrated("a")).toBe(true);
    cleanup();
  });

  it("a local tab reads its answer from settings and never needs the setup", () => {
    settings.localPathSync = "manual";
    const { flow, cleanup } = harness([tab("l", { kind: "local" })], []);
    expect(flow.needsSetup("l")).toBe(false);
    flow.enable("l");
    expect(flow.following.l).toBe(true);
    expect(typed()).toEqual([]);
    cleanup();
  });

  it("the dock's switch turns off at once and on through the question", () => {
    const { flow, cleanup } = harness([tab("a")], [server("srv-a", "manual")]);
    flow.toggle("a");
    expect(flow.following.a).toBe(true);
    flow.toggle("a");
    expect(flow.following.a).toBe(false);
    cleanup();
    const asking = harness([tab("q")], [server("srv-q", null)]);
    asking.flow.toggle("q");
    expect(asking.flow.ask?.sessionId).toBe("q");
    expect(asking.flow.following.q).toBeFalsy();
    asking.cleanup();
  });

  it("the setup is typed once per shell", async () => {
    const cwd: Record<string, string> = {};
    const { flow, cleanup } = harness([tab("a")], [server("srv-a", "manual")], cwd);
    flow.enable("a");
    flow.toggle("a");
    flow.toggle("a");
    await answered();
    expect(typed()).toEqual([["a", SETUP]]);
    expect(flow.needsSetup("a")).toBe(false);
    // The shell answers it with its folder: the setup stays taken.
    cwd.a = "/home/u";
    vi.advanceTimersByTime(SETUP_ANSWER_MS);
    expect([flow.following.a, flow.integrated("a")]).toEqual([true, true]);
    flow.toggle("a");
    flow.toggle("a");
    expect(typed()).toEqual([["a", SETUP]]);
    expect(toasts.notifyError).not.toHaveBeenCalled();
    cleanup();
  });

  it("following is read-only outside the flow", () => {
    const { flow, cleanup } = harness([], []);
    // Compile-time: the page cannot start following past `start`.
    const neverRun = () => {
      // @ts-expect-error — following is read-only outside the flow
      flow.following.a = true;
    };
    expect(typeof neverRun).toBe("function");
    cleanup();
  });
});

describe("path sync flow: a setup the shell never answered", () => {
  it("goes off with a word why, and turning it on again types the setup again", async () => {
    const { flow, cleanup } = harness([tab("a")], [server("srv-a", "manual")]);
    flow.toggle("a");
    await answered();
    vi.advanceTimersByTime(SETUP_ANSWER_MS - 1);
    expect(flow.following.a).toBe(true);
    vi.advanceTimersByTime(1);
    expect(flow.following.a).toBe(false);
    expect(flow.integrated("a")).toBe(false);
    expect(flow.needsSetup("a")).toBe(true);
    expect(toasts.notifyError).toHaveBeenCalledTimes(1);
    expect(String(toasts.notifyError.mock.calls[0][0])).toContain("bash");
    expect(toasts.notifyError.mock.calls[0][1]).toEqual({ source: "terminal", sessionId: "a" });
    flow.toggle("a");
    expect(flow.following.a).toBe(true);
    await answered();
    expect(typed()).toEqual([
      ["a", SETUP],
      ["a", SETUP],
    ]);
    cleanup();
  });

  it("a question still asked shows the setup again", async () => {
    const { flow, cleanup } = harness([tab("a")], [server("srv-a", null)]);
    flow.enable("a");
    void flow.answer("once");
    await answered();
    vi.advanceTimersByTime(SETUP_ANSWER_MS);
    flow.enable("a");
    expect(flow.ask?.needsSetup).toBe(true);
    cleanup();
  });

  it("turned off before the answer was due: nothing said, the next turn-on types it again", async () => {
    setDiagThreshold("debug");
    const heard = captureDiag();
    try {
      const { flow, cleanup } = harness([tab("a")], [server("srv-a", "manual")]);
      flow.toggle("a");
      await answered();
      flow.toggle("a");
      vi.advanceTimersByTime(SETUP_ANSWER_MS);
      expect(toasts.notifyError).not.toHaveBeenCalled();
      expect(heard.events().map((e) => [e.level, e.source, e.sid])).toEqual([["debug", "terminal", "a"]]);
      expect(heard.events()[0].text).toContain("typed again");
      flow.toggle("a");
      await answered();
      expect(typed()).toEqual([
        ["a", SETUP],
        ["a", SETUP],
      ]);
      cleanup();
    } finally {
      heard.stop();
    }
  });

  it("a setup that did not reach the terminal goes off at once and says why", async () => {
    api.writeToTerminal.mockRejectedValueOnce(new Error("no session"));
    const { flow, cleanup } = harness([tab("a")], [server("srv-a", "manual")]);
    flow.toggle("a");
    await answered();
    expect(flow.following.a).toBe(false);
    expect(flow.needsSetup("a")).toBe(true);
    expect(toasts.notifyError).toHaveBeenCalledTimes(1);
    expect(String(toasts.notifyError.mock.calls[0][0])).toContain("no session");
    // The wait went with it: nothing is said twice.
    vi.advanceTimersByTime(SETUP_ANSWER_MS);
    expect(toasts.notifyError).toHaveBeenCalledTimes(1);
    cleanup();
  });

  it("'always' on connect goes off the same way in a shell that does not take it", async () => {
    const { flow, cleanup } = harness([tab("a")], [server("srv-a", "auto")]);
    flow.connected(tab("a"), { attach: false, pendingCommand: false });
    await vi.advanceTimersByTimeAsync(DELAY);
    expect(typed()).toEqual([["a", SETUP]]);
    vi.advanceTimersByTime(SETUP_ANSWER_MS);
    expect(flow.following.a).toBe(false);
    expect(toasts.notifyError).toHaveBeenCalledTimes(1);
    cleanup();
  });

  it("the end of the session ends the wait", async () => {
    const { flow, cleanup } = harness([tab("a"), tab("b")], [server("srv-a", "manual"), server("srv-b", "manual")]);
    flow.toggle("a");
    flow.toggle("b");
    await answered();
    expect(typed()).toHaveLength(2);
    flow.closed("a");
    flow.forget("b");
    vi.advanceTimersByTime(SETUP_ANSWER_MS);
    expect(toasts.notifyError).not.toHaveBeenCalled();
    cleanup();
  });

  it("a tab from another window goes on waiting for an answer its shell has not given", () => {
    const cwd: Record<string, string> = { done: "/srv" };
    const { flow, cleanup } = harness([tab("w"), tab("done")], [server("srv-w", "manual"), server("srv-done", "manual")], cwd);
    flow.adopt("w", { following: true, integrated: true });
    flow.adopt("done", { following: true, integrated: true });
    vi.advanceTimersByTime(SETUP_ANSWER_MS);
    expect([flow.following.w, flow.integrated("w")]).toEqual([false, false]);
    expect([flow.following.done, flow.integrated("done")]).toEqual([true, true]);
    expect(toasts.notifyError).toHaveBeenCalledTimes(1);
    cleanup();
  });
});

describe("path sync flow: the question's answer", () => {
  it("'this time' follows and saves nothing", async () => {
    const { flow, saved, cleanup } = harness([tab("a")], [server("srv-a", null)]);
    flow.enable("a");
    await flow.answer("once");
    expect(flow.ask).toBeNull();
    expect(flow.following.a).toBe(true);
    await answered();
    expect(typed()).toEqual([["a", SETUP]]);
    expect(api.setServerPathSync).not.toHaveBeenCalled();
    expect(saved).not.toHaveBeenCalled();
    cleanup();
  });

  it("'always' and 'by hand' are saved in the server's profile", async () => {
    const { flow, state, cleanup } = harness([tab("a"), tab("b")], [server("srv-a", null), server("srv-b", null)]);
    flow.enable("a");
    await flow.answer("always");
    flow.enable("b");
    await flow.answer("manual");
    expect(api.setServerPathSync.mock.calls).toEqual([
      ["srv-a", "auto"],
      ["srv-b", "manual"],
    ]);
    expect(state.servers.map((s) => s.pathSync)).toEqual(["auto", "manual"]);
    cleanup();
  });

  it("a local tab's lasting answer goes to settings, not the backend", async () => {
    settings.localPathSync = "ask";
    const { flow, cleanup } = harness([tab("l", { kind: "local" })], []);
    flow.enable("l");
    expect(flow.ask?.target).toBeNull();
    await flow.answer("always");
    expect(settings.localPathSync).toBe("auto");
    expect(api.setServerPathSync).not.toHaveBeenCalled();
    expect(flow.following.l).toBe(true);
    cleanup();
  });

  it("a failed save leaves following on and says why", async () => {
    api.setServerPathSync.mockRejectedValueOnce(new Error("disk full"));
    const { flow, cleanup } = harness([tab("a")], [server("srv-a", null)]);
    flow.enable("a");
    await flow.answer("always");
    expect(flow.following.a).toBe(true);
    expect(toasts.notifyError).toHaveBeenCalledTimes(1);
    expect(String(toasts.notifyError.mock.calls[0][0])).toContain("disk full");
    cleanup();
  });

  it("an answer for a tab that has gone does nothing", async () => {
    const { flow, state, cleanup } = harness([tab("a")], [server("srv-a", null)]);
    flow.enable("a");
    state.tabs = [];
    await flow.answer("always");
    expect(flow.following.a).toBeFalsy();
    expect(api.setServerPathSync).not.toHaveBeenCalled();
    cleanup();
  });
});

describe("path sync flow: connect and end of a session", () => {
  it("'always' types the setup into a fresh SSH shell once its prompt is up", async () => {
    const { flow, cleanup } = harness([tab("a")], [server("srv-a", "auto")]);
    flow.connected(tab("a"), { attach: false, pendingCommand: false });
    expect(flow.following.a).toBeFalsy();
    await vi.advanceTimersByTimeAsync(DELAY);
    expect(flow.following.a).toBe(true);
    expect(typed()).toEqual([["a", SETUP]]);
    cleanup();
  });

  it("not into a shell that runs a program of its own, and not after the session dropped", () => {
    const { flow, state, cleanup } = harness([tab("c"), tab("p"), tab("d")], [
      server("srv-c", "auto"),
      server("srv-p", "auto"),
      server("srv-d", "auto"),
    ]);
    flow.connected(tab("c"), { attach: true, pendingCommand: false });
    flow.connected(tab("p"), { attach: false, pendingCommand: true });
    flow.connected(tab("d"), { attach: false, pendingCommand: false });
    state.tabs = state.tabs.map((x) => (x.sessionId === "d" ? { ...x, status: "Disconnected" } : x));
    vi.advanceTimersByTime(DELAY);
    expect([flow.following.c, flow.following.p, flow.following.d]).toEqual([undefined, undefined, undefined]);
    expect(typed()).toEqual([]);
    cleanup();
  });

  it("'ask' and 'by hand' do nothing on connect; a local 'always' follows at once", () => {
    settings.localPathSync = "auto";
    const { flow, cleanup } = harness([tab("q"), tab("m"), tab("l", { kind: "local" })], [
      server("srv-q", null),
      server("srv-m", "manual"),
    ]);
    const none = { attach: false, pendingCommand: false };
    flow.connected(tab("q"), none);
    flow.connected(tab("m"), none);
    flow.connected(tab("l", { kind: "local" }), none);
    expect(flow.following.l).toBe(true);
    vi.advanceTimersByTime(DELAY);
    expect([flow.following.q, flow.following.m]).toEqual([undefined, undefined]);
    expect(typed()).toEqual([]);
    cleanup();
  });

  it("the end of a session stops following and forgets its shell", async () => {
    const { flow, forgetCwd, cleanup } = harness([tab("a"), tab("b")], [server("srv-a", "manual"), server("srv-b", null)]);
    flow.enable("a");
    flow.enable("b");
    await answered();
    flow.closed("a");
    flow.closed("b");
    expect(flow.following.a).toBe(false);
    expect(flow.needsSetup("a")).toBe(true);
    expect(flow.ask).toBeNull();
    expect(forgetCwd.mock.calls).toEqual([["a"], ["b"]]);
    // The new shell knows nothing typed into the old one.
    flow.enable("a");
    await answered();
    expect(typed()).toEqual([
      ["a", SETUP],
      ["a", SETUP],
    ]);
    cleanup();
  });

  it("a tab from another window keeps what it carried, without typing anything", () => {
    const { flow, cleanup } = harness([tab("w")], [server("srv-w", null)]);
    flow.adopt("w", { following: true, integrated: true });
    expect(flow.following.w).toBe(true);
    expect(flow.integrated("w")).toBe(true);
    expect(typed()).toEqual([]);
    flow.forget("w");
    expect([flow.following.w, flow.integrated("w")]).toEqual([undefined, false]);
    cleanup();
  });
});

// The line is typed into a terminal at its own prompt, and into nothing else
// (ADR 0096). It used to be typed at a fixed pause after the connect whatever
// stood in front of the shell, and a password change the login forced read it
// as the password. What stands in front is the server's to say (`shell_user`:
// the process tree the file panel reads); where the tree cannot be read, and
// for what no process shows, the screen is read.
describe("path sync flow: the line waits for a terminal at its prompt", () => {
  it("a program in front of the shell: the line waits for it, and is typed once the shell is back", async () => {
    const { flow, cleanup } = await connectedAt("held");
    // Following is on from the connect, but nothing was typed into a held terminal.
    expect([flow.following.a, flow.integrated("a"), flow.needsSetup("a"), typed().length]).toEqual([true, false, true, 0]);
    expect(asks()).toBe(1);
    frontOf = () => "prompt";
    await waits(0);
    expect(typed()).toEqual([["a", SETUP]]);
    expect(flow.integrated("a")).toBe(true);
    cleanup();
  });

  it("asked again after each pause; a terminal held for the whole wait turns following off with a word why", async () => {
    const heard = captureDiag();
    try {
      const { flow, cleanup } = await connectedAt("held");
      for (const pause of SETUP_PAUSES_MS) await vi.advanceTimersByTimeAsync(pause);
      // Once on the connect, then once after each pause — for `SETUP_WAIT_MS` in all.
      expect(asks()).toBe(1 + SETUP_PAUSES_MS.length);
      expect(SETUP_PAUSES_MS.reduce((sum, pause) => sum + pause, 0)).toBe(SETUP_WAIT_MS);
      expect(typed()).toEqual([]);
      expect([flow.following.a, flow.integrated("a"), flow.needsSetup("a")]).toEqual([false, false, true]);
      expect(toasts.notifyError).toHaveBeenCalledTimes(1);
      expect(String(toasts.notifyError.mock.calls[0][0])).toContain("15 s");
      expect(toasts.notifyError.mock.calls[0][1]).toEqual({ source: "terminal", sessionId: "a" });
      // Said once while it waited, and as a warning when it gave up.
      expect(heard.events().filter((e) => e.sid === "a").map((e) => [e.level, e.text])).toEqual([
        ["info", "path sync waits: a program has the terminal"],
        ["warn", "path sync setup was not typed: the terminal stayed held"],
      ]);
      // Turning it on asks again — and a shell at its prompt takes the line.
      frontOf = () => "prompt";
      flow.toggle("a");
      await answered();
      expect(typed()).toEqual([["a", SETUP]]);
      cleanup();
    } finally {
      heard.stop();
    }
  });

  it("a tree the server cannot read is no verdict: the screen decides", async () => {
    const { flow, cleanup } = await connectedAt("unknown", { screen: "alternate", line: "" });
    expect(typed()).toEqual([]);
    // A question for a secret under the cursor: some program's, whatever the tree failed to say.
    onScreen = () => ({ screen: "normal", line: "New password: " });
    await waits(0);
    expect(typed()).toEqual([]);
    expect(flow.following.a).toBe(true);
    onScreen = () => AT_PROMPT;
    await waits(1);
    expect(typed()).toEqual([["a", SETUP]]);
    cleanup();
  });

  it("the tree says a prompt and the screen asks for a secret: held — a shell's own `read` is no process", async () => {
    const { flow, cleanup } = await connectedAt("prompt", { screen: "normal", line: "(current) UNIX password: " });
    expect(typed()).toEqual([]);
    // Waiting, not given up on: following stays on.
    expect(flow.following.a).toBe(true);
    onScreen = () => AT_PROMPT;
    await waits(0);
    expect(typed()).toEqual([["a", SETUP]]);
    cleanup();
  });

  it("a probe that did not answer is no verdict either", async () => {
    api.shellUser.mockRejectedValueOnce(new Error("no session"));
    const { flow, cleanup } = await connectedAt("prompt");
    expect(typed()).toEqual([["a", SETUP]]);
    expect(flow.following.a).toBe(true);
    cleanup();
  });

  it("turned off while the terminal was held: nothing is typed when it comes free, and nothing is said", async () => {
    const { flow, cleanup } = await connectedAt("held");
    flow.toggle("a");
    expect(flow.following.a).toBe(false);
    frontOf = () => "prompt";
    await waits(0);
    await waits(1);
    expect(typed()).toEqual([]);
    expect(flow.integrated("a")).toBe(false);
    expect(toasts.notifyError).not.toHaveBeenCalled();
    cleanup();
  });

  it("the shell reports its folder by itself while the terminal is held: nothing is typed", async () => {
    const cwd: Record<string, string> = {};
    frontOf = () => "held";
    const { flow, cleanup } = harness([tab("a")], [server("srv-a", "auto")], cwd);
    flow.connected(tab("a"), { attach: false, pendingCommand: false });
    await vi.advanceTimersByTimeAsync(DELAY);
    expect(asks()).toBe(1);
    cwd.a = "/srv";
    await waits(0);
    await waits(1);
    expect([typed(), asks(), flow.following.a, flow.integrated("a")]).toEqual([[], 1, true, false]);
    cleanup();
  });

  it("the session ends while the terminal is held: the wait ends with it", async () => {
    const { flow, cleanup } = await connectedAt("held");
    flow.closed("a");
    frontOf = () => "prompt";
    await waits(0);
    expect([typed(), asks(), flow.following.a]).toEqual([[], 1, false]);
    expect(toasts.notifyError).not.toHaveBeenCalled();
    cleanup();
  });

  it("turned on by hand while a program has the terminal: the line waits there too", async () => {
    frontOf = () => "held";
    const { flow, cleanup } = harness([tab("a")], [server("srv-a", "manual")]);
    flow.toggle("a");
    await answered();
    expect([flow.following.a, typed().length]).toEqual([true, 0]);
    frontOf = () => "prompt";
    await waits(0);
    expect(typed()).toEqual([["a", SETUP]]);
    cleanup();
  });

  it("a tab from another window still waiting for its terminal goes on being asked; a local tab never is", async () => {
    frontOf = () => "held";
    const { flow, cleanup } = harness([tab("w"), tab("l", { kind: "local" })], [server("srv-w", "manual")]);
    flow.adopt("w", { following: true, integrated: false });
    flow.adopt("l", { following: true, integrated: false });
    await answered();
    expect(asks()).toBe(1);
    expect(typed()).toEqual([]);
    frontOf = () => "prompt";
    await waits(0);
    expect(typed()).toEqual([["w", SETUP]]);
    cleanup();
  });
});
