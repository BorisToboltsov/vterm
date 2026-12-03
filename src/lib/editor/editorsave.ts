import { chordLetter } from "../app/appshortcuts";

/** Save the file whose editor contains the focused control, including its toolbar and preview. */
export function handleEditorSaveShortcut(
  e: Pick<KeyboardEvent, "key" | "code" | "metaKey" | "ctrlKey" | "shiftKey" | "altKey" | "defaultPrevented" | "preventDefault">,
  save: () => void,
): boolean {
  if (e.defaultPrevented || e.altKey || e.shiftKey || e.metaKey === e.ctrlKey || chordLetter(e) !== "s") return false;
  e.preventDefault();
  save();
  return true;
}
