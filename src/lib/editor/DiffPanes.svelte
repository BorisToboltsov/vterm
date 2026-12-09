<script lang="ts">
  // Two texts side by side, PyCharm's way (v1.36, `sidediff.ts`): each pane a
  // CodeMirror that scrolls on its own, the other following so their middles
  // correspond; no blank padding on the side without lines — a thin line marks
  // where the text goes — and a ribbon in the strip between the panes ties each
  // chunk's two sides together. ↑/↓ (F7/⇧F7) step through the chunks; the strip
  // on the right marks where they are, a click on a mark goes there.
  //
  // Used by `DiffModal` before a save and on a conflict. Long lines wrap: the
  // ribbons and the sync go by each line's own height, not by line numbers.
  //
  // The right side takes typing (ADR 0089): it is the file's text, the one to be
  // written. What is typed there is reported (`onchange`), the differences are
  // found again as the text changes — kept as decorations in the editors' state,
  // so the caret and the undo history survive — and a button on each ribbon takes
  // the left side's text for that difference. The left side is the reference and
  // stays read-only.
  import { Compartment, EditorSelection, EditorState, StateEffect, StateField, Text, type Range } from "@codemirror/state";
  import { bracketMatching, indentOnInput } from "@codemirror/language";
  import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
  import {
    Decoration,
    EditorView,
    drawSelection,
    highlightActiveLine,
    keymap,
    lineNumbers,
    type DecorationSet,
  } from "@codemirror/view";
  import { onDestroy, untrack } from "svelte";
  import { editorTheme } from "./cmtheme";
  import { cspNonceExtension } from "./cspnonce";
  import { indentation } from "./editorbase";
  import { clipboardKeymap } from "./editorclip";
  import type { EditorLang } from "./editorlang";
  import { loadLanguage } from "./editorlangs";
  import { resolveIndent } from "./indent";
  import { hasTemplates, jinjaLayer } from "./jinja";
  import {
    chunkAtLine,
    chunkMiddle,
    followScroll,
    glideStep,
    lineChunks,
    ribbonEdges,
    ribbonPath,
    scrollToMiddle,
    stepChunk,
    stripMarks,
    takeLeft,
    type ChunkBox,
    type ChunkKind,
    type LineChunk,
    type PaneScroll,
    type Side,
    type StripMark,
  } from "./sidediff";
  import { activeTerminalTheme } from "../settings/settings.svelte";
  import { reducedMotion } from "../ui/motion";
  import { tooltip } from "../actions/tooltip";
  import { swallow } from "../api/diag";
  import { baseName } from "../files/fspath";
  import Icon from "../ui/Icon.svelte";
  import type { IconName } from "../ui/icons";
  import { t } from "../i18n";

  let {
    original,
    modified,
    originalLabel,
    modifiedLabel,
    lang = null,
    path = "",
    editable = false,
    chunk = null,
    onchange,
  }: {
    /** Left side — what is on the server. */
    original: string;
    /** Right side — what will be written. */
    modified: string;
    originalLabel: string;
    modifiedLabel: string;
    /** The file's language: both panes are highlighted as the editor is; null — plain text. */
    lang?: EditorLang | null;
    /** The file's path: its name and folder say how it indents and whether it holds templates. */
    path?: string;
    /** The right side takes typing, and starts with the caret at the first difference. */
    editable?: boolean;
    /** The button on each ribbon — its label and icon; it takes the left side's text for that difference. */
    chunk?: { label: string; icon: IconName } | null;
    /** The right side's text, each time it changed there. */
    onchange?: (text: string) => void;
  } = $props();

  /** Width of the strip between the panes, where the ribbons run. */
  const GAP = 44;
  /** How long after the last keystroke the differences are found again. */
  const REDIFF_MS = 120;

  let hostA: HTMLDivElement | undefined = $state();
  let hostB: HTMLDivElement | undefined = $state();
  let gapEl: SVGSVGElement | undefined = $state();
  let stripH = $state(0);
  let gapH = $state(0);
  let viewA: EditorView | undefined;
  let viewB: EditorView | undefined;

  let chunks = $state.raw<LineChunk[]>([]);
  let boxes = $state.raw<ChunkBox[]>([]);
  let ribbons = $state.raw<{ fill: string; edge: string; kind: ChunkKind; index: number; y: number }[]>([]);
  let marks = $state.raw<StripMark[]>([]);
  let current = $state(-1);

  /** A scroll this component made, per pane: its event is not the user's. */
  const ours: Record<Side, number> = { a: NaN, b: NaN };
  let glide = 0;
  let frame = 0;
  let opening = 0;
  let diffTimer: ReturnType<typeof setTimeout> | undefined;

  /** The grammar of the file, for each pane: it arrives after the panes. */
  const langA = new Compartment();
  const langB = new Compartment();

  const view = (side: Side) => (side === "a" ? viewA : viewB);
  const otherSide = (side: Side): Side => (side === "a" ? "b" : "a");

  /**
   * One pane's differences: set when they are found, they travel with the text
   * until they are found again — a pane that takes typing must not be rebuilt
   * to be re-marked, that would drop the caret and the undo history.
   */
  function diffDecorations() {
    const set = StateEffect.define<DecorationSet>();
    return {
      set,
      field: StateField.define<DecorationSet>({
        create: () => Decoration.none,
        update(deco, tr) {
          let next = deco.map(tr.changes);
          for (const e of tr.effects) if (e.is(set)) next = e.value;
          return next;
        },
        provide: (f) => EditorView.decorations.from(f),
      }),
    };
  }
  const diffA = diffDecorations();
  const diffB = diffDecorations();

  /** Changed lines, changed characters and the line where the other side's text goes. */
  function decorations(doc: Text, side: Side, changed: readonly LineChunk[]): DecorationSet {
    const ranges: Range<Decoration>[] = [];
    const lineClass = (i: number, cls: string) => ranges.push(Decoration.line({ class: cls }).range(doc.line(i + 1).from));
    for (const c of changed) {
      const from = side === "a" ? c.fromA : c.fromB;
      const to = side === "a" ? c.toA : c.toB;
      if (from === to) {
        // No lines on this side: a line where they would stand.
        if (from < doc.lines) lineClass(from, `cm-sd-gap cm-sd-gap-above cm-sd-${c.kind}`);
        else lineClass(doc.lines - 1, `cm-sd-gap cm-sd-gap-below cm-sd-${c.kind}`);
        continue;
      }
      for (let i = from; i < to; i++) lineClass(i, `cm-sd-line cm-sd-${c.kind}`);
      for (const [f, e] of side === "a" ? c.words.a : c.words.b) {
        ranges.push(Decoration.mark({ class: "cm-sd-word" }).range(f, e));
      }
    }
    return Decoration.set(ranges, true);
  }

  /** Tints from the theme's own status colours, so every theme reads them. */
  const diffTheme = EditorView.theme({
    "&": { height: "100%" },
    ".cm-scroller": { overflow: "auto", scrollbarWidth: "thin" },
    ".cm-sd-line.cm-sd-add": { backgroundColor: "color-mix(in srgb, var(--color-ok) 14%, transparent)" },
    ".cm-sd-line.cm-sd-del": { backgroundColor: "color-mix(in srgb, var(--color-bad) 14%, transparent)" },
    ".cm-sd-line.cm-sd-mod": { backgroundColor: "color-mix(in srgb, var(--color-accent) 14%, transparent)" },
    ".cm-sd-word": { backgroundColor: "color-mix(in srgb, var(--color-accent) 34%, transparent)", borderRadius: "2px" },
    ".cm-sd-gap-above.cm-sd-add": { boxShadow: "inset 0 1.5px 0 var(--color-ok)" },
    ".cm-sd-gap-above.cm-sd-del": { boxShadow: "inset 0 1.5px 0 var(--color-bad)" },
    ".cm-sd-gap-below.cm-sd-add": { boxShadow: "inset 0 -1.5px 0 var(--color-ok)" },
    ".cm-sd-gap-below.cm-sd-del": { boxShadow: "inset 0 -1.5px 0 var(--color-bad)" },
  });

  /** The left side's text of chunk `i` in place of the right side's. */
  function takeChunk(i: number) {
    const a = viewA;
    const b = viewB;
    const c = chunks[i];
    if (!a || !b || !c) return;
    b.dispatch({ changes: takeLeft(a.state.doc, c), scrollIntoView: true });
    rediff();
  }

  /** The differences again, for the right side's text as it is now. */
  function rediff() {
    clearTimeout(diffTimer);
    const a = viewA;
    const b = viewB;
    if (!a || !b) return;
    const changed = lineChunks(a.state.doc, b.state.doc);
    chunks = changed;
    // The counter follows the caret: the difference it is in, or the last one before it.
    current = chunkAtLine(changed, b.state.doc.lineAt(b.state.selection.main.head).number - 1);
    a.dispatch({ effects: diffA.set.of(decorations(a.state.doc, "a", changed)) });
    b.dispatch({ effects: diffB.set.of(decorations(b.state.doc, "b", changed)) });
    onchange?.(b.state.doc.toString());
    schedule();
  }

  function edited() {
    clearTimeout(diffTimer);
    diffTimer = setTimeout(rediff, REDIFF_MS);
  }

  function editor(doc: Text, side: Side, changed: readonly LineChunk[], parent: HTMLElement): EditorView {
    const live = editable && side === "b";
    return new EditorView({
      parent,
      state: EditorState.create({
        doc,
        extensions: [
          // Let CodeMirror's runtime style element pass the packaged-build CSP (cspnonce.ts).
          cspNonceExtension(),
          lineNumbers(),
          EditorView.editable.of(live),
          EditorState.readOnly.of(!live),
          EditorView.lineWrapping,
          editorTheme(activeTerminalTheme()),
          diffTheme,
          (side === "a" ? langA : langB).of(lang && hasTemplates(lang, path) ? jinjaLayer() : []),
          (side === "a" ? diffA : diffB).field.init(() => decorations(doc, side, changed)),
          // What the editor has for typing (ADR 0076), short of what a review does not need: completion, folding, lint.
          ...(live
            ? [
                history(),
                drawSelection(),
                highlightActiveLine(),
                bracketMatching(),
                indentOnInput(),
                indentation(resolveIndent(modified, lang?.kind ?? "plain", baseName(path), {}).info),
                clipboardKeymap(() => false),
                keymap.of([...defaultKeymap, ...historyKeymap, indentWithTab]),
              ]
            : []),
          EditorView.updateListener.of((u) => {
            if (u.geometryChanged || u.heightChanged || u.viewportChanged) schedule();
            if (u.docChanged && live) edited();
          }),
        ],
      }),
    });
  }

  /** The grammar, for the panes built by `build` — unless they are gone by the time it arrives. */
  function highlight(a: EditorView, b: EditorView) {
    const kind = lang?.kind;
    if (!kind) return;
    const templates = lang && hasTemplates(lang, path) ? jinjaLayer() : [];
    void loadLanguage(kind)
      .then((ext) => {
        if (viewA !== a || viewB !== b) return;
        a.dispatch({ effects: langA.reconfigure([templates, ext]) });
        b.dispatch({ effects: langB.reconfigure([templates, ext]) });
      })
      .catch(swallow("editor", "the language's grammar did not load: the comparison is shown as plain text"));
  }

  /** A chunk's span on one side, in document pixels. */
  function span(v: EditorView, from: number, to: number): [number, number] {
    const doc = v.state.doc;
    if (from === to) {
      const y = from < doc.lines ? v.lineBlockAt(doc.line(from + 1).from).top : v.lineBlockAt(doc.length).bottom;
      return [y, y];
    }
    return [v.lineBlockAt(doc.line(from + 1).from).top, v.lineBlockAt(doc.line(to).from).bottom];
  }

  const textHeight = (v: EditorView) => v.lineBlockAt(v.state.doc.length).bottom;

  function pane(v: EditorView): PaneScroll {
    const s = v.scrollDOM;
    return {
      top: s.scrollTop,
      view: s.clientHeight,
      offset: v.documentTop - s.getBoundingClientRect().top + s.scrollTop,
      max: s.scrollHeight - s.clientHeight,
    };
  }

  /** Measure the chunks again and redraw: heights settle as lines come into view. */
  function measure() {
    if (!viewA || !viewB) return;
    const a = viewA;
    const b = viewB;
    boxes = chunks.map((c) => {
      const [a0, a1] = span(a, c.fromA, c.toA);
      const [b0, b1] = span(b, c.fromB, c.toB);
      return { a0, a1, b0, b1 };
    });
    marks = stripMarks(
      boxes,
      chunks.map((c) => c.kind),
      textHeight(b),
      stripH,
    );
    draw();
  }

  function schedule() {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(measure);
  }

  /** The ribbons for where the panes stand now, in the strip's coordinates. */
  function draw() {
    if (!viewA || !viewB || !gapEl) return;
    const top = gapEl.getBoundingClientRect().top;
    const dA = viewA.documentTop - top;
    const dB = viewB.documentTop - top;
    const out: typeof ribbons = [];
    boxes.forEach((box, i) => {
      const shown = { a0: box.a0 + dA, a1: box.a1 + dA, b0: box.b0 + dB, b1: box.b1 + dB };
      if (Math.max(shown.a1, shown.b1) < -4 || Math.min(shown.a0, shown.b0) > gapH + 4) return;
      // The ribbon's button stands where both sides of the chunk meet, the middle of their overlap.
      const y = (Math.max(shown.a0, shown.b0) + Math.min(shown.a1, shown.b1)) / 2;
      out.push({
        fill: ribbonPath(shown, GAP),
        edge: ribbonEdges(shown, GAP),
        kind: chunks[i].kind,
        index: i,
        y: Math.max(12, Math.min(gapH - 12, y)),
      });
    });
    ribbons = out;
  }

  /** The other pane catches up with `lead`, gliding over a jump across a block. */
  function follow(lead: Side) {
    const a = viewA;
    const b = viewB;
    if (!a || !b) return;
    const side = otherSide(lead);
    const [lv, ov] = lead === "a" ? [a, b] : [b, a];
    const target = followScroll(boxes, lead, pane(lv), pane(ov), { a: textHeight(a), b: textHeight(b) });
    const still = reducedMotion();
    cancelAnimationFrame(glide);
    const step = () => {
      const el = ov.scrollDOM;
      const next = glideStep(el.scrollTop, target, ov.defaultLineHeight, still);
      if (Math.abs(el.scrollTop - next) >= 0.5) {
        ours[side] = next;
        el.scrollTop = next;
      }
      draw();
      if (Math.abs(next - target) >= 0.5) glide = requestAnimationFrame(step);
    };
    step();
  }

  function scrolled(side: Side) {
    const v = view(side);
    if (!v) return;
    if (Math.abs(v.scrollDOM.scrollTop - ours[side]) < 1) {
      ours[side] = NaN;
      draw();
      return;
    }
    ours[side] = NaN;
    follow(side);
  }

  /** Bring chunk `i` to the middle, by the side that has its lines. */
  function goTo(i: number) {
    if (i < 0 || i >= boxes.length) return;
    current = i;
    const { side, y } = chunkMiddle(boxes[i]);
    const v = view(side);
    if (!v) return;
    const top = scrollToMiddle(y, pane(v));
    if (Math.abs(v.scrollDOM.scrollTop - top) < 1) follow(side);
    else v.scrollDOM.scrollTop = top;
  }

  const step = (dir: 1 | -1) => goTo(stepChunk(chunks.length, current, dir));

  function onkeydown(e: KeyboardEvent) {
    if (e.key !== "F7" || e.altKey || e.metaKey || e.ctrlKey) return;
    e.preventDefault();
    step(e.shiftKey ? -1 : 1);
  }

  function teardown() {
    clearTimeout(diffTimer);
    cancelAnimationFrame(glide);
    cancelAnimationFrame(frame);
    cancelAnimationFrame(opening);
    viewA?.destroy();
    viewB?.destroy();
    viewA = viewB = undefined;
  }

  /** Both panes for two texts; returns their teardown. */
  function build(a: Text, b: Text, parentA: HTMLElement, parentB: HTMLElement): () => void {
    teardown();
    const changed = lineChunks(a, b);
    chunks = changed;
    current = -1;
    const va = editor(a, "a", changed, parentA);
    const vb = editor(b, "b", changed, parentB);
    viewA = va;
    viewB = vb;
    const listenA = () => scrolled("a");
    const listenB = () => scrolled("b");
    va.scrollDOM.addEventListener("scroll", listenA, { passive: true });
    vb.scrollDOM.addEventListener("scroll", listenB, { passive: true });
    highlight(va, vb);
    // Open on the first change, as PyCharm does: a long file may start far from it.
    opening = requestAnimationFrame(() => {
      measure();
      if (changed.length) goTo(0);
      if (editable) {
        // The caret waits where the first difference is.
        const at = changed.length ? b.line(Math.min(changed[0].fromB + 1, b.lines)).from : 0;
        vb.dispatch({ selection: EditorSelection.cursor(at) });
        vb.focus();
      }
    });
    return () => {
      va.scrollDOM.removeEventListener("scroll", listenA);
      vb.scrollDOM.removeEventListener("scroll", listenB);
      teardown();
    };
  }

  // (Re)build both panes whenever the texts change. CodeMirror splits lines on
  // \r\n, \r and \n alike; so does this.
  $effect(() => {
    const a = Text.of(original.split(/\r\n?|\n/));
    const b = Text.of(modified.split(/\r\n?|\n/));
    const parentA = hostA;
    const parentB = hostB;
    if (!parentA || !parentB) return;
    return untrack(() => build(a, b, parentA, parentB));
  });

  // The strip and the gap change size with the dialog: marks and ribbons follow.
  $effect(() => {
    void stripH;
    void gapH;
    untrack(schedule);
  });

  onDestroy(teardown);

  const counter = $derived(
    chunks.length === 0
      ? t("diff.none")
      : current >= 0
        ? t("diff.position", { n: current + 1, count: chunks.length })
        : t("diff.count", { count: chunks.length }),
  );

  const FILL: Record<ChunkKind, string> = { add: "fill-ok/15", del: "fill-bad/15", mod: "fill-accent/15" };
  const EDGE: Record<ChunkKind, string> = { add: "stroke-ok/70", del: "stroke-bad/70", mod: "stroke-accent/70" };
  const MARK: Record<ChunkKind, string> = { add: "bg-ok", del: "bg-bad", mod: "bg-accent" };
</script>

<div class="flex h-full min-h-0 flex-col" role="presentation" {onkeydown} data-testid="diff-panes">
  <div class="mb-2 flex items-center gap-1 text-xs text-muted">
    <button
      type="button"
      class="rounded p-1 text-text hover:bg-edge disabled:opacity-40"
      aria-label={t("diff.prev")}
      use:tooltip={t("diff.prev")}
      disabled={chunks.length === 0}
      data-testid="diff-prev"
      onclick={() => step(-1)}><Icon name="arrowUp" size={13} /></button
    >
    <button
      type="button"
      class="rounded p-1 text-text hover:bg-edge disabled:opacity-40"
      aria-label={t("diff.next")}
      use:tooltip={t("diff.next")}
      disabled={chunks.length === 0}
      data-testid="diff-next"
      onclick={() => step(1)}><Icon name="arrowDown" size={13} /></button
    >
    <span class="ml-1" data-testid="diff-counter">{counter}</span>
    <span class="flex-1"></span>
    <span class="flex items-center gap-3">
      <span class="flex items-center gap-1"><span class="h-2 w-2 rounded-sm bg-ok"></span>{t("diff.added")}</span>
      <span class="flex items-center gap-1"><span class="h-2 w-2 rounded-sm bg-accent"></span>{t("diff.changed")}</span>
      <span class="flex items-center gap-1"><span class="h-2 w-2 rounded-sm bg-bad"></span>{t("diff.removed")}</span>
    </span>
  </div>
  <div class="mb-1 grid text-xs text-muted" style:grid-template-columns="minmax(0,1fr) {GAP}px minmax(0,1fr) 10px">
    <span class="truncate">{originalLabel}</span>
    <span></span>
    <span class="flex min-w-0 items-center gap-2">
      <span class="truncate">{modifiedLabel}</span>
      {#if editable}
        <!-- The right side takes typing: said once, by its label. -->
        <span class="flex shrink-0 items-center gap-1" data-testid="diff-edit-hint"><Icon name="pencil" size={12} />{t("diff.editHint")}</span>
      {/if}
    </span>
  </div>
  <div
    class="grid min-h-0 flex-1 overflow-hidden rounded border border-edge text-sm"
    style:grid-template-columns="minmax(0,1fr) {GAP}px minmax(0,1fr) 10px"
  >
    <div bind:this={hostA} class="min-h-0 min-w-0 overflow-hidden" data-testid="diff-a"></div>
    <div class="relative min-h-0 border-x border-edge" bind:clientHeight={gapH} data-testid="diff-gap">
      <svg bind:this={gapEl} class="absolute inset-0 h-full w-full" aria-hidden="true">
        {#each ribbons as r, i (i)}
          <path d={r.fill} class={FILL[r.kind]} />
          <path d={r.edge} class="fill-none {EDGE[r.kind]}" stroke-width="1" />
        {/each}
      </svg>
      {#if chunk}
        {#each ribbons as r (r.index)}
          <!-- The pointer does not take the caret out of the pane it is in; the keyboard reaches the button by Tab. -->
          <button
            type="button"
            class="absolute left-1/2 z-10 flex h-5 w-5 items-center justify-center rounded-full border border-edge bg-panel-alt text-muted hover:bg-edge hover:text-text"
            style:top="{r.y}px"
            style:transform="translate(-50%, -50%)"
            aria-label={chunk.label}
            use:tooltip={chunk.label}
            data-testid="diff-take"
            onmousedown={(e) => e.preventDefault()}
            onclick={() => takeChunk(r.index)}
          ><Icon name={chunk.icon} size={13} /></button>
        {/each}
      {/if}
    </div>
    <div bind:this={hostB} class="min-h-0 min-w-0 overflow-hidden" data-testid="diff-b"></div>
    <div class="relative min-h-0 border-l border-edge bg-panel" bind:clientHeight={stripH} data-testid="diff-strip">
      {#each marks as m (m.index)}
        <button
          type="button"
          class="absolute inset-x-px rounded-sm {MARK[m.kind]}"
          style:top="{m.top}px"
          style:height="{m.height}px"
          aria-label={t("diff.position", { n: m.index + 1, count: chunks.length })}
          data-testid="diff-mark"
          onclick={() => goTo(m.index)}
        ></button>
      {/each}
    </div>
  </div>
</div>
