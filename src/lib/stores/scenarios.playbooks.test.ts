import { beforeEach, describe, expect, it, vi } from "vitest";
import { captureDiag } from "../api/diag";

// The playbooks of a project of the Scenarios list (ADR 0091): a found one
// from the library's scan, a pinned one of this computer read once, a pinned
// one on a server only through a session already open — and a place that
// could not be read is null, with a warn that names it and holds nothing of
// what it read.

const env = vi.hoisted(() => ({
  local: [] as { name: string; isDir: boolean }[],
  bySession: {} as Record<string, { name: string; isDir: boolean }[] | Error>,
}));

vi.mock("../api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api")>()),
  recipeSave: vi.fn(async (name: string) => `/data/scripts/${name}`),
  recipesScan: vi.fn(async () => ({
    dir: "/data/scripts",
    files: [{ path: "/data/scripts/mine.sh", dir: "/data/scripts", name: "mine.sh", text: "# vterm:\n#   name: Mine\n", modified: 0 }],
    folders: [
      { path: "/repo/iac", source: "/repo", entries: [{ name: "ansible.cfg", isDir: false }, { name: "site.yml", isDir: false }, { name: "vars", isDir: true }, { name: "run.sh", isDir: false }, { name: "other.yml", isDir: false }] },
    ],
    unreadable: [],
    skipped: 0,
  })),
  connectionFiles: vi.fn((sid: string | null) => ({
    list: async (root: string) => {
      if (sid === null) return env.local.map((e) => ({ ...e, path: e.name }));
      const at = env.bySession[`${sid}:${root}`];
      if (at instanceof Error) throw at;
      return (at ?? []).map((e) => ({ ...e, path: e.name }));
    },
    read: async () => "",
  })),
}));

import { settings } from "../settings/settings.svelte";
import { loadLibrary, loadProjectPlaybooks, projectPlaybooks } from "./scenarios.svelte";

beforeEach(() => {
  env.local = [{ name: "deploy.yml", isDir: false }];
  env.bySession = {};
  settings.scenarioSources = ["/repo"];
  settings.scenarioSeeded = {};
  settings.scenarioProjects = [
    { kind: "ansible", root: "/home/me/local", serverId: null },
    { kind: "ansible", root: "/srv/infra", serverId: "web-1" },
  ];
});

describe("the playbooks of a project of the list", () => {
  it("a found project's names come from the scan; a local pinned one is read; a server's needs an open session", async () => {
    await loadLibrary();
    const openSessionOf = vi.fn(() => null);
    await loadProjectPlaybooks(openSessionOf);
    const of = projectPlaybooks();
    expect(of["local:/repo/iac"]).toEqual(["other.yml", "site.yml"]);
    expect(of["local:/home/me/local"]).toEqual(["deploy.yml"]);
    // No session on web-1: the place is not reachable, and nothing was asked of it.
    expect(of["web-1:/srv/infra"]).toBeNull();
    expect(openSessionOf).toHaveBeenCalledWith("web-1");

    env.bySession["s-web-1:/srv/infra"] = [{ name: "main.yml", isDir: false }, { name: "z.yml", isDir: false }];
    await loadProjectPlaybooks(() => "s-web-1");
    expect(projectPlaybooks()["web-1:/srv/infra"]).toEqual(["main.yml", "z.yml"]);
  });

  it("a place that could not be read is null, and the warn names it without holding what it read", async () => {
    await loadLibrary();
    env.bySession["s-web-1:/srv/infra"] = new Error("boom with a secret inside");
    const heard = captureDiag();
    await loadProjectPlaybooks(() => "s-web-1");
    expect(projectPlaybooks()["web-1:/srv/infra"]).toBeNull();
    const event = heard.events().find((e) => e.text.includes("a project's playbooks were not listed"));
    heard.stop();
    expect(event?.level).toBe("warn");
    expect(event?.fields).toMatchObject({ root: "/srv/infra", server: "web-1" });
    expect(JSON.stringify(event?.fields)).not.toContain("secret");
  });
});
