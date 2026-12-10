<script lang="ts">
  // A recipe's schedule (ADR 0094): when it runs — a cron line said in fields,
  // with the next five runs — where and as whom it runs, taken from what the
  // card holds now. What it may not do is said in the dialog itself: it runs
  // while vterm is open, in the main window alone; a minute missed is not
  // caught up; a sudo password and a secret have nobody to ask, so they are
  // refused here, and re-checked before every run.
  import { isProdServer } from "../ai/aiexec";
  import { currentLocale, t, type MessageKey } from "../i18n";
  import Modal from "../ui/Modal.svelte";
  import type { ServerProfile } from "../types";
  import type { ScenarioSchedule } from "./bookmarks";
  import type { LibraryRecipe } from "./recipelib";
  import type { RecipeMode } from "./recipe";
  import { nextRuns, parseCron } from "../utilities/cron";
  import { scheduleProblem } from "./schedules";

  let {
    open,
    recipe,
    ask,
    schedule,
    servers,
    onsave,
    onclose,
  }: {
    open: boolean;
    recipe: LibraryRecipe | null;
    /** What the card holds: the servers picked, the mode, «Run as». */
    ask: { serverIds: string[]; mode: RecipeMode; elevation: "user" | "sudo" } | null;
    schedule: ScenarioSchedule | null;
    servers: ServerProfile[];
    onsave: (s: ScenarioSchedule) => void;
    onclose: () => void;
  } = $props();

  let enabled = $state(true);
  let cron = $state("0 4 * * *");
  let mode = $state<RecipeMode>("apply");
  let elevation = $state<"user" | "sudo">("sudo");

  $effect.pre(() => {
    if (!open) return;
    enabled = schedule?.enabled ?? true;
    cron = schedule?.cron ?? "0 4 * * *";
    mode = schedule?.mode ?? ask?.mode ?? "apply";
    elevation = schedule?.elevation ?? ask?.elevation ?? "sudo";
  });

  const parsed = $derived(parseCron(cron));
  const runs = $derived(parsed.ok ? nextRuns(parsed.fields, new Date(), 5) : []);
  const picked = $derived((ask?.serverIds ?? []).flatMap((id) => servers.filter((s) => s.id === id).map((s) => ({ id: s.id, prod: isProdServer(s) }))));
  const problem = $derived(scheduleProblem(recipe, picked, mode, elevation));
  const canSave = $derived(parsed.ok && problem === null && (ask?.serverIds.length ?? 0) > 0);
  const fmt = (d: Date) => new Intl.DateTimeFormat(currentLocale(), { dateStyle: "medium", timeStyle: "short" }).format(d);

  const field = "w-full rounded border border-edge bg-panel px-2 py-0.5 text-xs text-text outline-none focus:border-accent";
</script>

<Modal {open} title={t("scenarios.schedule.title")} width="w-[34rem]" showClose {onclose}>
  {#if open}
    <div class="space-y-3 text-xs" data-testid="schedule-dialog">
      <label class="flex items-center gap-2 text-text">
        <input type="checkbox" class="accent-accent" bind:checked={enabled} />
        {t("scenarios.schedule.enabled")}
      </label>
      <label class="block text-muted" for="schedule-cron">
        {t("scenarios.schedule.cron")}
        <input id="schedule-cron" class="mt-1 {field} font-mono" bind:value={cron} placeholder="0 4 * * *" />
      </label>
      {#if !parsed.ok}
        <p class="text-meta text-danger" data-testid="schedule-cron-error">{t("scenarios.schedule.cronBad")}</p>
      {:else}
        <div class="flex flex-wrap gap-x-4 gap-y-1 text-meta text-muted" data-testid="schedule-next">
          <span>{t("scenarios.schedule.nextRuns")}:</span>
          {#each runs as r (r.getTime())}<span class="font-mono">{fmt(r)}</span>{/each}
          {#if runs.length === 0}<span>{t("scenarios.schedule.noRuns")}</span>{/if}
        </div>
      {/if}
      <div class="flex flex-wrap items-center gap-x-4 gap-y-1.5">
        {#if recipe?.meta?.check}
          <div class="flex items-center gap-0.5 overflow-hidden rounded border border-edge" role="radiogroup" aria-label={t("scenarios.schedule.mode")}>
            {#each [["check", t("scenarios.recipe.check")], ["apply", t("scenarios.confirm.run")]] as [id, label] (id)}
              <button
                type="button"
                role="radio"
                aria-checked={mode === id}
                class="px-2 py-0.5 {mode === id ? 'bg-accent/15 text-accent' : 'text-muted hover:bg-edge hover:text-text'}"
                onclick={() => (mode = id as RecipeMode)}
              >
                {label}
              </button>
            {/each}
          </div>
        {/if}
        <label class="flex items-center gap-1.5 text-muted">
          {t("scenarios.runAs")}
          <select class={field} bind:value={elevation}>
            <option value="user">{t("scenarios.recipe.asUser")}</option>
            <option value="sudo">{t("scenarios.recipe.asSudo")}</option>
          </select>
        </label>
        <span class="text-meta text-muted">{t("scenarios.schedule.servers", { count: ask?.serverIds.length ?? 0 })}</span>
      </div>
      {#if problem}<p class="text-meta text-danger" data-testid="schedule-problem">{t(`scenarios.schedule.refused.${problem}` as MessageKey)}</p>{/if}
      <p class="text-meta text-muted">{t("scenarios.schedule.whileOpen")}</p>
      <p class="text-meta text-muted">{t("scenarios.schedule.askNoOne")}</p>
      <div class="flex justify-end gap-2">
        <button type="button" class="rounded border border-edge px-3 py-1 text-xs text-text" onclick={onclose}>{t("common.cancel")}</button>
        <button
          type="button"
          class="rounded bg-accent px-3 py-1 text-xs text-panel disabled:opacity-40"
          disabled={!canSave}
          data-testid="schedule-save"
          onclick={() => {
            if (!recipe || !canSave) return;
            onsave({ id: schedule?.id ?? crypto.randomUUID(), recipeId: recipe.id, cron: cron.trim(), mode, elevation, servers: ask?.serverIds ?? [], enabled, offWhy: null });
          }}
        >
          {t("common.save")}
        </button>
      </div>
    </div>
  {/if}
</Modal>
