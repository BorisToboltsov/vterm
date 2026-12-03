import { beforeEach, describe, expect, it, vi } from "vitest";
import { defaultAiSettings } from "../ai/ai";
import { startCompletion } from "./ai";

const calls = vi.fn<(...args: unknown[]) => Promise<unknown>>(async () => undefined);
const listens = vi.fn<(...args: unknown[]) => Promise<() => void>>();
vi.mock("./call", () => ({ call: (...args: unknown[]) => calls(...args) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: (...args: unknown[]) => listens(...args) }));

function completionInput() {
  const settings = defaultAiSettings();
  settings.enabled = true;
  settings.endpoints = [{
    id: "ep1", name: "Local", provider: "openai",
    baseUrl: "http://localhost:11434/v1", model: "qwen2.5", hasKey: false,
  }];
  settings.activeEndpointId = "ep1";
  return { settings, line: "git st", tail: "", shell: "zsh", isLocal: true, scope: "line" as const };
}

beforeEach(() => {
  calls.mockClear();
  listens.mockReset();
});

describe("startCompletion cancellation", () => {
  it("disposes listeners that finish registering after cancellation", async () => {
    let releaseFirst: ((unlisten: () => void) => void) | undefined;
    const first = new Promise<() => void>((resolve) => { releaseFirst = resolve; });
    const dispose = vi.fn();
    listens.mockReturnValueOnce(first);

    const handle = startCompletion(completionInput());
    handle.cancel();
    expect(await handle.promise).toBeNull();
    releaseFirst?.(dispose);
    await vi.waitFor(() => expect(dispose).toHaveBeenCalledOnce());
    expect(listens).toHaveBeenCalledTimes(1);
    expect(calls).not.toHaveBeenCalled();
  });
});
