<script lang="ts">
  import type { ProjectKind } from "../scenarios/project";
  // One session tool panel inside a dock (v1.1): files / git / Docker / k8s / AI.
  // The dock (Dock.svelte) owns the chrome and decides which panel is on screen;
  // this component only picks the panel for an id and wires it to the session.
  // The content panels are rendered embedded (content-only).
  //
  // A panel never learns which dock it is in. Left, right or bottom, it gets the
  // same props and adapts to the space it actually has (container queries) — a
  // second "horizontal" copy of each panel is exactly what this avoids
  // (`docklayout.guard`).
  import type { PanelId } from "./docklayout";
  import SftpPanel from "../files/SftpPanel.svelte";
  import LocalFilePanel from "../files/LocalFilePanel.svelte";
  import AiChat from "../ai/AiChat.svelte";
  import GitPanel from "../git/GitPanel.svelte";
  import DockerPanel from "../docker/DockerPanel.svelte";
  import type { DockerContainer, DockerFacts } from "../docker/docker";
  import K8sPanel from "../k8s/K8sPanel.svelte";
  import CiPanel from "../ci/CiPanel.svelte";
  import FwdPanel from "../fwd/FwdPanel.svelte";
  import type { Repo } from "../ci/forge";
  import type { CiRun } from "../ci/ciparse";
  import type { RawContext } from "../ai/aicontext";
  import type { PromptVars } from "../ai/aicore";
  import type { AiExecMode } from "../ai/ai";
  import type { DockConnection } from "../stores/tabs.svelte";
  import type { AttachTarget } from "../tabs/tabattach";
  import type { SftpGroup } from "../files/groupupload";
  import type { ProjectCommand } from "../files/projectactions";
  import { peekDockState } from "../stores/dockstate.svelte";

  let {
    id,
    visible,
    kind,
    sessionId,
    chatPromptId = null,
    serverExecMode = null,
    connection = "offline",
    terminalCwd = null,
    followTerminal = false,
    onToggleFollowTerminal,
    onEnablePathSync,
    onOpenFile,
    onOpenLocalFile,
    onPipelines,
    onProject,
    projectPinned,
    onPinProject,
    onOpenGitDiff,
    onIgnoreGitignore,
    onSftpNavigate,
    onOpenContainerShell,
    onAddDatabase,
    onAskAi,
    onOpenAt,
    onOpenRunSchema,
    onOpenPipeline,
    onOpenLog,
    onTypeInTerminal,
    getAiContext,
    aiSelectionLines = 0,
    aiRecording = false,
    promptVars = {},
    aiProd = false,
    aiNoAi = false,
    fwdServerId = null,
    fwdSshTarget = "",
    sftpGroup = null,
    onProjectCommand,
    onOpenPanel,
  }: {
    /** Which session panel to render (the server tree is not one of them). */
    id: Exclude<PanelId, "servers">;
    /** On screen right now: the dock is open on this panel and the session is live.
     *  A hidden panel stays mounted but must not poll (`dockpanels.guard`). */
    visible: boolean;
    kind: "ssh" | "local";
    sessionId: string;
    /** The active server's chosen chat prompt id (server-scoped AI persona). */
    chatPromptId?: string | null;
    /** Per-server execution-mode override, or null to use the global setting. */
    serverExecMode?: AiExecMode | null;
    /** State of the tab's session (`dockConnection`): the panels only run while
     *  it is connected. */
    connection?: DockConnection;
    /** Terminal cwd (OSC 7 / OS poll) — the file panel follows it when on, git when off. */
    terminalCwd?: string | null;
    /** Whether the file panel should follow the terminal's cwd (per-tab toggle). */
    followTerminal?: boolean;
    onToggleFollowTerminal?: () => void;
    /** Git's and CI's "No path": shell cwd reporting without two-way following. */
    onEnablePathSync?: () => void;
    onOpenFile?: (path: string, name: string, gotoLine?: number) => void;
    onOpenLocalFile?: (path: string) => void;
    /** "Pipeline schema" in the file panel (ADR 0068). */
    onPipelines?: (targets: { path: string; isDir: boolean }[]) => void;
    /** The folder is an Ansible or Terraform project (ADR 0071). */
    onProject?: (kind: ProjectKind, root: string, action: "open" | "check" | "run" | "plan") => void;
    projectPinned?: (kind: ProjectKind, root: string) => boolean;
    onPinProject?: (kind: ProjectKind, root: string) => void;
    /** Open a git-changed file as an editable inline diff (absolute path + HEAD base). */
    onOpenGitDiff?: (absPath: string, gitBase: string) => void;
    /** Append a pattern to the repo's `.gitignore` (absolute path + pattern). */
    onIgnoreGitignore?: (gitignorePath: string, pattern: string) => void;
    /** User navigated in the SFTP panel → cd the terminal too (two-way OSC 7). */
    onSftpNavigate?: (path: string) => void;
    /** Docker panel → open a real terminal tab running an `exec` shell command. */
    onOpenContainerShell?: (argv: string[], target?: AttachTarget) => void;
    onAddDatabase?: (container: DockerContainer, facts: DockerFacts | undefined) => void;
    /** Hand a container/pod's state + logs, or a failed CI job, to the AI assistant (Phase 41, ADR 0069). */
    onAskAi?: (context: string, kind: "container" | "pod" | "ci") => void;
    /** CI: a file of the repository at a line. */
    onOpenAt?: (path: string, line: number) => void;
    /** CI: a workflow file on its schema, showing a run. */
    onOpenRunSchema?: (path: string, repo: Repo, run: CiRun) => void;
    /** CI: a pipeline file on its schema — as it is, its event played, or on its start form (ADR 0070). */
    onOpenPipeline?: (path: string, ask: "play" | "start" | null) => void;
    /** CI: a job's whole log as a document to read. */
    onOpenLog?: (name: string, text: string) => void;
    /** CI: the CLI's sign-in, typed into this tab's terminal. */
    onTypeInTerminal?: (argv: string[]) => void;
    /** Reads live session context for the AI tab (selection/buffer/recording/metadata). */
    getAiContext?: () => Promise<RawContext> | RawContext;
    /** Lines selected in this session's terminal (0 = none) — for the AI caption. */
    aiSelectionLines?: number;
    /** This session is being recorded — the AI recording tier has something to add. */
    aiRecording?: boolean;
    /** Values for `{os}`/`{host}`/… placeholders in the user's AI prompt (Phase 41). */
    promptVars?: PromptVars;
    /** The active server is prod-flagged — bars AI auto-execution (17.4). */
    aiProd?: boolean;
    /** The active server is `noAi`-flagged — blocks AI context + execution (17.7). */
    aiNoAi?: boolean;
    /** The active server's profile id — where the forwarding panel's edits land. */
    fwdServerId?: string | null;
    /** `user@host` of the active server — the forwarding editor's ssh line. */
    fwdSshTarget?: string;
    /** Synchronous input is on for this session: the file panel uploads to the group (ADR 0064). */
    sftpGroup?: SftpGroup | null;
    /** The file panel's project strip: a command typed into this tab's terminal, in `root` (ADR 0077). */
    onProjectCommand?: (root: string, cmd: ProjectCommand, label: string) => void;
    /** «Open in Docker / k8s» from the project strip. */
    onOpenPanel?: (panel: "docker" | "k8s") => void;
  } = $props();

  // The context the k8s panel works in, told to kubectl and helm from the strip.
  // Peeked, not `dockState`: that one creates the session's entry, a state write
  // Svelte refuses inside `$derived` — and the first panel of a restored tab
  // reads this before anything has created it.
  const kubeContext = $derived(peekDockState(sessionId)?.k8sScope?.context ?? null);

  const sessionReady = $derived(connection === "connected");
</script>

{#if id === "files"}
  {#if kind === "ssh"}
    <SftpPanel
      embedded
      {sessionId}
      {sessionReady}
      {terminalCwd}
      {followTerminal}
      {visible}
      prod={aiProd}
      group={sftpGroup}
      {onToggleFollowTerminal}
      {onOpenFile}
      {onPipelines}
      {onProject}
      {projectPinned}
      {onPinProject}
      {kubeContext}
      {onProjectCommand}
      {onOpenPanel}
      onUserNavigate={onSftpNavigate}
    />
  {:else}
    <LocalFilePanel
      embedded
      {sessionId}
      {terminalCwd}
      {followTerminal}
      {visible}
      {onToggleFollowTerminal}
      onOpenFile={onOpenLocalFile}
      {onPipelines}
      {onProject}
      {projectPinned}
      {onPinProject}
      {kubeContext}
      {onProjectCommand}
      {onOpenPanel}
      onUserNavigate={onSftpNavigate}
    />
  {/if}
{:else if id === "git"}
  <GitPanel
    {sessionId}
    {terminalCwd}
    {followTerminal}
    {visible}
    {onToggleFollowTerminal}
    {onEnablePathSync}
    onOpenDiff={onOpenGitDiff}
    onIgnore={onIgnoreGitignore}
    prod={aiProd}
    {sessionReady}
  />
{:else if id === "docker"}
  <DockerPanel
    {sessionId}
    prod={aiProd}
    {visible}
    {sessionReady}
    onOpenShell={onOpenContainerShell}
    {onAddDatabase}
    onAsk={onAskAi ? (ctx) => onAskAi(ctx, "container") : undefined}
  />
{:else if id === "k8s"}
  <K8sPanel
    {sessionId}
    prod={aiProd}
    {visible}
    {sessionReady}
    onOpenShell={onOpenContainerShell}
    onAsk={onAskAi ? (ctx) => onAskAi(ctx, "pod") : undefined}
  />
{:else if id === "ci"}
  <CiPanel
    {sessionId}
    {visible}
    {sessionReady}
    prod={aiProd}
    {terminalCwd}
    {followTerminal}
    onEnablePathSync={onEnablePathSync}
    onAsk={onAskAi ? (ctx) => onAskAi(ctx, "ci") : undefined}
    onOpenFile={onOpenAt}
    onOpenSchema={onOpenRunSchema}
    {onOpenLog}
    {onTypeInTerminal}
    local={kind === "local"}
    {onOpenPipeline}
    {onPipelines}
  />
{:else if id === "ai"}
  <AiChat
    getContext={getAiContext}
    {sessionId}
    {chatPromptId}
    {serverExecMode}
    prod={aiProd}
    noAi={aiNoAi}
    isLocal={kind === "local"}
    {promptVars}
    selectionLines={aiSelectionLines}
    hasRecording={aiRecording}
  />
{:else if id === "fwd"}
  <FwdPanel {sessionId} {visible} {sessionReady} ssh={kind === "ssh"} serverId={fwdServerId} sshTarget={fwdSshTarget} />
{/if}
