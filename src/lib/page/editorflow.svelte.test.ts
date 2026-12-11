import { flushSync } from "svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => {
  class Denied extends Error {}
  class Changed extends Error {}
  return {
    Denied,
    Changed,
    sftpReadText: vi.fn(),
    readLocalText: vi.fn(),
    sftpWriteText: vi.fn(),
    writeLocalText: vi.fn(),
    sftpWriteAccess: vi.fn(async () => "writable"),
    sudoCheck: vi.fn(async () => ({ via: "typed", rememberFailed: false })),
    sudoRoute: vi.fn(async () => ({ kind: "password", tried: "nothing" }) as unknown),
    nginxConfigFiles: vi.fn(async () => [] as string[]),
    pickSavePath: vi.fn(async () => null as string | null),
    saveEditorCopy: vi.fn(async () => {}),
    annotateRecording: vi.fn(async () => {}),
    isPermissionError: (e: unknown) => e instanceof Denied,
    isFileChangedError: (e: unknown) => e instanceof Changed,
    isBackupFailedError: () => false,
  };
});
vi.mock("../api", () => api);
const toasts = vi.hoisted(() => ({ notifyError: vi.fn(), notifyInfo: vi.fn(), notifySuccess: vi.fn() }));
vi.mock("../stores/toasts.svelte", () => toasts);
const scenarios = vi.hoisted(() => ({ libraryFileSaved: vi.fn(async () => {}) }));
vi.mock("../stores/scenarios.svelte", () => scenarios);

import { createEditorFlow, type EditorFlow } from "./editorflow.svelte";
import { settings } from "../settings/settings.svelte";
import { findEditorByPath, getWorkspace, removeWorkspace, setEditorContent } from "../stores/workspaces.svelte";
import { panes } from "../layout/splitlayout";
import type { Tab } from "../stores/tabs.svelte";
import type { ServerProfile, TextFile } from "../types";

const SID = "s1";
const file = (content: string, over: Partial<TextFile> = {}): TextFile =>
  ({ content, eol: "lf", size: content.length, mode: 0o644, mtime: 1, sha256: `sha-${content}`, encoding: "utf-8", readOnly: false, ...over }) as TextFile;

/** Let the promises the flow started settle. */
const settled = () => new Promise((r) => setTimeout(r, 0));

function harness(kind: "ssh" | "local" = "ssh", prod = false) {
  let flow!: EditorFlow;
  const server = { id: "srv", alias: "web", username: "deploy", prod, tags: [] } as unknown as ServerProfile;
  const cleanup = $effect.root(() => {
    flow = createEditorFlow({
      findTab: (id) => (id === SID ? ({ sessionId: SID, kind } as Tab) : null),
      serverOf: (id) => (id === SID ? server : null),
    });
  });
  flushSync();
  return { flow, cleanup };
}

const doc = (path: string) => findEditorByPath(SID, path);

/** A session with `/etc/app.conf` open, holding `content`. */
async function opened(content = "a") {
  api.sftpReadText.mockResolvedValueOnce(file(content));
  const h = harness();
  await h.flow.openFile(SID, "/etc/app.conf", "app.conf");
  await settled();
  return h;
}

const diffBefore = settings.editor.diffBeforeSave;
beforeEach(() => {
  vi.clearAllMocks();
  removeWorkspace(SID);
  settings.editor.diffBeforeSave = false;
  api.sftpReadText.mockImplementation(async () => file("listen 80;"));
  api.sftpWriteText.mockImplementation(async () => ({ sha256: "sha-new", size: 1, mtime: 2 }));
});
afterEach(() => {
  settings.editor.diffBeforeSave = diffBefore;
  removeWorkspace(SID);
});

describe("editor flow: pipelines (ADR 0068)", () => {
  it("opens one pipeline file on its schema, and turns an open one to it", async () => {
    const { flow, cleanup } = harness();
    flow.openPipelines(SID, "sftp", [{ path: "/r/.gitlab-ci.yml", isDir: false }]);
    await settled();
    expect(doc("/r/.gitlab-ci.yml")).toMatchObject({ startView: "schema", loading: false });
    flow.openPipelines(SID, "sftp", [{ path: "/r/.gitlab-ci.yml", isDir: false }]);
    await settled();
    expect(doc("/r/.gitlab-ci.yml")?.viewSeq).toBe(1);
    expect(getWorkspace(SID).editors).toHaveLength(1);
    cleanup();
  });

  it("opens a local pipeline file through the local read", async () => {
    api.readLocalText.mockImplementation(async () => file("on: push"));
    const { flow, cleanup } = harness("local");
    flow.openPipelines(SID, "local", [{ path: "/r/.github/workflows/ci.yml", isDir: false }]);
    await settled();
    expect(api.readLocalText).toHaveBeenCalled();
    expect(doc("/r/.github/workflows/ci.yml")?.startView).toBe("schema");
    cleanup();
  });

  it("opens a folder or several files on the map of their pipelines", () => {
    const { flow, cleanup } = harness();
    flow.openPipelines(SID, "sftp", [{ path: "/r/.github/workflows", isDir: true }]);
    flow.openPipelines(SID, "sftp", [
      { path: "/r/.github/workflows/a.yml", isDir: false },
      { path: "/r/.github/workflows/b.yml", isDir: false },
    ]);
    flow.openPipelines(SID, "sftp", []);
    const views = getWorkspace(SID).editors.filter((e) => e.pipelines);
    expect(views.map((v) => v.name)).toEqual(["Pipelines · workflows", "Pipelines · workflows"]);
    expect(views[1].pipelines?.targets).toHaveLength(2);
    expect(api.sftpReadText).not.toHaveBeenCalled();
    cleanup();
  });
});

describe("editor flow: opening", () => {
  it("reads first, opens the file filled, and asks ahead of editing whether a save will land", async () => {
    api.sftpWriteAccess.mockResolvedValueOnce("restricted");
    const { flow, cleanup } = harness();
    await flow.openFile(SID, "/etc/app.conf", "app.conf", { gotoLine: 7 });
    await settled();
    expect(doc("/etc/app.conf")).toMatchObject({ content: "listen 80;", loading: false, gotoLine: 7, writeAccess: "restricted" });
    expect(api.sftpWriteAccess).toHaveBeenCalledWith(SID, "/etc/app.conf");
    cleanup();
  });

  it("a file it cannot read as the user is offered as root, not opened half-way", async () => {
    api.sftpReadText.mockRejectedValueOnce(new api.Denied("permission denied"));
    const { flow, cleanup } = harness();
    await flow.openFile(SID, "/etc/shadow", "shadow", { gotoLine: 3, gotoColumn: 9 });
    await settled();
    expect(doc("/etc/shadow")).toBeNull();
    expect(flow.sudo).toMatchObject({ kind: "open", sid: SID, path: "/etc/shadow", gotoLine: 3, gotoColumn: 9, mode: "type" });
    flow.sudoPassword = "pw";
    await flow.confirmSudo();
    await settled();
    // The typed password goes to the check once — remembered by default — and
    // the read as root takes the session's, never a password of its own.
    expect(api.sudoCheck).toHaveBeenCalledWith(SID, "pw", true);
    expect(api.sftpReadText).toHaveBeenLastCalledWith(SID, "/etc/shadow", expect.any(Number), true);
    expect(doc("/etc/shadow")).toMatchObject({ sudo: true, gotoLine: 3, gotoColumn: 9 });
    expect(Object.keys(doc("/etc/shadow")!)).not.toContain("sudoPassword");
    // Opened as root: no probe of the user's own access.
    expect(api.sftpWriteAccess).not.toHaveBeenCalled();
    expect(flow.sudoPassword).toBe("");
    cleanup();
  });

  it("with sudo that needs no typing, a file it cannot read opens as root at once", async () => {
    api.sftpReadText.mockRejectedValueOnce(new api.Denied("permission denied"));
    api.sudoRoute.mockResolvedValueOnce({ kind: "saved", from: "saved" });
    api.sudoCheck.mockResolvedValueOnce({ via: "saved", rememberFailed: false });
    const { flow, cleanup } = harness();
    await flow.openFile(SID, "/etc/shadow", "shadow");
    await settled();
    expect(flow.sudo).toBeNull();
    expect(api.sudoCheck).toHaveBeenCalledWith(SID, null, false);
    expect(doc("/etc/shadow")).toMatchObject({ sudo: true });
    cleanup();
  });

  it("on prod the same takes one explicit yes, naming whose password goes", async () => {
    api.sftpReadText.mockRejectedValueOnce(new api.Denied("permission denied"));
    api.sudoRoute.mockResolvedValueOnce({ kind: "saved", from: "login" });
    const { flow, cleanup } = harness("ssh", true);
    await flow.openFile(SID, "/etc/shadow", "shadow");
    await settled();
    expect(flow.sudo).toMatchObject({ kind: "open", mode: "confirm", source: "login" });
    expect(flow.sudoWho(SID)).toEqual({ who: "deploy@web", prod: true });
    expect(api.sudoCheck).not.toHaveBeenCalled();
    await flow.confirmSudo();
    await settled();
    expect(api.sudoCheck).toHaveBeenCalledWith(SID, null, false);
    expect(doc("/etc/shadow")).toMatchObject({ sudo: true });
    cleanup();
  });

  it("a file the user cannot write learns at once what saving it will take", async () => {
    api.sftpWriteAccess.mockResolvedValueOnce("restricted");
    api.sudoRoute.mockResolvedValueOnce({ kind: "refused", why: "not-allowed", said: "Sorry, user deploy may not run sudo on web." });
    const { flow, cleanup } = harness();
    await flow.openFile(SID, "/etc/app.conf", "app.conf");
    await settled();
    expect(doc("/etc/app.conf")?.sudoRoute).toEqual({ kind: "refused", why: "not-allowed", said: "Sorry, user deploy may not run sudo on web." });
    cleanup();
  });

  it("an open file is shown again on the line asked, not read twice", async () => {
    const { flow, cleanup } = harness();
    await flow.openFile(SID, "/etc/app.conf", "app.conf");
    await flow.openFile(SID, "/etc/app.conf", "app.conf", { gotoLine: 12, gotoColumn: 4 });
    expect(api.sftpReadText).toHaveBeenCalledTimes(1);
    expect(doc("/etc/app.conf")).toMatchObject({ gotoLine: 12, gotoColumn: 4 });
    cleanup();
  });

  it("a git diff opens over SFTP on a server and from disk on this computer", async () => {
    api.readLocalText.mockResolvedValue(file("x"));
    const ssh = harness("ssh");
    ssh.flow.openGitDiff(SID, "/srv/repo/a.ts", "HEAD-a");
    await settled();
    expect(doc("/srv/repo/a.ts")).toMatchObject({ source: "sftp", gitBase: "HEAD-a" });
    ssh.cleanup();
    removeWorkspace(SID);
    const local = harness("local");
    local.flow.openGitDiff(SID, "/Users/me/repo/b.ts", "HEAD-b");
    await settled();
    expect(doc("/Users/me/repo/b.ts")).toMatchObject({ source: "local", gitBase: "HEAD-b" });
    local.cleanup();
  });
});

describe("editor flow: saving", () => {
  it("writes against the hash it opened, and nothing when nothing changed", async () => {
    const { flow, cleanup } = await opened();
    flow.save(SID, doc("/etc/app.conf")!);
    expect(api.sftpWriteText).not.toHaveBeenCalled();
    setEditorContent(SID, doc("/etc/app.conf")!.id, "b");
    flow.save(SID, doc("/etc/app.conf")!);
    await settled();
    expect(api.sftpWriteText).toHaveBeenCalledWith(SID, "/etc/app.conf", "b", "lf", "sha-a", expect.objectContaining({ sudo: false }));
    expect(doc("/etc/app.conf")).toMatchObject({ baseContent: "b", baseSha256: "sha-new" });
    cleanup();
  });

  it("a refused save keeps the edits and marks the way out next to Save — no dialog of its own", async () => {
    api.sftpWriteText.mockRejectedValueOnce(new api.Denied("permission denied"));
    const { flow, cleanup } = await opened();
    setEditorContent(SID, doc("/etc/app.conf")!.id, "edited");
    flow.save(SID, doc("/etc/app.conf")!);
    await settled();
    expect(doc("/etc/app.conf")).toMatchObject({ content: "edited", saveIssue: "permission" });
    expect(flow.sudo).toBeNull();
    cleanup();
  });

  it("a local save that landed tells the library of its file — a save on a server, or one that did not land, does not", async () => {
    api.readLocalText.mockImplementation(async () => file("# vterm:\n#   name: A\n"));
    const local = harness("local");
    await local.flow.openLocal(SID, "/data/scripts/a.sh");
    await settled();
    api.writeLocalText.mockImplementation(async () => ({ sha256: "sha-new", size: 1, mtime: 2 }));
    setEditorContent(SID, doc("/data/scripts/a.sh")!.id, "# vterm:\n#   name: B\n");
    local.flow.save(SID, doc("/data/scripts/a.sh")!);
    await settled();
    expect(api.writeLocalText).toHaveBeenCalledWith("/data/scripts/a.sh", "# vterm:\n#   name: B\n", "lf", expect.any(String), "utf-8");
    expect(scenarios.libraryFileSaved).toHaveBeenCalledExactlyOnceWith("/data/scripts/a.sh");
    // A write that did not land — the file changed under it — tells nothing.
    scenarios.libraryFileSaved.mockClear();
    api.writeLocalText.mockRejectedValueOnce(new api.Changed("changed on disk"));
    setEditorContent(SID, doc("/data/scripts/a.sh")!.id, "# vterm:\n#   name: C\n");
    local.flow.save(SID, doc("/data/scripts/a.sh")!);
    await settled();
    expect(local.flow.conflict).not.toBeNull();
    expect(scenarios.libraryFileSaved).not.toHaveBeenCalled();
    // A file on a server is not this computer's: the library is not told.
    const remote = await opened();
    setEditorContent(SID, doc("/etc/app.conf")!.id, "b");
    remote.flow.save(SID, doc("/etc/app.conf")!);
    await settled();
    expect(api.sftpWriteText).toHaveBeenCalled();
    expect(scenarios.libraryFileSaved).not.toHaveBeenCalled();
    remote.cleanup();
    local.cleanup();
  });

  it("'save with sudo': a wrong password stays in the prompt, said there; a right one writes", async () => {
    const { flow, cleanup } = await opened();
    setEditorContent(SID, doc("/etc/app.conf")!.id, "edited");
    api.sudoCheck.mockRejectedValueOnce("sudo-rejected: sudo did not accept the password");
    flow.askSudo(SID, doc("/etc/app.conf")!, "save");
    await settled();
    flow.sudoPassword = "wrong";
    await flow.confirmSudo();
    expect(api.sftpWriteText).not.toHaveBeenCalled();
    expect(doc("/etc/app.conf")?.sudo).toBe(false);
    expect(flow.sudo).toMatchObject({ kind: "save", mode: "type", note: "sudo.wrongPassword" });
    expect(flow.sudoPassword).toBe("");
    expect(toasts.notifyError).not.toHaveBeenCalled();
    flow.sudoRemember = false;
    flow.sudoPassword = "right";
    await flow.confirmSudo();
    await settled();
    expect(api.sudoCheck).toHaveBeenLastCalledWith(SID, "right", false);
    expect(api.sftpWriteText).toHaveBeenCalledWith(SID, "/etc/app.conf", "edited", "lf", "sha-a", expect.objectContaining({ sudo: true }));
    expect(flow.sudo).toBeNull();
    cleanup();
  });

  it("no sudo rights, asked ahead of editing: said plainly — not «write access needed» again", async () => {
    const { flow, cleanup } = await opened();
    api.sudoCheck.mockRejectedValueOnce("sudo-refused: not-allowed: Sorry, user deploy may not run sudo on web.");
    api.sudoRoute.mockResolvedValueOnce({ kind: "ready", via: "none" });
    flow.askSudo(SID, doc("/etc/app.conf")!, "check");
    await settled();
    expect(doc("/etc/app.conf")?.sudoRoute).toMatchObject({ kind: "refused", why: "not-allowed" });
    expect(toasts.notifyError).toHaveBeenCalledWith(expect.stringContaining("No sudo rights"), expect.objectContaining({ source: "editor" }));
    expect(toasts.notifyError).toHaveBeenCalledWith(expect.stringContaining("may not run sudo"), expect.anything());
    expect(flow.sudo).toBeNull();
    cleanup();
  });

  it("the same on an edited file is said by Save, with the edits kept", async () => {
    const { flow, cleanup } = await opened();
    setEditorContent(SID, doc("/etc/app.conf")!.id, "edited");
    api.sudoRoute.mockResolvedValueOnce({ kind: "ready", via: "none" });
    api.sudoCheck.mockRejectedValueOnce("sudo-refused: not-allowed: Sorry, user deploy may not run sudo on web.");
    flow.askSudo(SID, doc("/etc/app.conf")!, "check");
    await settled();
    expect(doc("/etc/app.conf")).toMatchObject({ saveIssue: "sudo", content: "edited" });
    expect(toasts.notifyError).not.toHaveBeenCalled();
    cleanup();
  });

  it("a file sudo will not write is not offered a Save that cannot land", async () => {
    api.sftpWriteAccess.mockResolvedValueOnce("restricted");
    api.sudoRoute.mockResolvedValueOnce({ kind: "refused", why: "no-sudo", said: "" });
    const { flow, cleanup } = await opened();
    setEditorContent(SID, doc("/etc/app.conf")!.id, "edited");
    flow.save(SID, doc("/etc/app.conf")!);
    await settled();
    expect(api.sftpWriteText).not.toHaveBeenCalled();
    expect(doc("/etc/app.conf")?.saveIssue).toBe("sudo");
    cleanup();
  });

  it("Save of a file the user cannot write goes through sudo when sudo needs no typing", async () => {
    api.sftpWriteAccess.mockResolvedValueOnce("restricted");
    api.sudoRoute.mockResolvedValueOnce({ kind: "saved", from: "saved" });
    api.sudoCheck.mockResolvedValueOnce({ via: "saved", rememberFailed: false });
    const { flow, cleanup } = await opened();
    setEditorContent(SID, doc("/etc/app.conf")!.id, "edited");
    flow.save(SID, doc("/etc/app.conf")!);
    await settled();
    expect(api.sudoCheck).toHaveBeenCalledWith(SID, null, false);
    expect(api.sftpWriteText).toHaveBeenCalledWith(SID, "/etc/app.conf", "edited", "lf", "sha-a", expect.objectContaining({ sudo: true }));
    expect(doc("/etc/app.conf")).toMatchObject({ sudo: true, sudoRoute: { kind: "ready", via: "saved" } });
    cleanup();
  });

  it("a save as root whose password was changed meanwhile asks again, saying why", async () => {
    api.sftpReadText.mockResolvedValueOnce(file("a"));
    const { flow, cleanup } = harness();
    await flow.openFile(SID, "/etc/app.conf", "app.conf", { sudo: true });
    await settled();
    setEditorContent(SID, doc("/etc/app.conf")!.id, "edited");
    api.sftpWriteText.mockRejectedValueOnce("sudo-password: saved");
    flow.save(SID, doc("/etc/app.conf")!);
    await settled();
    expect(flow.sudo).toMatchObject({ kind: "save", mode: "type", note: "sudo.triedSaved" });
    expect(doc("/etc/app.conf")).toMatchObject({ content: "edited", saveIssue: "none" });
    cleanup();
  });

  it("a password sudo took but the keychain did not keep is said, and the save goes on", async () => {
    const { flow, cleanup } = await opened();
    setEditorContent(SID, doc("/etc/app.conf")!.id, "edited");
    api.sudoCheck.mockResolvedValueOnce({ via: "typed", rememberFailed: true });
    flow.askSudo(SID, doc("/etc/app.conf")!, "save");
    await settled();
    flow.sudoPassword = "pw";
    await flow.confirmSudo();
    await settled();
    expect(toasts.notifyInfo).toHaveBeenCalledWith(expect.stringContaining("keychain"), expect.anything());
    expect(api.sftpWriteText).toHaveBeenCalled();
    cleanup();
  });

  it("the diff before saving, when switched on, writes only once confirmed", async () => {
    settings.editor.diffBeforeSave = true;
    const { flow, cleanup } = await opened();
    setEditorContent(SID, doc("/etc/app.conf")!.id, "b");
    flow.save(SID, doc("/etc/app.conf")!);
    expect(flow.diffSave).toMatchObject({ sid: SID, base: "a", text: "b", draft: null });
    expect(api.sftpWriteText).not.toHaveBeenCalled();
    await flow.confirmDiffSave();
    expect(api.sftpWriteText).toHaveBeenCalledTimes(1);
    cleanup();
  });
});

describe("the diff before saving takes typing (ADR 0089)", () => {
  /** `/etc/app.conf` edited to "b", with the diff before saving open on it. */
  async function toReview() {
    settings.editor.diffBeforeSave = true;
    const h = await opened();
    setEditorContent(SID, doc("/etc/app.conf")!.id, "b");
    h.flow.save(SID, doc("/etc/app.conf")!);
    return h;
  }

  it("what the right pane says when it is confirmed is what gets written", async () => {
    const { flow, cleanup } = await toReview();
    flow.setDiffDraft("b\ntyped in the diff");
    expect(flow.diffSaveEmpty).toBe(false);
    await flow.confirmDiffSave();
    expect(api.sftpWriteText).toHaveBeenCalledTimes(1);
    expect(api.sftpWriteText).toHaveBeenLastCalledWith(
      SID, "/etc/app.conf", "b\ntyped in the diff", "lf", "sha-a", expect.objectContaining({ sudo: false }),
    );
    expect(doc("/etc/app.conf")).toMatchObject({ content: "b\ntyped in the diff", baseContent: "b\ntyped in the diff", baseSha256: "sha-new" });
    cleanup();
  });

  it("'Cancel' writes nothing — and what was typed is not lost: it is the editor's buffer now", async () => {
    const { flow, cleanup } = await toReview();
    flow.setDiffDraft("b\ntyped in the diff");
    flow.cancelDiffSave();
    expect(flow.diffSave).toBeNull();
    expect(api.sftpWriteText).not.toHaveBeenCalled();
    expect(doc("/etc/app.conf")).toMatchObject({ content: "b\ntyped in the diff", baseContent: "a" });
    // The next save offers that text.
    flow.save(SID, doc("/etc/app.conf")!);
    expect(flow.diffSave).toMatchObject({ base: "a", text: "b\ntyped in the diff", draft: null });
    cleanup();
  });

  it("brought back to the server's text, there is nothing to write: 'Save' only ends the review", async () => {
    const { flow, cleanup } = await toReview();
    expect(flow.diffSaveEmpty).toBe(false);
    flow.setDiffDraft("a");
    expect(flow.diffSaveEmpty).toBe(true);
    await flow.confirmDiffSave();
    expect(api.sftpWriteText).not.toHaveBeenCalled();
    expect(flow.diffSave).toBeNull();
    expect(doc("/etc/app.conf")).toMatchObject({ content: "a", baseContent: "a" });
    cleanup();
  });

  it("the same from 'save and close': the file is clean, and closes", async () => {
    settings.editor.diffBeforeSave = true;
    api.sftpReadText.mockResolvedValue(file("a"));
    const { flow, cleanup } = harness();
    await flow.openFile(SID, "/etc/x.conf", "x.conf");
    await settled();
    setEditorContent(SID, doc("/etc/x.conf")!.id, "b");
    flow.requestClose(SID, doc("/etc/x.conf")!);
    void flow.saveAndClose();
    expect(flow.diffSave).toMatchObject({ closeAfter: true, text: "b" });
    flow.setDiffDraft("a");
    await flow.confirmDiffSave();
    expect(api.sftpWriteText).not.toHaveBeenCalled();
    expect(doc("/etc/x.conf")).toBeNull();
    cleanup();
  });

  it("a write that fails keeps what was typed, and the file open", async () => {
    const { flow, cleanup } = await toReview();
    flow.setDiffDraft("b\ntyped in the diff");
    api.sftpWriteText.mockRejectedValueOnce(new Error("disk full"));
    await flow.confirmDiffSave();
    expect(doc("/etc/app.conf")).toMatchObject({ content: "b\ntyped in the diff", baseContent: "a" });
    expect(toasts.notifyError).toHaveBeenCalledWith("Error: disk full", expect.objectContaining({ source: "editor" }));
    cleanup();
  });
});

describe("the conflict diff takes typing (ADR 0089)", () => {
  /** `/etc/app.conf` edited to "mine" and refused: the server has "theirs". */
  async function conflicted() {
    const h = await opened();
    setEditorContent(SID, doc("/etc/app.conf")!.id, "mine");
    api.sftpWriteText.mockRejectedValueOnce(new api.Changed("file-changed"));
    api.sftpReadText.mockResolvedValueOnce(file("theirs"));
    h.flow.save(SID, doc("/etc/app.conf")!);
    await settled();
    return h;
  }

  it("a file changed on the server shows both versions; overwrite writes against the version shown", async () => {
    const { flow, cleanup } = await conflicted();
    expect(flow.conflict).toMatchObject({ sid: SID, base: "theirs", sha256: "sha-theirs", text: "mine", draft: null });
    expect(flow.conflictEmpty).toBe(false);
    flow.overwriteConflict();
    await settled();
    expect(api.sftpWriteText).toHaveBeenLastCalledWith(SID, "/etc/app.conf", "mine", "lf", "sha-theirs", expect.any(Object));
    expect(doc("/etc/app.conf")).toMatchObject({ baseContent: "mine", baseSha256: "sha-new" });
    cleanup();
  });

  it("what the right pane says is what overwrites", async () => {
    const { flow, cleanup } = await conflicted();
    flow.setConflictDraft("merged");
    expect(flow.conflictEmpty).toBe(false);
    flow.overwriteConflict();
    await settled();
    expect(api.sftpWriteText).toHaveBeenLastCalledWith(SID, "/etc/app.conf", "merged", "lf", "sha-theirs", expect.any(Object));
    expect(doc("/etc/app.conf")).toMatchObject({ content: "merged", baseContent: "merged" });
    cleanup();
  });

  it("changed once more before 'Overwrite': asked again, against the newer version — never written over unseen", async () => {
    const { flow, cleanup } = await conflicted();
    flow.setConflictDraft("merged");
    api.sftpWriteText.mockRejectedValueOnce(new api.Changed("file-changed"));
    api.sftpReadText.mockResolvedValueOnce(file("newest"));
    flow.overwriteConflict();
    await settled();
    expect(api.sftpWriteText).toHaveBeenLastCalledWith(SID, "/etc/app.conf", "merged", "lf", "sha-theirs", expect.any(Object));
    expect(flow.conflict).toMatchObject({ base: "newest", sha256: "sha-newest", text: "merged", draft: null });
    // What was typed is the editor's, whatever comes next.
    expect(doc("/etc/app.conf")?.content).toBe("merged");
    cleanup();
  });

  it("merged to the server's text: nothing is written, and the buffer stands on that version", async () => {
    const { flow, cleanup } = await conflicted();
    flow.setConflictDraft("theirs");
    expect(flow.conflictEmpty).toBe(true);
    flow.overwriteConflict();
    await settled();
    // Only the save that was refused.
    expect(api.sftpWriteText).toHaveBeenCalledTimes(1);
    expect(flow.conflict).toBeNull();
    expect(doc("/etc/app.conf")).toMatchObject({ content: "theirs", baseContent: "theirs", baseSha256: "sha-theirs" });
    // Nothing left to save: the next one has nothing to do.
    flow.save(SID, doc("/etc/app.conf")!);
    expect(api.sftpWriteText).toHaveBeenCalledTimes(1);
    cleanup();
  });

  it("'Cancel' leaves the file to the server — and what was typed in the editor", async () => {
    const { flow, cleanup } = await conflicted();
    flow.setConflictDraft("merged");
    flow.cancelConflict();
    expect(flow.conflict).toBeNull();
    expect(api.sftpWriteText).toHaveBeenCalledTimes(1);
    expect(doc("/etc/app.conf")).toMatchObject({ content: "merged", baseContent: "a" });
    cleanup();
  });

  it("'Cancel' on a buffer brought to the server's text leaves it clean, not a change waiting to conflict", async () => {
    const { flow, cleanup } = await conflicted();
    flow.setConflictDraft("theirs");
    flow.cancelConflict();
    expect(flow.conflict).toBeNull();
    expect(api.sftpWriteText).toHaveBeenCalledTimes(1);
    expect(doc("/etc/app.conf")).toMatchObject({ content: "theirs", baseContent: "theirs", baseSha256: "sha-theirs" });
    cleanup();
  });

  it("'Reopen from server' drops the edits and what was typed alike", async () => {
    const { flow, cleanup } = await conflicted();
    flow.setConflictDraft("merged");
    api.sftpReadText.mockResolvedValue(file("theirs"));
    flow.reopenConflict();
    await settled();
    expect(api.sftpWriteText).toHaveBeenCalledTimes(1);
    expect(doc("/etc/app.conf")).toMatchObject({ content: "theirs", baseContent: "theirs" });
    cleanup();
  });

  it("a session whose file waits in a diff is held: the tab may not leave the window meanwhile", async () => {
    settings.editor.diffBeforeSave = true;
    const { flow, cleanup } = await opened();
    expect(flow.holds(SID)).toBe(false);
    expect(flow.holds("other")).toBe(false);
    setEditorContent(SID, doc("/etc/app.conf")!.id, "b");
    flow.save(SID, doc("/etc/app.conf")!);
    expect(flow.holds(SID)).toBe(true);
    expect(flow.holds("other")).toBe(false);
    flow.cancelDiffSave();
    expect(flow.holds(SID)).toBe(false);
    // Saved without the diff ahead of it — and refused: the server moved on.
    settings.editor.diffBeforeSave = false;
    api.sftpWriteText.mockRejectedValueOnce(new api.Changed("file-changed"));
    api.sftpReadText.mockResolvedValueOnce(file("z"));
    flow.save(SID, doc("/etc/app.conf")!);
    await settled();
    expect(flow.conflict).not.toBeNull();
    expect(flow.holds(SID)).toBe(true);
    flow.cancelConflict();
    expect(flow.holds(SID)).toBe(false);
    cleanup();
  });
});

describe("editor flow: closing", () => {
  it("an unedited file closes at once; an edited one asks, and 'save' closes it only once written", async () => {
    api.sftpReadText.mockResolvedValue(file("a"));
    const { flow, cleanup } = harness();
    await flow.openFile(SID, "/etc/clean.conf", "clean.conf");
    await flow.openFile(SID, "/etc/dirty.conf", "dirty.conf");
    await settled();
    flow.requestClose(SID, doc("/etc/clean.conf")!);
    expect(doc("/etc/clean.conf")).toBeNull();
    setEditorContent(SID, doc("/etc/dirty.conf")!.id, "b");
    flow.requestClose(SID, doc("/etc/dirty.conf")!);
    expect(flow.closeAsk?.doc.path).toBe("/etc/dirty.conf");
    api.sftpWriteText.mockRejectedValueOnce(new Error("disk full"));
    await flow.saveAndClose();
    // The write failed: the file and its edits stay.
    expect(doc("/etc/dirty.conf")?.content).toBe("b");
    flow.requestClose(SID, doc("/etc/dirty.conf")!);
    await flow.saveAndClose();
    expect(doc("/etc/dirty.conf")).toBeNull();
    expect(getWorkspace(SID).editors).toEqual([]);
    cleanup();
  });

  it("'don't save' closes without writing", async () => {
    api.sftpReadText.mockResolvedValue(file("a"));
    const { flow, cleanup } = harness();
    await flow.openFile(SID, "/etc/x.conf", "x.conf");
    await settled();
    setEditorContent(SID, doc("/etc/x.conf")!.id, "b");
    flow.requestClose(SID, doc("/etc/x.conf")!);
    flow.discardAndClose();
    expect(doc("/etc/x.conf")).toBeNull();
    expect(api.sftpWriteText).not.toHaveBeenCalled();
    cleanup();
  });
});

describe("the first file beside the terminal (v1.35)", () => {
  const zones = () => panes(getWorkspace(SID).layout).length;
  function withRoom(room: boolean) {
    let flow!: EditorFlow;
    const cleanup = $effect.root(() => {
      flow = createEditorFlow({
        findTab: (id) => (id === SID ? ({ sessionId: SID, kind: "ssh" } as Tab) : null),
        roomBeside: () => room,
      });
    });
    flushSync();
    return { flow, cleanup };
  }
  const was = settings.editor.openBeside;
  afterEach(() => {
    settings.editor.openBeside = was;
  });

  it("opens in a zone of its own when the setting is on and the terminal has room", async () => {
    settings.editor.openBeside = true;
    const { flow, cleanup } = withRoom(true);
    await flow.openFile(SID, "/etc/app.conf", "app.conf");
    await settled();
    expect(zones()).toBe(2);
    cleanup();
  });

  it("covers the terminal without room, or with the setting off", async () => {
    settings.editor.openBeside = true;
    const tight = withRoom(false);
    await tight.flow.openFile(SID, "/etc/app.conf", "app.conf");
    await settled();
    expect(zones()).toBe(1);
    tight.cleanup();
    removeWorkspace(SID);
    settings.editor.openBeside = false;
    const off = withRoom(true);
    await off.flow.openFile(SID, "/etc/app.conf", "app.conf");
    await settled();
    expect(zones()).toBe(1);
    off.cleanup();
  });
});
