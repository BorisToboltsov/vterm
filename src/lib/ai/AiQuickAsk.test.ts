import { render, screen } from "@testing-library/svelte";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AiChatRequest } from "./ai";

const aiChat = vi.fn<(req: AiChatRequest) => Promise<void>>();
const cancelAiChat = vi.fn<(streamId: string) => Promise<void>>();
const aiExec = vi.fn<(id: string, cmd: string, t: number) => Promise<unknown>>();
const writeToTerminal = vi.fn<(id: string, data: Uint8Array) => Promise<void>>();
const annotateRecording = vi.fn<(id: string, text: string) => Promise<void>>();
const copyText = vi.fn<(text: string) => void>();
vi.mock("../app/clipboard", () => ({ writeClipboard: (text: string) => copyText(text) }));
vi.mock("../api", () => ({
  aiChat: (req: AiChatRequest) => aiChat(req),
  cancelAiChat: (streamId: string) => cancelAiChat(streamId),
  aiExec: (id: string, cmd: string, tmo: number) => aiExec(id, cmd, tmo),
  writeToTerminal: (id: string, data: Uint8Array) => writeToTerminal(id, data),
  annotateRecording: (id: string, text: string) => annotateRecording(id, text),
}));

type Handler = (e: { payload: unknown }) => void;
const handlers: Record<string, Handler> = {};
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async (channel: string, cb: Handler) => {
    handlers[channel] = cb;
    return () => delete handlers[channel];
  }),
}));

import AiQuickAsk from "./AiQuickAsk.svelte";
import { settings } from "../settings/settings.svelte";
import { defaultAiSettings } from "./ai";
import { aiChatState } from "../stores/aichat.svelte";

function enableAi() {
  settings.ai = {
    ...defaultAiSettings(),
    enabled: true,
    endpoints: [
      {
        id: "ep1",
        name: "Local",
        provider: "openai",
        baseUrl: "http://localhost:11434/v1",
        model: "qwen2.5",
        hasKey: false,
      },
    ],
    activeEndpointId: "ep1",
  };
}

beforeEach(() => {
  localStorage.clear();
  settings.language = "en";
  settings.ai = defaultAiSettings();
  aiChatState.map = {};
  for (const k of Object.keys(handlers)) delete handlers[k];
  aiChat.mockReset().mockResolvedValue(undefined);
  cancelAiChat.mockReset().mockResolvedValue(undefined);
  aiExec.mockReset().mockResolvedValue({ stdout: "", stderr: "", exitCode: 0, timedOut: false });
  writeToTerminal.mockReset().mockResolvedValue(undefined);
  annotateRecording.mockReset().mockResolvedValue(undefined);
  copyText.mockReset();
});

describe("AiQuickAsk", () => {
  it("sends a question without context when there is nothing to attach", async () => {
    enableAi();
    const user = userEvent.setup();
    render(AiQuickAsk, { props: { open: true, sessionId: "s1", onclose: vi.fn() } });

    await user.type(screen.getByTestId("ai-quick-input"), "why 502?");
    await user.click(screen.getByTestId("ai-quick-send"));

    expect(screen.queryByTestId("ai-consent")).toBeNull();
    expect(aiChat).toHaveBeenCalledOnce();
    expect(aiChat.mock.calls[0][0].messages.at(-1)?.content).toBe("why 502?");
  });

  it("previews and asks consent before sending terminal context", async () => {
    enableAi();
    const user = userEvent.setup();
    render(AiQuickAsk, {
      props: {
        open: true,
        sessionId: "s1",
        getContext: () => ({ selection: "export TOKEN=secret123" }),
        onclose: vi.fn(),
      },
    });

    await user.type(screen.getByTestId("ai-quick-input"), "what is this?");
    await user.click(screen.getByTestId("ai-quick-send"));

    expect(screen.getByTestId("ai-consent")).toBeInTheDocument();
    expect(screen.getByTestId("ai-consent-preview")).toHaveTextContent("‹redacted›");
    expect(aiChat).not.toHaveBeenCalled();

    await user.click(screen.getByTestId("ai-consent-confirm"));
    expect(aiChat).toHaveBeenCalledOnce();
    const sent = aiChat.mock.calls[0][0].messages.at(-1)?.content ?? "";
    expect(sent).toContain("‹redacted›");
    expect(sent).not.toContain("secret123");
    expect(sent).toContain("what is this?");
  });

  it("inserts a proposed command instead of running it", async () => {
    enableAi();
    aiChatState.map = {
      s1: {
        messages: [
          {
            role: "assistant",
            content: "Check the port:\n\n```bash\nss -ltnp | grep 8080\n```",
          },
        ],
        executed: {},
        streaming: false,
        error: null,
        dialogStep: 0,
        dialogRunning: false,
        pending: null,
        ask: null,
        attachment: null,
        context: { includeBuffer: false, includeRecording: false, includeMetadata: false },
      },
    };
    const onInsert = vi.fn();
    render(AiQuickAsk, { props: { open: true, sessionId: "s1", onclose: vi.fn(), onInsert } });

    const insert = await screen.findByTestId("ai-quick-insert");
    await userEvent.setup().click(insert);
    expect(onInsert).toHaveBeenCalledWith("ss -ltnp | grep 8080");
  });

  it("offers Stop instead of Send while a reply is streaming", () => {
    enableAi();
    aiChatState.map = {
      s1: {
        messages: [{ role: "assistant", content: "" }],
        executed: {},
        streaming: true,
        error: null,
        dialogStep: 0,
        dialogRunning: false,
        pending: null,
        ask: null,
        attachment: null,
        context: { includeBuffer: false, includeRecording: false, includeMetadata: false },
      },
    };
    render(AiQuickAsk, { props: { open: true, sessionId: "s1", onclose: vi.fn() } });
    expect(screen.getByTestId("ai-quick-stop")).toBeInTheDocument();
    expect(screen.queryByTestId("ai-quick-send")).toBeNull();
  });
});
