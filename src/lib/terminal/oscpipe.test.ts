import { describe, expect, it } from "vitest";
import { Terminal } from "@xterm/xterm";
import { parseOsc7 } from "./osc";
import { compileRules, createHighlighter, HOLD_CHUNK_MIN } from "./highlight";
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
    // Nothing is held (the sequence ends whole, then flush), so no release path.
    const hl = createHighlighter(compileRules(defaultHighlightRules()), () => {});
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
    const hl = createHighlighter(compileRules(defaultHighlightRules()), (text) => term.write(text));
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
    const hl = createHighlighter(compileRules(defaultHighlightRules()), (text) => term.write(text));
    await new Promise<void>((r) => term.write(hl.feed("all ok\n"), () => r()));
    await new Promise<void>((r) => term.write(hl.flush(), () => r()));
    expect((term.buffer.active.getLine(0)?.translateToString() ?? "").trimEnd()).toBe("all ok");
    expect(term.buffer.active.getLine(0)?.getCell(4)?.getFgColor()).toBe(2); // green from the OK rule
  });
});

// The regression of ADR 0102, against a real xterm: bash/readline echoes a
// pressed key as bare bytes — no escape sequence — so the echo is a short chunk
// ending in a word byte. The highlighter held such tails until the next byte,
// and the next byte was the next keypress: what was typed did not show. After
// the systemd OSC 3008 and the prompt, every keystroke must land on the screen
// in the same `feed()` call — no `flush()` below.
describe("The typed line is on screen as it is typed (ADR 0102)", () => {
  const ST = "\x1b\\";
  const OSC3008 =
    "\x1b]3008;end=5abf8a5e-40e1-4f3d-9a2c-8f0b7d3e1c22;exit=success" + ST +
    "\x1b]3008;start=9f1c2d3e-7a4b-4c5d-8e6f-0a1b2c3d4e5f;type=shell" + ST;

  it("each keystroke echo shows without waiting for the next byte", async () => {
    const term = new Terminal({ cols: 80, rows: 5, allowProposedApi: true });
    const hl = createHighlighter(compileRules(defaultHighlightRules()), (text) => term.write(text));
    const line = () => (term.buffer.active.getLine(0)?.translateToString() ?? "").trimEnd();
    await new Promise<void>((r) => term.write(hl.feed(`${OSC3008}boris@openhands:~$ `), () => r()));
    const typed = ["l", "s", " "];
    let acc = "";
    for (const key of typed) {
      acc += key;
      await new Promise<void>((r) => term.write(hl.feed(key), () => r()));
      // The cursor column proves the trailing space of `ls ` is on screen too.
      expect(term.buffer.active.cursorX).toBe(`boris@openhands:~$ ${acc}`.length);
      expect(line()).toBe(`boris@openhands:~$ ${acc}`.trimEnd());
    }
  });

  // ADR 0102 keeps what ADR 0101 promised: a word cut by the transport still
  // colours as one — only the hold now needs a chunk big enough to be a
  // transport cut (≥ HOLD_CHUNK_MIN), which the filler lines pad it to. The
  // continuation lands within the hold time, so `O|K` is one green `OK`.
  it("a word cut by a threshold-size chunk colours as one, green", async () => {
    const term = new Terminal({ cols: 80, rows: 20, allowProposedApi: true });
    const hl = createHighlighter(compileRules(defaultHighlightRules()), (text) => term.write(text));
    const row = "x".repeat(75) + "\r\n"; // 77 bytes — one full 80-col line
    const rows = Math.ceil(HOLD_CHUNK_MIN / row.length);
    await new Promise<void>((r) => term.write(hl.feed(`${row.repeat(rows)} O`), () => r()));
    await new Promise<void>((r) => term.write(hl.feed("K\n"), () => r()));
    const line = term.buffer.active.getLine(rows);
    expect(line?.translateToString().trimEnd()).toBe(" OK");
    expect(line?.getCell(1)?.getFgColor()).toBe(2); // green from the OK rule
  });
});
