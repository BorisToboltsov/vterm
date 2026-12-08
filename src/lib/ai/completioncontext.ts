// Bounded project facts for opt-in inline completion. File contents stay local:
// only marker names and selected manifest keys can enter the model request.
import { joinPath } from "../files/fspath";
import { loadYaml, parseYaml } from "../pipeline/yamldoc";
import { redactSecrets } from "./redact";

export interface ProjectEntry { name: string; isDir: boolean; isSymlink?: boolean }
export interface CompletionProjectContext {
  cwd: string;
  markers: string[];
  services: string[];
  scripts: string[];
  paths: string[];
}

export interface ProjectFiles {
  list: (dir: string) => Promise<ProjectEntry[]>;
  read: (path: string, maxBytes: number) => Promise<string>;
}

const MARKERS = new Set([
  "compose.yaml", "compose.yml", "docker-compose.yaml", "docker-compose.yml",
  "Dockerfile", "package.json", "pnpm-lock.yaml", "yarn.lock", "package-lock.json",
  "Cargo.toml", "pyproject.toml", "go.mod", "Makefile", "justfile", ".git",
]);
const COMPOSE_ORDER = ["compose.yaml", "compose.yml", "docker-compose.yaml", "docker-compose.yml"];
const MAX_NAMES = 30;
const MAX_MANIFEST_BYTES = 32_768;

/** An elevated SFTP panel must never supply facts for an ordinary shell. */
export function projectFilesMatchShell(report: { files: string | null; shell: string | null }): boolean {
  return !!report.shell && report.files === report.shell;
}

function safeName(name: string): boolean {
  return name.length > 0 && name.length <= 80 && /^[\p{L}\p{N}._-]+$/u.test(name) &&
    !/(?:^\.env|secret|password|credential|token|private.?key|\.pem$)/i.test(name) &&
    redactSecrets(name).count === 0;
}

function namesFromObject(value: unknown): string[] {
  if (!value || typeof value !== "object" || Array.isArray(value)) return [];
  return Object.keys(value).filter(safeName).slice(0, MAX_NAMES);
}

function pathPrefix(line: string): string | null {
  const command = line.trimStart().split(/\s+/, 1)[0];
  if (!["cat", "ls", "cd", "cp", "mv", "rm", "touch", "vim", "nano", "open", "less"].includes(command)) return null;
  const token = line.split(/\s+/).at(-1) ?? "";
  if (!token || token.startsWith("-") || token.includes("/") && !token.startsWith("./")) return null;
  return token.startsWith("./") ? token.slice(2) : token;
}

/** Read the current directory only; failures omit context instead of delaying completion. */
export async function collectCompletionProjectContext(
  cwd: string,
  line: string,
  files: ProjectFiles,
): Promise<CompletionProjectContext | null> {
  if (!cwd || cwd.length > 1024 || /[\x00-\x1f\x7f]/.test(cwd) ||
    !(cwd.startsWith("/") || /^[A-Za-z]:[\\/]/.test(cwd) || cwd.startsWith("\\\\"))) return null;
  let entries: ProjectEntry[];
  try { entries = await files.list(cwd); } catch { return null; }
  const names = new Set(entries.filter((entry) => !entry.isSymlink).map((entry) => entry.name));
  const markers = [...MARKERS].filter((name) => names.has(name));
  const context: CompletionProjectContext = { cwd, markers, services: [], scripts: [], paths: [] };

  if (/^\s*docker(?:-compose|\s+compose)\b/.test(line)) {
    const compose = COMPOSE_ORDER.find((name) => names.has(name));
    if (compose) {
      try {
        const doc = parseYaml(await loadYaml(), await files.read(joinPath(cwd, compose), MAX_MANIFEST_BYTES));
        context.services = doc.keys(["services"]).filter(safeName).slice(0, MAX_NAMES);
      } catch { context.services = []; }
    }
  }
  if (/^\s*(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?/.test(line) && names.has("package.json")) {
    try {
      const doc = JSON.parse(await files.read(joinPath(cwd, "package.json"), MAX_MANIFEST_BYTES)) as Record<string, unknown>;
      context.scripts = namesFromObject(doc?.scripts);
    } catch { context.scripts = []; }
  }
  const prefix = pathPrefix(line);
  if (prefix !== null) {
    context.paths = entries.filter((entry) => !entry.isSymlink && safeName(entry.name) && entry.name.startsWith(prefix))
      .slice(0, MAX_NAMES).map((entry) => entry.name + (entry.isDir ? "/" : ""));
  }
  return context;
}

export function formatCompletionProjectContext(context: CompletionProjectContext): string {
  return [
    `Current directory: ${JSON.stringify(redactSecrets(context.cwd).text)}`,
    `Project markers: ${JSON.stringify(context.markers)}`,
    `Compose services: ${JSON.stringify(context.services)}`,
    `Package scripts: ${JSON.stringify(context.scripts)}`,
    `Matching paths: ${JSON.stringify(context.paths)}`,
  ].join("\n");
}

/** An unambiguous simple path needs no model guess or shell quoting. */
export function localProjectPathSuffix(line: string, context: CompletionProjectContext | null): string | null {
  if (!context || context.paths.length !== 1) return null;
  const prefix = pathPrefix(line);
  const name = context.paths[0];
  if (prefix === null || !/^[\p{L}\p{N}._/-]+$/u.test(name) || !name.startsWith(prefix)) return null;
  return name.length > prefix.length ? name.slice(prefix.length) : null;
}

/** Use manifest names directly when exactly one target matches the typed prefix. */
export function localProjectTargetSuffix(line: string, context: CompletionProjectContext | null): string | null {
  if (!context) return null;
  const compose = /^\s*docker(?:-compose|\s+compose)\s+(?:logs|up|restart|start|stop|exec|run|build|pull)\s+(\S*)$/.exec(line);
  const script = /^\s*(?:npm|pnpm|yarn|bun)\s+run\s+(\S*)$/.exec(line);
  const prefix = compose?.[1] ?? script?.[1];
  if (prefix === undefined) return null;
  const candidates = compose ? context.services : context.scripts;
  const matching = candidates.filter((name) => name.startsWith(prefix));
  return matching.length === 1 && matching[0].length > prefix.length
    ? matching[0].slice(prefix.length) : null;
}
