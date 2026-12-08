import { describe, expect, it } from "vitest";
import { collectCompletionProjectContext, formatCompletionProjectContext, localProjectPathSuffix, localProjectTargetSuffix, projectFilesMatchShell, type ProjectFiles } from "./completioncontext";

const files: ProjectFiles = {
  list: async () => [
    { name: "compose.yaml", isDir: false }, { name: "docker-compose.yml", isDir: false },
    { name: "package.json", isDir: false }, { name: "Dockerfile", isDir: false },
    { name: "Dockerfile.dev", isDir: false }, { name: ".env", isDir: false },
    { name: "secret.pem", isDir: false }, { name: "docs", isDir: true },
  ],
  read: async (path) => path.endsWith("package.json")
    ? JSON.stringify({ scripts: { build: "vite build", test: "vitest" }, private: "do not send" })
    : "services:\n  web:\n    image: nginx\n  db:\n    password: secret\n",
};

describe("collectCompletionProjectContext", () => {
  it("uses the preferred Compose file and sends service names, not values", async () => {
    const context = await collectCompletionProjectContext("/repo", "docker compose logs w", files);
    expect(context?.markers).toContain("compose.yaml");
    expect(context?.services).toEqual(["web", "db"]);
    expect(formatCompletionProjectContext(context!)).not.toContain("nginx");
    expect(formatCompletionProjectContext(context!)).not.toContain("password: secret");
  });

  it("sends script keys and bounded matching paths only for relevant commands", async () => {
    const scripts = await collectCompletionProjectContext("/repo", "pnpm run b", files);
    expect(scripts?.scripts).toEqual(["build", "test"]);
    expect(formatCompletionProjectContext(scripts!)).not.toContain("vite build");
    const paths = await collectCompletionProjectContext("/repo", "cat Dock", files);
    expect(paths?.paths).toEqual(["Dockerfile", "Dockerfile.dev"]);
    expect(paths?.paths).not.toContain(".env");
  });

  it("omits context when listing is unavailable", async () => {
    expect(await collectCompletionProjectContext("/repo", "cat f", {
      ...files, list: async () => { throw new Error("offline"); },
    })).toBeNull();
  });

  it("does not read or suggest a manifest reached through a symlink", async () => {
    let reads = 0;
    const context = await collectCompletionProjectContext("/repo", "pnpm run b", {
      list: async () => [{ name: "package.json", isDir: false, isSymlink: true }],
      read: async () => { reads++; return JSON.stringify({ scripts: { build: "vite build" } }); },
    });
    expect(context?.markers).toEqual([]);
    expect(context?.scripts).toEqual([]);
    expect(reads).toBe(0);
  });

  it("rejects elevated or unknown SFTP identities", () => {
    expect(projectFilesMatchShell({ files: "root", shell: "alice" })).toBe(false);
    expect(projectFilesMatchShell({ files: "alice", shell: null })).toBe(false);
    expect(projectFilesMatchShell({ files: "alice", shell: "alice" })).toBe(true);
  });

  it("completes one unambiguous file locally", async () => {
    const context = await collectCompletionProjectContext("/repo", "cat Dockerfile.d", files);
    expect(localProjectPathSuffix("cat Dockerfile.d", context)).toBe("ev");
    expect(localProjectPathSuffix("cat Dock", await collectCompletionProjectContext("/repo", "cat Dock", files))).toBeNull();
  });

  it("completes an unambiguous service or package script locally", async () => {
    const compose = await collectCompletionProjectContext("/repo", "docker compose logs w", files);
    expect(localProjectTargetSuffix("docker compose logs w", compose)).toBe("eb");
    const scripts = await collectCompletionProjectContext("/repo", "pnpm run b", files);
    expect(localProjectTargetSuffix("pnpm run b", scripts)).toBe("uild");
  });
});
