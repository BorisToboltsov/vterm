<script lang="ts" module>
  import { isReservedParam, type ParamType, type RecipeMeta, type RecipeParam } from "./recipe";

  /** One row of the parameters table: the same as a `RecipeParam`, with the id the {#each} key holds and `options` as the comma-separated text the field edits. */
  export interface ParamRow {
    id: string;
    name: string;
    label: string;
    type: ParamType;
    options: string;
    def: string;
    required: boolean;
    hint: string;
  }

  export const emptyRow = (): ParamRow => ({ id: crypto.randomUUID(), name: "", label: "", type: "text", options: "", def: "", required: false, hint: "" });

  /** A parameter as the row holds it. */
  export const rowOfParam = (p: RecipeParam): ParamRow => ({
    id: p.name || crypto.randomUUID(),
    name: p.name,
    label: p.label,
    type: p.type,
    options: p.options.join(", "),
    def: p.default,
    required: p.required,
    hint: p.hint,
  });

  /** A choice's options as the field edits them: the non-empty ones, trimmed. */
  export const optionsOf = (row: ParamRow): string[] =>
    row.options
      .split(",")
      .map((o) => o.trim())
      .filter((o) => o !== "");

  /** Why the row cannot be saved, in one line the form shows under the table. */
  export function rowProblem(rows: readonly ParamRow[]): string | null {
    for (const r of rows) {
      if (!/^[A-Z_][A-Z0-9_]*$/.test(r.name)) return "variable";
      if (isReservedParam(r.name)) return "reserved";
      if (rows.some((x) => x !== r && x.name === r.name)) return "twice";
      if (!r.label.trim()) return "label";
      if (r.type === "choice" && optionsOf(r).length < 2) return "options";
    }
    return null;
  }

  /** The meta the rows hold; the caller has already checked `rowProblem`. */
  export function metaOfRows(name: string, description: string, os: string, sudo: boolean, check: boolean, rows: readonly ParamRow[]): RecipeMeta {
    return {
      name: name.trim(),
      description: description.replace(/\r?\n/g, " ").trim(),
      os: [...new Set(os.split(",").map((x) => x.trim().toLowerCase()).filter(Boolean))],
      sudo,
      check,
      params: rows.map((r) => ({
        name: r.name,
        label: r.label.trim(),
        type: r.type,
        options: r.type === "choice" ? optionsOf(r) : [],
        // A secret never carries a default; a bool is only ever true or false.
        default: r.type === "secret" ? "" : r.type === "bool" ? String(r.def === "true") : r.type === "choice" ? (optionsOf(r).includes(r.def) ? r.def : "") : r.def,
        required: r.required,
        hint: r.hint.trim(),
      })),
    };
  }
</script>

<script lang="ts">
  // The description of a scenario as a form (ADR 0092): every key of the
  // `# vterm:` header with a line saying what it answers for — the name, the
  // phrase, the systems, root, the check — and the parameters as a table.
  // What it saves is a `RecipeMeta`: the dialog that writes the file, or the
  // edit that rewrites the header alone, is the caller's. The rows hold an id
  // of their own: a name being typed is no key for `{#each}` to hold.
  import { tooltip } from "../actions/tooltip";
  import { t, type MessageKey } from "../i18n";
  import Icon from "../ui/Icon.svelte";

  let {
    initial,
    submitLabel,
    onsave,
    oncancel,
  }: {
    /** The header as it stands; the form starts from it. */
    initial: RecipeMeta;
    submitLabel?: string;
    onsave: (meta: RecipeMeta) => void;
    oncancel?: () => void;
  } = $props();

  let name = $state("");
  let description = $state("");
  let os = $state("");
  let sudo = $state(false);
  let check = $state(false);
  let rows = $state<ParamRow[]>([]);
  // The form starts from the meta it was opened with; it does not follow it after that.
  let seen: RecipeMeta | null = null;
  $effect.pre(() => {
    if (initial === seen) return;
    seen = initial;
    name = initial.name;
    description = initial.description;
    os = initial.os.join(", ");
    sudo = initial.sudo;
    check = initial.check;
    rows = initial.params.map(rowOfParam);
  });

  const TYPES: { id: ParamType; key: MessageKey }[] = [
    { id: "text", key: "scenarios.params.type.text" },
    { id: "bool", key: "scenarios.params.type.bool" },
    { id: "secret", key: "scenarios.params.type.secret" },
    { id: "choice", key: "scenarios.params.type.choice" },
  ];

  const PROBLEM_KEYS: Record<string, MessageKey> = {
    variable: "scenarios.params.problem.variable",
    reserved: "scenarios.params.problem.reserved",
    twice: "scenarios.params.problem.twice",
    label: "scenarios.params.problem.label",
    options: "scenarios.params.problem.options",
  };

  const field = "w-full rounded border border-edge bg-panel px-2 py-0.5 text-xs text-text outline-none focus:border-accent disabled:opacity-40";
  const problem = $derived(rowProblem(rows));
  const canSave = $derived(name.trim() !== "" && problem === null);

  function submit() {
    if (!canSave) return;
    onsave(metaOfRows(name, description, os, sudo, check, rows));
  }
</script>

<div class="space-y-3 text-xs" data-testid="header-form">
  <section class="space-y-2">
    <h3 class="text-meta text-muted">{t("scenarios.header.title")}</h3>
    <div class="grid grid-cols-[8.5rem_minmax(0,1fr)] items-center gap-x-3 gap-y-1.5">
      <label class="text-text" for="hf-name">{t("scenarios.header.name")}</label>
      <input id="hf-name" class={field} bind:value={name} aria-describedby="hf-name-hint" />
      <p id="hf-name-hint" class="col-start-2 text-meta text-muted">{t("scenarios.header.nameHint")}</p>

      <label class="text-text" for="hf-description">{t("scenarios.header.description")}</label>
      <input id="hf-description" class={field} bind:value={description} aria-describedby="hf-description-hint" />
      <p id="hf-description-hint" class="col-start-2 text-meta text-muted">{t("scenarios.header.descriptionHint")}</p>

      <label class="text-text" for="hf-os">{t("scenarios.header.os")}</label>
      <input id="hf-os" class={field} bind:value={os} aria-describedby="hf-os-hint" />
      <p id="hf-os-hint" class="col-start-2 text-meta text-muted">{t("scenarios.header.osHint")}</p>

      <label class="text-text" for="hf-sudo">{t("scenarios.header.sudo")}</label>
      <span class="flex items-center gap-2">
        <input id="hf-sudo" type="checkbox" class="accent-accent" bind:checked={sudo} aria-describedby="hf-sudo-hint" />
        <span class="text-meta text-muted" id="hf-sudo-hint">{t("scenarios.header.sudoHint")}</span>
      </span>

      <label class="text-text" for="hf-check">{t("scenarios.header.check")}</label>
      <span class="flex items-center gap-2">
        <input id="hf-check" type="checkbox" class="accent-accent" bind:checked={check} aria-describedby="hf-check-hint" />
        <span class="text-meta text-muted" id="hf-check-hint">{t("scenarios.header.checkHint")}</span>
      </span>
    </div>
  </section>

  <section class="space-y-1.5">
    <h3 class="text-meta text-muted">{t("scenarios.recipe.params")}</h3>
    <div class="grid grid-cols-[7rem_minmax(0,1fr)_5.5rem_minmax(0,7rem)_minmax(0,6rem)_2rem_minmax(0,1fr)_1.25rem] items-center gap-x-2 gap-y-1.5">
      {#each [t("scenarios.params.variable"), t("scenarios.params.label"), t("scenarios.params.type"), t("scenarios.params.options"), t("scenarios.params.default"), t("scenarios.params.required"), t("scenarios.params.hintCol"), ""] as head, i (i)}
        <span class="text-meta text-muted {i === 5 ? 'text-center' : ''}">{head}</span>
      {/each}
      {#each rows as r (r.id)}
        {@const bad = !/^[A-Z_][A-Z0-9_]*$/.test(r.name) || isReservedParam(r.name) || rows.some((x) => x !== r && x.name === r.name)}
        <input class="{field} font-mono {bad ? 'border-danger' : ''}" bind:value={r.name} aria-label={t("scenarios.params.variable")} />
        <input class={field} bind:value={r.label} aria-label={t("scenarios.params.label")} />
        <select class={field} bind:value={r.type} aria-label={t("scenarios.params.type")}>
          {#each TYPES as ty (ty.id)}<option value={ty.id}>{t(ty.key)}</option>{/each}
        </select>
        <input class={field} bind:value={r.options} disabled={r.type !== "choice"} aria-label={t("scenarios.params.options")} placeholder="stage, prod" />
        <input class={field} bind:value={r.def} disabled={r.type === "secret"} aria-label={t("scenarios.params.default")} />
        <input type="checkbox" class="accent-accent justify-self-center" bind:checked={r.required} aria-label={t("scenarios.params.required")} />
        <input class={field} bind:value={r.hint} aria-label={t("scenarios.params.hintCol")} />
        <button type="button" class="rounded p-0.5 text-muted hover:bg-edge hover:text-danger" aria-label={t("scenarios.params.remove")} use:tooltip={t("scenarios.params.remove")} onclick={() => (rows = rows.filter((x) => x !== r))}>
          <Icon name="trash" size={12} />
        </button>
      {/each}
    </div>
    <button type="button" class="flex items-center gap-1 rounded px-1 py-0.5 text-meta text-accent hover:bg-edge" data-testid="params-add" onclick={() => (rows = [...rows, emptyRow()])}>
      <Icon name="plus" size={11} />{t("scenarios.params.add")}
    </button>
    {#if problem}<p class="text-meta text-danger" role="alert" data-testid="params-problem">{t(PROBLEM_KEYS[problem])}</p>{/if}
    <p class="text-meta text-muted">{t("scenarios.params.hint")}</p>
    <p class="text-meta text-muted">{t("scenarios.header.body")}</p>
  </section>

  <div class="flex justify-end gap-2">
    {#if oncancel}
      <button type="button" class="rounded border border-edge px-3 py-1 text-xs text-text" onclick={oncancel}>{t("common.cancel")}</button>
    {/if}
    <button type="button" class="rounded bg-accent px-3 py-1 text-xs text-panel disabled:opacity-40" disabled={!canSave} data-testid="header-save" onclick={submit}>
      {submitLabel ?? t("common.save")}
    </button>
  </div>
</div>
