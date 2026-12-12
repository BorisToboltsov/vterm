import { describe, expect, it } from "vitest";
import {
  asksSecret,
  needsShellSetup,
  OSC7_SETUP,
  osc7SetupDisplay,
  SETUP_PAUSES_MS,
  SETUP_WAIT_MS,
  setupHeld,
} from "./shellintegration";

describe("OSC7_SETUP", () => {
  it("emits an OSC 7 sequence via printf", () => {
    // ESC ] 7 ; file://…  — the cwd-reporting escape the panels listen for.
    expect(OSC7_SETUP).toContain("printf '\\033]7;file://%s%s\\a'");
    expect(OSC7_SETUP).toContain('"$PWD"');
  });

  it("is history-guarded (leading space) and idempotent", () => {
    expect(OSC7_SETUP.startsWith(" ")).toBe(true); // ignored by HISTCONTROL=ignorespace
    expect(OSC7_SETUP).toContain('*";__vtcwd;"*'); // bash: skip if already installed
    expect(OSC7_SETUP).toContain("add-zsh-hook precmd __vtcwd"); // zsh: idempotent hook
  });

  it("runs the emitter once immediately to sync the current dir", () => {
    expect(OSC7_SETUP.trimEnd().endsWith("__vtcwd")).toBe(true);
  });

  it("display form drops the leading history-guard space", () => {
    expect(osc7SetupDisplay()).toBe(OSC7_SETUP.trim());
    expect(osc7SetupDisplay().startsWith(" ")).toBe(false);
  });
});

describe("needsShellSetup", () => {
  // Phase 39.3: a local tab's cwd comes from the OS, so the user must never be
  // asked to run a snippet for it — that dialog was the friction that made the
  // feature look broken on a stock macOS zsh.
  it("never asks for a local tab, whatever the shell does", () => {
    expect(needsShellSetup("local", false, false)).toBe(false);
    expect(needsShellSetup("local", true, false)).toBe(false);
    expect(needsShellSetup("local", false, true)).toBe(false);
  });

  it("asks for an SSH tab whose shell has said nothing yet", () => {
    expect(needsShellSetup("ssh", false, false)).toBe(true);
  });

  it("does not ask when the remote shell already reports a cwd", () => {
    // Many Linux hosts ship /etc/profile.d/vte.sh and emit OSC 7 unprompted.
    expect(needsShellSetup("ssh", true, false)).toBe(false);
  });

  it("does not ask twice in one session", () => {
    expect(needsShellSetup("ssh", false, true)).toBe(false);
  });

  it("treats an unknown tab kind like SSH (ask rather than silently do nothing)", () => {
    expect(needsShellSetup(undefined, false, false)).toBe(true);
  });
});

describe("the line is typed into a terminal at its own prompt, and into nothing else", () => {
  it("a held terminal is asked again for as long as the pauses add up to", () => {
    expect(SETUP_PAUSES_MS.reduce((sum, pause) => sum + pause, 0)).toBe(SETUP_WAIT_MS);
    expect(SETUP_PAUSES_MS.every((pause) => pause > 0)).toBe(true);
  });

  it("a question for a secret, by the words the recording masks by", () => {
    for (const asked of ["New password: ", "(current) UNIX password:", "[sudo] password for bob: ", "root@host's password:", "Enter PASSPHRASE:"]) {
      expect(asksSecret(asked), asked).toBe(true);
    }
    for (const notAsked of ["user@host:~$ ", "", "passwords.txt ", "$ passwd", "Enter passphrase length:", "the password is hunter2"]) {
      expect(asksSecret(notAsked), notAsked).toBe(false);
    }
  });

  it("held by the tree, by the screen, or by both — free only when neither says so", () => {
    expect(setupHeld("prompt", "normal", "user@host:~$ ")).toBe(false);
    expect(setupHeld("held", "normal", "user@host:~$ ")).toBe(true);
    // A shell's own `read -s` is no process for the tree to see: the screen says it.
    expect(setupHeld("prompt", "normal", "New password: ")).toBe(true);
    expect(setupHeld("prompt", "alternate", "")).toBe(true);
    // A tree that could not be read is no verdict: the screen decides, and an
    // ordinary prompt takes the line as before.
    expect(setupHeld("unknown", null, "")).toBe(false);
    expect(setupHeld("unknown", "alternate", "")).toBe(true);
    expect(setupHeld("unknown", null, "Password: ")).toBe(true);
  });
});
