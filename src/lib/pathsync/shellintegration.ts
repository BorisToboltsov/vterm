// Shell-integration bootstrap for the "follow terminal" feature. Most shells don't
// emit OSC 7 — the escape that reports the working directory — by default, so the
// panels can't follow `cd`. With the user's explicit consent (a confirm dialog) we
// type this one-liner into the *current* shell session so each new prompt reports
// the cwd. Session-only: nothing is written to the server. Kept as a plain constant
// so the dialog can show exactly what runs.
//
// Phase 39.3 narrowed this to **SSH tabs only**. A local tab needs no shell
// cooperation at all any more: we own the pty, so the cwd is read straight from the
// OS (`local_cwd` → proccwd.rs). That matters because the default shells people
// actually use are silent — measured on a stock Mac, zsh emits OSC 7 zero times,
// because the emitter lives in /etc/zshrc_Apple_Terminal and only loads when
// $TERM_PROGRAM says Apple_Terminal; PowerShell and cmd.exe emit nothing ever.
//
// When the line may be typed is decided before it is: only into a terminal at its
// own prompt (`setupHeld`, ADR 0096).

import type { ShellFront } from "../files/fileuser";

/**
 * bash/zsh snippet that makes the shell emit OSC 7 (cwd) on every prompt.
 * - Leading space keeps it out of history (Ubuntu's default `HISTCONTROL=ignoreboth`).
 * - Idempotent: re-running is a no-op (bash guard / `add-zsh-hook`).
 * - Calls the emitter once at the end to sync the current directory immediately.
 * `fish` already emits OSC 7 natively, so it never needs this.
 */
export const OSC7_SETUP =
  " __vtcwd(){ printf '\\033]7;file://%s%s\\a' \"${HOSTNAME:-}\" \"$PWD\"; }; " +
  "if [ -n \"$ZSH_VERSION\" ]; then autoload -Uz add-zsh-hook && add-zsh-hook precmd __vtcwd; " +
  "else case \";$PROMPT_COMMAND;\" in *\";__vtcwd;\"*) ;; " +
  "*) PROMPT_COMMAND=\"__vtcwd${PROMPT_COMMAND:+;$PROMPT_COMMAND}\";; esac; fi; __vtcwd";

/** The command as shown in the confirm dialog (leading history-guard space trimmed). */
export function osc7SetupDisplay(): string {
  return OSC7_SETUP.trim();
}

/**
 * How long the shell has to answer {@link OSC7_SETUP} with its folder. The command
 * ends by reporting it, so a shell that took it answers at once; one that did not
 * — not bash/zsh (csh, PowerShell on a Windows server), or a program holding the
 * terminal (vim, a REPL, a password prompt) — never does, and the setup counts as
 * not typed: path sync goes off with a word why, and turning it on types it again.
 */
export const SETUP_ANSWER_MS = 6000;

/**
 * How long a terminal may stay held before the setup is given up on: asked again
 * after each of {@link SETUP_PAUSES_MS} — their sum — and then following goes off
 * with a word why. A password change a login forces, a `tmux` attached at login,
 * a `vim` someone opened while the link came up: each has the terminal, and the
 * line would be read as its input (ADR 0096).
 */
export const SETUP_WAIT_MS = 15_000;
/** The pauses between one ask and the next; the last one repeats. */
export const SETUP_PAUSES_MS: readonly number[] = [1_000, 2_000, 3_000, 4_000, 5_000];

/** The buffer a terminal shows: `alternate` is a program's own (vim, less, tmux). */
export type Screen = "normal" | "alternate";

/**
 * Whether the line under the terminal's cursor reads as a question for a secret.
 * The words are `recording::is_password_prompt`'s in the backend — one list in
 * two places (gate `pathsync.guard`).
 */
export function asksSecret(line: string): boolean {
  const t = line.trimEnd().toLowerCase();
  return t.endsWith("password:") || t.endsWith("passphrase:") || t.includes("[sudo] password") || t.includes("password for ");
}

/**
 * Whether the setup line must not be typed into the terminal now. The server's
 * tree decides when it says (`front`); the screen is read besides it, because a
 * shell's own `read -s "Password: "` is no process for the tree to see — and it
 * stands in where the tree cannot be read.
 */
export function setupHeld(front: ShellFront, screen: Screen | null, line: string): boolean {
  return front === "held" || screen === "alternate" || asksSecret(line);
}

/**
 * Whether enabling "follow terminal" still has to ask the user to run
 * {@link OSC7_SETUP} in their shell (Phase 39.3).
 *
 * False for a **local** tab whatever the shell does: its cwd is polled from the OS,
 * so there is nothing to set up and no dialog to show. False for an SSH tab that
 * already announced a cwd (the shell emits OSC 7 by itself — many Linux hosts ship
 * `/etc/profile.d/vte.sh`) or where we typed the snippet this session and the shell
 * has not yet had {@link SETUP_ANSWER_MS} to answer it. Only the remaining case —
 * an SSH tab whose shell has said nothing — needs asking.
 */
export function needsShellSetup(
  kind: "ssh" | "local" | undefined,
  hasReportedCwd: boolean,
  alreadyIntegrated: boolean,
): boolean {
  if (kind === "local") return false;
  return !hasReportedCwd && !alreadyIntegrated;
}
