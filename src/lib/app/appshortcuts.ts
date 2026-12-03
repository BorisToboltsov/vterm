// Pure predicates for the app's window-level keyboard shortcuts that must work
// while the xterm terminal has focus. Single source of truth shared by the window
// handler (+page.svelte `onGlobalKey`) and the terminal's custom key handler
// (Terminal.svelte) — the two MUST agree, or a chord the window expects gets eaten
// by xterm as a control code (it sends the byte to the PTY and stopPropagation, so
// the window listener never fires).
//
// Platform split mirrors the existing search/copy/paste shortcuts (Cmd+F /
// Ctrl+Shift+F …): on macOS the chord uses ⌘ (metaKey), which xterm ignores, so it
// bubbles to the window on its own; on Windows/Linux the plain Ctrl+<key> form
// belongs to the shell (Ctrl+T = readline transpose-chars / fzf; Ctrl+K =
// kill-line), so the app uses Ctrl+Shift+<key> instead. `isAppShortcut` is what the
// terminal checks to RELEASE these chords (return false → let them bubble) without
// sending them to the shell — plain Ctrl+T / Ctrl+K stay with the shell.
//
// Layout independence: letters are compared through `chordLetter`, never through
// a raw `e.key === "t"`. On a non-Latin layout (Russian, Greek, Hebrew…) the same
// physical key reports `"е"` instead of `"t"`, and every chord silently stopped
// working the moment the user switched language (Ctrl+R fell through to the shell's
// reverse-search). `chordLetter` keeps `e.key` when it is a Latin letter — so
// Dvorak/AZERTY users still get the letter printed on the key — and only falls
// back to the physical `e.code` (`"KeyT"`) when the layout produced something else.
// The Shift state is read from `shiftKey`, not from the letter's case: with a
// non-Latin layout the case is carried by the Cyrillic letter, not the code.

/** The minimal shape read from a keydown event (DOM KeyboardEvent satisfies it). */
export interface KeyChord {
  key: string;
  /** Physical key (`"KeyR"`); optional so hand-built chords in tests stay terse. */
  code?: string;
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey?: boolean;
}

/**
 * The Latin letter a chord was pressed on, lowercased, or `null` for non-letter
 * keys. Prefers the layout's own Latin letter (`e.key`), falls back to the
 * physical key (`e.code`) when the layout isn't Latin — so Ctrl+R works the same
 * with the Russian layout active.
 */
export function chordLetter(e: Pick<KeyChord, "key" | "code">): string | null {
  if (/^[a-z]$/i.test(e.key)) return e.key.toLowerCase();
  const m = /^Key([A-Z])$/.exec(e.code ?? "");
  return m ? m[1].toLowerCase() : null;
}

/** ⌘<letter> without Shift (macOS form). */
function metaChord(e: KeyChord, letter: string): boolean {
  return e.metaKey && !e.shiftKey && chordLetter(e) === letter;
}

/** Ctrl+Shift+<letter> (Windows/Linux form). */
function ctrlShiftChord(e: KeyChord, letter: string): boolean {
  return e.ctrlKey && e.shiftKey && chordLetter(e) === letter;
}

/** ⌘K (macOS) or Ctrl+Shift+K (Windows/Linux) — toggle the command palette. */
export function isPaletteChord(e: KeyChord): boolean {
  return metaChord(e, "k") || ctrlShiftChord(e, "k");
}

/** ⌘T (macOS) or Ctrl+Shift+T (Windows/Linux) — open a new tab. */
export function isNewTabChord(e: KeyChord): boolean {
  return metaChord(e, "t") || ctrlShiftChord(e, "t");
}

/** ⌘⇧A (macOS) or Ctrl+Shift+A (Windows/Linux) — ask the assistant in a quick
 *  overlay over the current terminal. Plain Ctrl+A belongs to the shell
 *  (readline beginning-of-line), so only the Shift form is the app's. */
export function isAskChord(e: KeyChord): boolean {
  return metaShiftChord(e, "a") || ctrlShiftChord(e, "a");
}

/** ⌘⇧<letter> (macOS form with Shift). */
function metaShiftChord(e: KeyChord, letter: string): boolean {
  return e.metaKey && e.shiftKey && chordLetter(e) === letter;
}

/** ⌘D (macOS) or Ctrl+Shift+D (Windows/Linux) — a new terminal in a pane to the right. */
export function isSplitRightChord(e: KeyChord): boolean {
  return metaChord(e, "d") || ctrlShiftChord(e, "d");
}

/**
 * ⌘⇧D (macOS) or Ctrl+Shift+E (Windows/Linux) — a new terminal in a pane below.
 * The Windows/Linux form needs its own letter: Ctrl+Shift+D is already "to the
 * right" there, and plain Ctrl+D / Ctrl+E belong to the shell (EOF, end of line).
 */
export function isSplitDownChord(e: KeyChord): boolean {
  return metaShiftChord(e, "d") || (!e.metaKey && ctrlShiftChord(e, "e"));
}

/**
 * Which bracket key a chord was pressed on: `1` for `]`, `-1` for `[`, else 0.
 * By the physical key first — with Shift held the layout reports `{`/`}`, and a
 * non-Latin layout reports a letter (`х`/`ъ` in Russian).
 */
function bracket(e: Pick<KeyChord, "key" | "code">): 1 | -1 | 0 {
  if (e.code === "BracketRight") return 1;
  if (e.code === "BracketLeft") return -1;
  if (e.code) return 0;
  if (e.key === "]" || e.key === "}") return 1;
  if (e.key === "[" || e.key === "{") return -1;
  return 0;
}

/**
 * ⌘] / ⌘[ (macOS) or Ctrl+Shift+] / Ctrl+Shift+[ (Windows/Linux) — focus the
 * next (`1`) or previous (`-1`) pane; null for any other chord.
 */
export function paneStepChord(e: KeyChord): 1 | -1 | null {
  const mac = e.metaKey && !e.shiftKey && !e.ctrlKey;
  const other = e.ctrlKey && e.shiftKey && !e.metaKey;
  if (!mac && !other) return null;
  return bracket(e) || null;
}

/**
 * ⌘+ / ⌘− / ⌘0 (macOS) or Ctrl+Shift+= / − / 0 (Windows/Linux) — the interface
 * scale one stop up (`1`), down (`-1`), or back to 100 % (`0`); null for any other
 * chord. Shift is free on macOS: `+` is Shift+= on most layouts. By the physical key
 * first, like `bracket`: with Shift held the layout reports `_` and `)`.
 */
export function uiScaleChord(e: KeyChord): 1 | -1 | 0 | null {
  const mac = e.metaKey && !e.ctrlKey && !e.altKey;
  const other = e.ctrlKey && e.shiftKey && !e.metaKey && !e.altKey;
  if (!mac && !other) return null;
  if (e.code === "Equal" || e.code === "NumpadAdd") return 1;
  if (e.code === "Minus" || e.code === "NumpadSubtract") return -1;
  if (e.code === "Digit0" || e.code === "Numpad0") return 0;
  if (e.code) return null;
  if (e.key === "=" || e.key === "+") return 1;
  if (e.key === "-" || e.key === "_") return -1;
  if (e.key === "0" || e.key === ")") return 0;
  return null;
}

/** Any of the pane chords: split right, split down, focus the next/previous pane. */
export function isPaneChord(e: KeyChord): boolean {
  return isSplitRightChord(e) || isSplitDownChord(e) || paneStepChord(e) !== null;
}

/**
 * Any window-level app chord the terminal must release so it reaches the window
 * handler instead of going to the PTY. Deliberately excludes plain Ctrl+T /
 * Ctrl+K — those belong to the shell.
 */
export function isAppShortcut(e: KeyChord): boolean {
  return (
    isPaletteChord(e) ||
    isNewTabChord(e) ||
    isAskChord(e) ||
    isPaneChord(e) ||
    uiScaleChord(e) !== null
  );
}

/** ⌘F (macOS) or Ctrl+Shift+F (Windows/Linux) — full-buffer terminal search.
 *  Plain Ctrl+F stays with the shell (readline forward-char). */
export function isFindChord(e: KeyChord): boolean {
  return metaChord(e, "f") || ctrlShiftChord(e, "f");
}

/** ⌘C (macOS) or Ctrl+Shift+C (Windows/Linux) — terminal copy. Plain Ctrl+C is SIGINT. */
export function isTermCopyChord(e: KeyChord): boolean {
  return metaChord(e, "c") || ctrlShiftChord(e, "c");
}

/** ⌘V (macOS) or Ctrl+Shift+V (Windows/Linux) — terminal paste. */
export function isTermPasteChord(e: KeyChord): boolean {
  return metaChord(e, "v") || ctrlShiftChord(e, "v");
}

/** Plain Ctrl+V (no other modifier) — optional paste on Windows/Linux (`ctrlVPastes`). */
export function isPlainCtrlVChord(e: KeyChord): boolean {
  return e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey && chordLetter(e) === "v";
}

/** Plain Ctrl+R (no other modifier) — the command-history overlay. */
export function isHistoryChord(e: KeyChord): boolean {
  return e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey && chordLetter(e) === "r";
}

/**
 * ⌘R on macOS — the history too (ADR 0064): there ⌘ is the app's and Ctrl the
 * shell's, so ⌘R opens the history without taking Ctrl+R from anybody. In
 * synchronous input it is the group's history wherever the keys are.
 */
export function isMacHistoryChord(e: KeyChord, os: string): boolean {
  return os === "macos" && !e.ctrlKey && !e.altKey && metaChord(e, "r");
}
