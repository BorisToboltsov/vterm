<script lang="ts">
  // Side-by-side diff inside a Modal, used both before saving (server version ⇄
  // what we'll write) and to resolve a conflict (server-now ⇄ mine). The diff
  // itself is `DiffPanes` (v1.36): PyCharm's two panes with a ribbon between
  // them. The dialog takes most of the window — two columns of a config file
  // need the width. Action buttons come from the parent via `children`.
  //
  // The right pane takes typing (ADR 0089): what is typed there is told to the
  // parent (`onchange`), which decides what it becomes. ⌘/Ctrl+S inside the
  // dialog is its confirming button (`onconfirm`), as it is in the editor body.
  import type { Snippet } from "svelte";
  import Modal from "../ui/Modal.svelte";
  import { handleEditorSaveShortcut } from "./editorsave";
  import type { EditorLang } from "./editorlang";
  import type { IconName } from "../ui/icons";
  import DiffPanes from "./DiffPanes.svelte";

  let {
    open = false,
    title,
    original,
    modified,
    originalLabel,
    modifiedLabel,
    lang = null,
    path = "",
    editable = false,
    chunk = null,
    onclose,
    onchange,
    onconfirm,
    children,
  }: {
    open?: boolean;
    title: string;
    /** Left side — what is currently on the server. */
    original: string;
    /** Right side — what we'll write. */
    modified: string;
    originalLabel: string;
    modifiedLabel: string;
    /** The file's language: both panes are highlighted as the editor is. */
    lang?: EditorLang | null;
    /** The file's path — its name says how the right pane indents. */
    path?: string;
    /** The right side takes typing, and starts with the caret at the first difference. */
    editable?: boolean;
    /** The button on each ribbon — its label and icon; it takes the left side's text for that difference. */
    chunk?: { label: string; icon: IconName } | null;
    onclose?: () => void;
    /** The right side's text, each time it changed there. */
    onchange?: (text: string) => void;
    /** ⌘/Ctrl+S in the dialog — the same as its confirming button. */
    onconfirm?: () => void;
    children?: Snippet;
  } = $props();
</script>

<Modal {open} {title} width="w-[95vw]" {onclose}>
  <div data-testid="diff-dialog" role="presentation" onkeydown={(e) => handleEditorSaveShortcut(e, () => onconfirm?.())}>
    <div class="h-[72vh] min-h-64">
      <DiffPanes
        {original}
        {modified}
        {originalLabel}
        {modifiedLabel}
        {lang}
        {path}
        {editable}
        {chunk}
        {onchange}
      />
    </div>
    <div class="mt-4 flex justify-end gap-2">
      {@render children?.()}
    </div>
  </div>
</Modal>
