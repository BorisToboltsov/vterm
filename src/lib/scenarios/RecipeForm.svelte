<script lang="ts" module>
  import type { Elevation } from "../api";

  /** What a run of the recipe was asked with. */
  export interface RunAsk {
    values: Record<string, string>;
    serverIds: string[];
    mode: import("./recipe").RecipeMode;
    elevation: Elevation;
    password: string | null;
  }
</script>

<script lang="ts">
  // One card for every kind of the Scenarios list (ADR 0091): a recipe, a
  // playbook, a project — or one playbook of a project. The line that launches
  // (the mode, who it runs as, the one button) stands under the title and never
  // scrolls away; the parameters and the servers come after it, side by side
  // where the card is wide. The questions (prod, deleting) are the panel's:
  // this stands inside its container. The tabs «Run | Code» live in the title
  // line itself.
  import { tooltip } from "../actions/tooltip";
  import { isProdServer } from "../ai/aiexec";
  import { untrack } from "svelte";
  import { t } from "../i18n";
  import { settings } from "../settings/settings.svelte";
  import { recipeRuns, type EnsureSession, type RecipeRunRecord, type RunHost } from "../stores/scenarios.svelte";
  import type { ServerProfile } from "../types";
  import Icon from "../ui/Icon.svelte";
  import PasswordInput from "../ui/PasswordInput.svelte";
  import FilterField from "../ui/FilterField.svelte";
  import { folderName } from "./bookmarks";
  import { valuesProblem, type RecipeMode, type RecipeParam } from "./recipe";
  import { itemDescription, itemName, type LibraryItem } from "./recipelib";
  import type { ProjectEntry } from "./libtree";
  import RunHosts from "./RunHosts.svelte";
  import ServerPicker from "./ServerPicker.svelte";

  let {
    item = null,
    entry = null,
    internal = false,
    /** The playbook file of the project that is picked, when one is. */
    playbookFile = null,
    playbooks,
    servers,
    connected,
    serverName,
    ensureSession,
    node,
    windows,
    onnode,
    onrun,
    onschedule = undefined,
    preset = null,
    onrunplaybook,
    onrunprojectplaybook,
    onopenproject,
    onpin,
    onedit,
    oneditheader,
    ondelete,
    ondeleteproject = undefined,
    onback,
    onask,
  }: {
    /** A recipe or a playbook of the library. */
    item?: LibraryItem | null;
    /** A project of the list. */
    entry?: ProjectEntry | null;
    /** The project lies in the library's own folder (ADR 0095). */
    internal?: boolean;
    playbookFile?: string | null;
    /** The playbook file names a project holds; null — its place is not
     *  reachable; undefined — not read yet, so nothing is said. */
    playbooks: (e: ProjectEntry) => string[] | null | undefined;
    servers: ServerProfile[];
    connected: ReadonlySet<string>;
    serverName: (id: string | null) => string;
    /** Opens the session a project's server needs for its playbooks to be listed. */
    ensureSession: EnsureSession;
    /** Where a playbook of the library runs: a server's id, or null — this computer. */
    node: string | null;
    /** The app runs on Windows: Ansible does not run here itself. */
    windows: boolean;
    onnode: (node: string | null) => void;
    onrun: (ask: RunAsk) => void;
    /** The recipe's schedule (ADR 0094): the dialog is the panel's — a popup cannot stand in here; it gets what the card holds now. */
    onschedule?: (ask: RunAsk) => void;
    /** Servers picked from outside — «Repeat», a quick scenario, ⌘K (ADR 0093); `seq` grows with every ask. */
    preset?: { seq: number; servers: string[] } | null;
    onrunplaybook: (action: "check" | "run") => void;
    onrunprojectplaybook: (b: ProjectEntry["b"], file: string) => void;
    onopenproject: (b: ProjectEntry["b"]) => void;
    onpin: (e: ProjectEntry) => void;
    /** Open the file in the editor. */
    onedit?: () => void;
    /** Edit the description: the header form for «Mine», the editor for a source (ADR 0092). */
    oneditheader?: () => void;
    /** Delete it (the app's own folder only). */
    ondelete?: () => void;
    /** Delete the project of the library's folder — its files with it (ADR 0095). */
    ondeleteproject?: () => void;
    /** Back to the list (a narrow panel). */
    onback?: () => void;
    onask?: (run: RecipeRunRecord, host: RunHost) => void;
  } = $props();

  const kind = $derived(item?.kind ?? entry?.b.kind ?? null);
  const ansible = $derived(kind === "ansible");
  const title = $derived(item ? itemName(item) : playbookFile ?? (entry ? folderName(entry.b.root) : ""));
  const description = $derived(item ? itemDescription(item) : "");
  const meta = $derived(item?.kind === "recipe" ? item.meta : null);
  const book = $derived(item?.kind === "playbook" ? item.book : null);
  const lines = $derived((item?.text ?? "").replace(/\r\n?/g, "\n").split("\n"));
  const prompts = $derived(book ? [...new Set(book.plays.flatMap((p) => p.prompts))] : []);
  const here = $derived(node === null);
  const nodeValue = $derived(node ?? "");

  let tab = $state<"run" | "code">("run");
  let values = $state<Record<string, string>>({});
  let mode = $state<RecipeMode>("apply");
  let elevation = $state<Elevation>("user");
  let password = $state("");
  let problem = $state("");
  let pickerQuery = $state("");
  let picked = $state<string[]>([]);
  let connecting = $state(false);
  let connectError = $state("");
  // A new item starts from what the last run of it was asked with — the values
  // (a secret never is), the servers, «Run as» (ADR 0093) — over its defaults.
  let seen = "";
  $effect.pre(() => {
    const id = item?.id ?? "";
    const meta = item?.kind === "recipe" ? item.meta : null;
    const last = meta ? settings.scenarioValues[id] ?? {} : {};
    const start = (p: RecipeParam): string => (last[p.name] !== undefined && last[p.name] !== "" ? last[p.name] : p.default);
    if (id === seen) {
      // The same recipe, read again — the editor may have saved over it (ADR 0092): a parameter
      // the file gained starts as a new card's would, a lost one takes its value away; what was
      // typed stays. Read untracked: the card does not depend on what it writes here.
      untrack(() => {
        for (const p of meta?.params ?? []) if (!(p.name in values)) values[p.name] = start(p);
        const names = new Set((meta?.params ?? []).map((p) => p.name));
        for (const k of Object.keys(values)) if (!names.has(k)) delete values[k];
      });
      return;
    }
    seen = id;
    values = Object.fromEntries((meta?.params ?? []).map((p) => [p.name, start(p)]));
    elevation = meta ? settings.scenarioElevation[id] ?? (meta.sudo ? "sudo" : "user") : "user";
    picked = item ? [...(settings.scenarioTargets[id] ?? [])] : [];
    mode = item?.kind === "recipe" && item.meta?.check ? "check" : "apply";
    password = "";
    problem = "";
    tab = "run";
  });
  // An ask from outside — «Repeat», a quick scenario, ⌘K — picks the servers once.
  let presetSeen = 0;
  $effect.pre(() => {
    if (!preset || preset.seq === presetSeen) return;
    presetSeen = preset.seq;
    picked = [...preset.servers];
  });

  const last = $derived(item ? (recipeRuns().find((r) => r.recipeId === item.id) ?? null) : null);
  const prodPicked = $derived(servers.filter((s) => picked.includes(s.id) && isProdServer(s)).map((s) => s.alias));

  function go() {
    if (!meta) return;
    const bad = valuesProblem(meta, values);
    if (bad) {
      const p = meta.params.find((x) => x.name === bad.param)!;
      problem = t(bad.why === "required" ? "scenarios.recipe.required" : bad.why === "choice" ? "scenarios.recipe.choice" : "scenarios.recipe.newline", { name: p.label });
      return;
    }
    if (picked.length === 0) {
      problem = t("scenarios.recipe.noServers");
      return;
    }
    problem = "";
    onrun({ values: { ...values }, serverIds: [...picked], mode, elevation, password: elevation === "sudoPassword" && password ? password : null });
  }

  /** «Connect»: a tab opens as for a run; what it said stays under the offer. */
  async function connect(serverId: string) {
    connecting = true;
    connectError = "";
    try {
      await ensureSession(serverId);
    } catch (e) {
      connectError = String(e);
    } finally {
      connecting = false;
    }
  }
</script>

{#snippet segmented(ids: string[], labels: string[], value: string, set: (v: string) => void)}
  <div class="flex shrink-0 overflow-hidden rounded border border-edge text-xs" role="radiogroup">
    {#each ids as id, i (id)}
      <button
        type="button"
        role="radio"
        aria-checked={value === id}
        tabindex={value === id ? 0 : -1}
        class="px-2 py-0.5 {i > 0 ? 'border-l border-edge' : ''} {value === id ? 'bg-accent/15 text-accent' : 'text-muted hover:bg-edge hover:text-text'}"
        onclick={() => set(id)}
      >
        {labels[i]}
      </button>
    {/each}
  </div>
{/snippet}

<div class="@container flex min-h-0 flex-1 flex-col" data-testid="recipe-form">
  <div class="flex min-h-8 shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b border-edge px-3 py-1">
    {#if onback}
      <button type="button" class="rounded p-0.5 text-muted hover:bg-edge hover:text-text" aria-label={t("scenarios.back")} onclick={onback}>
        <Icon name="chevronLeft" size={14} />
      </button>
    {/if}
    <Icon name={kind === "recipe" ? "script" : kind === "playbook" ? "gearPlay" : "package"} size={15} class={ansible || kind === "playbook" ? "text-warn" : "text-accent"} />
    <span class="min-w-[8rem] max-w-full flex-1 truncate text-sm font-medium text-text" data-testid="detail-title">{title}</span>
    {#if item?.kind === "recipe" && meta?.sudo}<span class="shrink-0 rounded bg-warn/15 px-1.5 text-caption text-warn">sudo</span>{/if}
    {#if item}
      <span class="shrink-0 rounded bg-edge px-1.5 text-caption text-muted" use:tooltip={item.dir}>
        {item.origin === "own" ? t("scenarios.group.own") : folderName(item.dir)}
      </span>
    {/if}
    {#if entry}<span class="shrink-0 rounded px-1.5 text-caption {ansible ? 'bg-warn/15 text-warn' : 'bg-accent/15 text-accent'}">{ansible ? "Ansible" : "Terraform"}</span>{/if}
    {#if entry && internal}<span class="shrink-0 rounded bg-edge px-1.5 text-caption text-muted" use:tooltip={t("scenarios.project.internalHint")}>{t("scenarios.project.internal")}</span>{/if}
    <div class="ml-auto flex shrink-0 items-center gap-1">
      {#if item}
        <div class="flex items-center gap-0.5" role="tablist">
          {#each [["run", t("scenarios.recipe.tabRun")], ["code", t("scenarios.recipe.tabCode")]] as [id, label] (id)}
            <button
              type="button"
              role="tab"
              aria-selected={tab === id}
              class="border-b-2 px-1.5 py-1 text-xs {tab === id ? 'border-accent text-text' : 'border-transparent text-muted hover:text-text'}"
              onclick={() => (tab = id as "run" | "code")}
            >
              {label}
            </button>
          {/each}
        </div>
      {/if}
      {#if onedit}
        <button type="button" class="rounded p-1 text-muted hover:bg-edge hover:text-text" aria-label={t("scenarios.recipe.edit")} use:tooltip={t("scenarios.recipe.edit")} onclick={onedit}>
          <Icon name="pencil" size={13} />
        </button>
      {/if}
      {#if ondelete}
        <button type="button" class="rounded p-1 text-muted hover:bg-edge hover:text-danger" aria-label={t("scenarios.recipe.delete")} use:tooltip={t("scenarios.recipe.delete")} onclick={ondelete}>
          <Icon name="trash" size={13} />
        </button>
      {/if}
    </div>
  </div>

  {#if description}
    <p class="shrink-0 truncate px-3 pt-1 text-meta text-muted" use:tooltip={description}>
      {description}{#if meta?.os.length}<span> · {meta.os.join(", ")}</span>{/if}
    </p>
  {:else if entry}
    <p class="shrink-0 truncate px-3 pt-1 font-mono text-meta text-muted" use:tooltip={entry.b.root}>{serverName(entry.b.serverId)}:{entry.b.root}</p>
    {#if entry.source}<p class="shrink-0 truncate px-3 pt-0.5 text-meta text-muted">{t("scenarios.project.foundHint")}</p>{/if}
  {/if}

  {#if tab === "code" && item}
    <div class="min-h-0 flex-1 overflow-y-auto">
      <pre class="py-1.5 font-mono text-meta leading-relaxed" data-testid="recipe-code">{#each lines as l, i (i)}<span class="flex"><span class="w-8 shrink-0 select-none pr-2 text-right text-muted/60">{i + 1}</span><span class="whitespace-pre {/^\s*#/.test(l) ? 'text-muted' : 'text-text'}">{l}</span></span>{/each}</pre>
    </div>
  {:else if item?.kind === "recipe" && !meta}
    <div class="p-3">
      <p class="text-xs text-warn">{t("scenarios.recipe.noHeader", { error: item.error ?? "" })}</p>
      {#if oneditheader}
        <button
          type="button"
          class="mt-2 flex items-center gap-1 rounded border border-edge px-2.5 py-1 text-xs text-text hover:border-accent"
          data-testid="add-header"
          onclick={oneditheader}
        >
          <Icon name="pencil" size={12} />{item.origin === "own" ? t("scenarios.header.add") : t("scenarios.recipe.edit")}
        </button>
      {/if}
    </div>
  {:else if item?.kind === "playbook" && !book}
    <p class="p-3 text-xs text-warn">{t("scenarios.playbook.unreadable", { error: item.error ?? "" })}</p>
  {:else if item}
    <div class="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-edge bg-panel px-3 py-1.5" data-testid="run-bar" role="radiogroup">
      {#if item.kind === "recipe"}
        {#if meta?.check}
          {@render segmented(["check", "apply"], [t("scenarios.recipe.check"), t("scenarios.confirm.run")], mode, (v) => (mode = v as RecipeMode))}
        {/if}
        <label class="flex items-center gap-1.5 text-meta text-muted">
          {t("scenarios.runAs")}
          <select class="rounded border border-edge bg-panel px-1.5 py-0.5 text-xs text-text" bind:value={elevation} data-testid="run-as">
            <option value="user">{t("scenarios.recipe.asUser")}</option>
            <option value="sudo">{t("scenarios.recipe.asSudo")}</option>
            <option value="sudoPassword">{t("scenarios.recipe.asSudoPassword")}</option>
          </select>
        </label>
        <button
          type="button"
          class="ml-auto flex shrink-0 items-center gap-1 rounded border px-2.5 py-1 text-xs {prodPicked.length && mode === 'apply' ? 'border-danger/60 bg-danger/10 text-danger' : 'border-accent/50 bg-accent/10 text-accent'}"
          disabled={picked.length === 0}
          data-testid="recipe-run"
          onclick={go}
        >
          <Icon name="play" size={12} />{mode === "check" ? t("scenarios.recipe.checkOn", { count: picked.length }) : t("scenarios.recipe.run", { count: picked.length })}
        </button>
        {#if onschedule}
          <button
            type="button"
            class="flex shrink-0 items-center gap-1 rounded border border-edge px-2 py-1 text-xs text-muted hover:border-accent hover:text-text"
            aria-label={t("scenarios.schedule.title")}
            use:tooltip={t("scenarios.schedule.title")}
            data-testid="recipe-schedule"
            onclick={() => onschedule({ values: { ...values }, serverIds: [...picked], mode, elevation, password: null })}
          >
            <Icon name="clock" size={12} />
          </button>
        {/if}
      {:else}
        {@render segmented(["check", "apply"], [t("scenarios.ansible.check"), t("scenarios.ansible.apply")], mode, (v) => (mode = v as RecipeMode))}
        <label class="flex items-center gap-1.5 text-meta text-muted">
          {t("scenarios.ansible.where")}
          <select class="max-w-48 rounded border border-edge bg-panel px-1.5 py-0.5 text-xs text-text" data-testid="playbook-node" value={nodeValue} onchange={(e) => onnode((e.currentTarget as HTMLSelectElement).value || null)}>
            <option value="">{t("scenarios.ansible.whereThis")}</option>
            {#each servers as s (s.id)}<option value={s.id}>{s.alias}</option>{/each}
          </select>
        </label>
        <button
          type="button"
          class="ml-auto flex shrink-0 items-center gap-1 rounded border border-accent/50 bg-accent/10 px-2.5 py-1 text-xs text-accent"
          data-testid="playbook-run"
          onclick={() => onrunplaybook(mode === "check" ? "check" : "run")}
        >
          <Icon name="play" size={12} />{t("scenarios.ansible.runDots")}
        </button>
      {/if}
    </div>

    {#if prodPicked.length && mode === "apply" && item.kind === "recipe"}
      <p class="flex shrink-0 items-center gap-1.5 border-b border-edge bg-danger/10 px-3 py-1 text-xs text-danger" data-testid="prod-picked">
        <Icon name="alert" size={13} />{t("scenarios.recipe.prodPicked", { names: prodPicked.join(", ") })}
      </p>
    {/if}

    {#if item.kind === "recipe" && elevation === "sudoPassword"}
      <div class="flex shrink-0 items-center gap-2 border-b border-edge bg-panel px-3 py-1.5">
        <PasswordInput bind:value={password} placeholder={t("sudo.passwordOptional")} class="w-[26rem] max-w-full" inputClass="w-full rounded border border-edge bg-panel-alt px-2 py-0.5 text-xs text-text outline-none focus:border-accent" />
      </div>
    {/if}

    <div class="min-h-0 flex-1 overflow-y-auto @container">
      <div class="grid gap-x-5 gap-y-3 p-3 @min-[36rem]:grid-cols-[minmax(0,17rem)_1fr]">
        <div class="space-y-3">
          {#if item.kind === "recipe" && meta}
            <section>
              <h3 class="mb-1 flex items-center gap-1.5 text-meta text-muted">
                {t("scenarios.recipe.params")}
                {#if oneditheader}
                  <button
                    type="button"
                    class="rounded p-0.5 text-muted hover:bg-edge hover:text-text"
                    aria-label={item.origin === "own" ? t("scenarios.header.edit") : t("scenarios.recipe.edit")}
                    use:tooltip={item.origin === "own" ? t("scenarios.header.edit") : t("scenarios.header.sourceHint")}
                    data-testid="edit-params"
                    onclick={oneditheader}
                  >
                    <Icon name="pencil" size={11} />
                  </button>
                {/if}
              </h3>
              {#if meta.params.length}
              <div class="grid grid-cols-[minmax(0,9rem)_1fr] items-center gap-x-2 gap-y-1">
                {#each meta.params as p (p.name)}
                  <label for="rp-{p.name}" class="truncate text-xs text-text" use:tooltip={p.name}>{p.label}{p.required ? " *" : ""}</label>
                  {#if p.type === "bool"}
                    <input id="rp-{p.name}" type="checkbox" class="accent-accent justify-self-start" checked={values[p.name] === "true"} onchange={(e) => (values[p.name] = String((e.currentTarget as HTMLInputElement).checked))} />
                  {:else if p.type === "secret"}
                    <PasswordInput bind:value={values[p.name]} placeholder={p.hint} inputClass="w-full rounded border border-edge bg-panel px-2 py-0.5 font-mono text-xs text-text outline-none focus:border-accent" />
                  {:else if p.type === "choice"}
                    <select id="rp-{p.name}" class="w-full rounded border border-edge bg-panel px-2 py-0.5 font-mono text-xs text-text outline-none focus:border-accent" bind:value={values[p.name]} onchange={() => (problem = "")}>
                      {#if !p.options.includes(values[p.name] ?? "")}<option value=""></option>{/if}
                      {#each p.options as o (o)}<option value={o}>{o}</option>{/each}
                    </select>
                  {:else}
                    <input id="rp-{p.name}" class="w-full rounded border border-edge bg-panel px-2 py-0.5 font-mono text-xs text-text outline-none focus:border-accent" placeholder={p.hint} bind:value={values[p.name]} oninput={() => (problem = "")} />
                  {/if}
                {/each}
              </div>
              {/if}
            </section>
          {:else if item.kind === "playbook" && book}
            <section>
              <h3 class="mb-1 text-meta text-muted">{t("scenarios.playbook.plays")}</h3>
              <div class="divide-y divide-edge/40 rounded border border-edge bg-panel-alt/40">
                {#if book.imports.length}
                  <p class="px-2 py-1 text-xs text-muted">{t("scenarios.ansible.imports", { files: book.imports.join(", ") })}</p>
                {/if}
                {#each book.plays as pl, i (i)}
                  <div class="flex flex-wrap items-baseline gap-x-2 px-2 py-1 text-xs">
                    <span class="text-text">{pl.name}</span>
                    <span class="text-muted">hosts <span class="font-mono text-text">{pl.hosts}</span></span>
                    {#if pl.roles.length}<span class="text-muted">{t("scenarios.ansible.roles")} <span class="font-mono text-text">{pl.roles.join(", ")}</span></span>{/if}
                    {#if pl.become}<span class="rounded bg-warn/15 px-1 text-caption text-warn">{t("scenarios.playbook.become")}</span>{/if}
                  </div>
                {/each}
              </div>
              {#if book.tags.length}
                <p class="mt-1 text-xs text-muted">{t("scenarios.ansible.tags")}: <span class="font-mono text-accent">{book.tags.join(" ")}</span></p>
              {/if}
              {#if prompts.length}
                <p class="mt-1 text-xs text-muted">{t("scenarios.playbook.prompts", { names: prompts.join(", ") })}</p>
              {/if}
            </section>
          {/if}
        </div>

        <div class="min-w-0 space-y-2">
          <section>
            <h3 class="mb-1 flex items-center gap-1.5 text-meta text-muted">
              <span class="shrink-0">{t("scenarios.targets.title", { count: picked.length })}</span>
              <span class="flex shrink-0" use:tooltip={item.kind === "recipe" ? t("scenarios.recipe.viaVterm") : t("scenarios.ansible.libraryHosts")}><Icon name="info" size={11} /></span>
              <FilterField bind:value={pickerQuery} placeholder={t("scenarios.targets.filter")} class="ml-auto w-36 max-w-full" testid="picker-filter" />
            </h3>
            <ServerPicker {servers} bind:selected={picked} {connected} bind:query={pickerQuery} />
            {#if item.kind === "playbook"}
              {#if here && windows}
                <p class="mt-1 text-meta text-warn">{t("scenarios.playbook.windows")}</p>
              {:else}
                <p class="mt-1 text-meta text-muted">{t("scenarios.playbook.whereHint")}{#if !here} {t("scenarios.playbook.carryHint")}{/if}</p>
              {/if}
              <p class="mt-1 text-meta text-muted">{t("scenarios.playbook.runHint")}</p>
            {/if}
          </section>
          {#if problem}<p class="text-meta text-danger" role="alert">{problem}</p>{/if}
          {#if item.kind === "recipe" && !problem && meta?.check}
            <p class="text-meta text-muted">{t("scenarios.recipe.checkHint")}</p>
          {/if}
          {#if last}
            <section>
              <h3 class="mb-0.5 text-meta text-muted">{last.mode === "check" ? t("scenarios.recipe.lastCheck") : t("scenarios.recipe.lastRun")}</h3>
              <RunHosts run={last} onask={onask ? (h) => onask?.(last, h) : undefined} />
            </section>
          {/if}
        </div>
      </div>
    </div>
  {:else if entry}
    <div class="min-h-0 flex-1 overflow-y-auto p-3" data-testid="project-card">
      {#if ansible}
        {@const files = playbooks(entry)}
        {#if files !== undefined}
          <h3 class="mb-1 text-meta text-muted">{t("scenarios.project.playbooks")}</h3>
          {#if files === null}
            <p class="text-meta text-muted">{t("scenarios.unreachable")}</p>
            {#if entry.b.serverId}
              <div class="mt-1.5 flex items-center gap-2">
                <button
                  type="button"
                  class="rounded border border-accent/50 bg-accent/10 px-2.5 py-1 text-xs text-accent"
                  disabled={connecting}
                  data-testid="project-connect"
                  onclick={() => void connect(entry.b.serverId!)}
                >
                  {t("scenarios.connect")}
                </button>
                {#if connecting}<span class="text-meta text-muted">{t("scenarios.project.connecting")}</span>{/if}
              </div>
              {#if connectError}<p class="mt-1 text-meta text-danger">{connectError}</p>{/if}
            {/if}
          {:else}
            <div class="divide-y divide-edge/40 rounded border border-edge bg-panel-alt/40">
              {#each files as file (file)}
                <div class="flex h-6 items-center gap-2 px-2 text-xs {playbookFile === file ? 'bg-accent/10' : ''}" data-testid="project-playbook">
                  <button
                    type="button"
                    class="rounded border border-accent/50 bg-accent/10 p-0.5 text-accent hover:border-accent"
                    aria-label={t("scenarios.playbook.runThis", { file })}
                    use:tooltip={t("scenarios.playbook.runThis", { file })}
                    onclick={() => onrunprojectplaybook(entry.b, file)}
                  >
                    <Icon name="play" size={10} />
                  </button>
                  <span class="font-mono text-text">{file}</span>
                </div>
              {/each}
            </div>
          {/if}
        {/if}
      {/if}
      <p class="mt-2 text-meta text-muted">{t("scenarios.project.openHint")}</p>
      <div class="mt-2 flex gap-2">
        <button type="button" class="flex items-center gap-1 rounded border border-accent/50 bg-accent/10 px-2.5 py-1 text-xs text-accent" onclick={() => onopenproject(entry.b)}>
          <Icon name="arrowRight" size={12} />{t("scenarios.project.open")}
        </button>
        {#if internal && ondeleteproject}
          <button type="button" class="rounded border border-danger/50 px-2.5 py-1 text-xs text-danger hover:bg-danger/10" data-testid="project-delete" onclick={ondeleteproject}>
            {t("scenarios.project.deleteFromLibrary")}
          </button>
        {:else}
          <button type="button" class="rounded border border-edge px-2.5 py-1 text-xs text-text hover:border-accent" onclick={() => onpin(entry)}>
            {entry.source ? t("scenarios.project.pin") : t("scenarios.project.unpin")}
          </button>
        {/if}
      </div>
    </div>
  {/if}
</div>
