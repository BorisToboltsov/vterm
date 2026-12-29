import { describe, expect, it } from "vitest";
import { Terminal } from "@xterm/xterm";
import { parseOsc7 } from "./osc";
import { compileRules, createHighlighter } from "./highlight";
import { defaultHighlightRules } from "../settings/settings.svelte";

// Integration guard for the "follow terminal" feature: a real xterm must invoke our
// OSC 7 handler for the shell-integration cwd sequence — both for raw output and
// after it passes through the log-highlight pipeline (which wraps/keeps escapes).
describe("OSC 7 reaches the terminal handler", () => {
  async function capture(data: string): Promise<string | null> {
    const term = new Terminal({ allowProposedApi: true });
    let got: string | null = null;
    term.parser.registerOscHandler(7, (d) => {
      got = parseOsc7(d);
      return true;
    });
    await new Promise<void>((r) => term.write(data, () => r()));
    return got;
  }

  it("fires for a raw OSC 7 (BEL-terminated) sequence", async () => {
    expect(await capture("\x1b]7;file://ubuntu/var/log\x07")).toBe("/var/log");
  });

  it("still fires after highlighting with the default rules", async () => {
    const hl = createHighlighter(compileRules(defaultHighlightRules()));
    const processed = hl.feed("\x1b]7;file://ubuntu/var/log\x07") + hl.flush();
    expect(await capture(processed)).toBe("/var/log");
  });
});

// The bug of ADR 0101, against a real xterm: systemd's shell integration emits
// OSC 3008 (`…;exit=success ESC \`) before every prompt, and the default SUCCESS
// rule matched inside it — xterm closed the OSC at the inserted SGR and printed
// `success` as text before the prompt. The stream must reach the screen untouched,
// whether the sequence arrives whole or cut by a packet.
describe("OSC 3008 (systemd) survives the default highlight rules", () => {
  const ST = "\x1b\\";
  const OSC3008 =
    "\x1b]3008;end=5abf8a5e-40e1-4f3d-9a2c-8f0b7d3e1c22;exit=success" + ST +
    "\x1b]3008;start=9f1c2d3e-7a4b-4c5d-8e6f-0a1b2c3d4e5f;type=shell" + ST;

  async function screen(chunks: string[]): Promise<string> {
    const term = new Terminal({ cols: 80, rows: 5, allowProposedApi: true });
    const hl = createHighlighter(compileRules(defaultHighlightRules()));
    for (const chunk of chunks) {
      await new Promise<void>((r) => term.write(hl.feed(chunk), () => r()));
    }
    await new Promise<void>((r) => term.write(hl.flush(), () => r()));
    return (term.buffer.active.getLine(0)?.translateToString() ?? "").trimEnd();
  }

  it("whole: the prompt line has no stray `success`", async () => {
    expect(await screen([`${OSC3008}boris@openhands:~$ `])).toBe("boris@openhands:~$");
  });

  it("cut inside the first OSC: still no stray `success`", async () => {
    const at = OSC3008.indexOf("exit=") + 3;
    expect(await screen([OSC3008.slice(0, at), `${OSC3008.slice(at)}boris@openhands:~$ `])).toBe(
      "boris@openhands:~$",
    );
  });

  it("real text is still highlighted: `ok` gets the OK rule's green", async () => {
    const term = new Terminal({ cols: 80, rows: 5, allowProposedApi: true });
    const hl = createHighlighter(compileRules(defaultHighlightRules()));
    await new Promise<void>((r) => term.write(hl.feed("all ok\n"), () => r()));
    await new Promise<void>((r) => term.write(hl.flush(), () => r()));
    expect((term.buffer.active.getLine(0)?.translateToString() ?? "").trimEnd()).toBe("all ok");
    expect(term.buffer.active.getLine(0)?.getCell(4)?.getFgColor()).toBe(2); // green from the OK rule
  });
});
