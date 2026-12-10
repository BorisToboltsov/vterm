import { beforeEach, describe, expect, it, vi } from "vitest";

// Mock the Tauri bridge before importing the module under test.
const invoke = vi.fn();
const open = vi.fn();
const save = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...a: unknown[]) => invoke(...a) }));
vi.mock("@tauri-apps/plugin-dialog", () => ({
  open: (...a: unknown[]) => open(...a),
  save: (...a: unknown[]) => save(...a),
}));

import * as api from "./index";

beforeEach(() => {
  invoke.mockReset().mockResolvedValue(undefined);
  open.mockReset();
  save.mockReset();
});

describe("invoke wrappers pass the right command + args", () => {
  it("listServers", async () => {
    invoke.mockResolvedValue([]);
    await api.listServers();
    expect(invoke).toHaveBeenCalledWith("list_servers");
  });

  it("AI wrappers (Phase 17): aiChat / setAiKey / forgetAiKey", async () => {
    const req = {
      streamId: "s1",
      endpointId: "e1",
      provider: "openai" as const,
      baseUrl: "http://h/v1",
      model: "qwen",
      messages: [{ role: "user" as const, content: "hi" }],
    };
    await api.aiChat(req);
    expect(invoke).toHaveBeenCalledWith("ai_chat", { req });
    await api.setAiKey("e1", "sk-x");
    expect(invoke).toHaveBeenCalledWith("set_ai_key", { endpointId: "e1", key: "sk-x" });
    await api.forgetAiKey("e1");
    expect(invoke).toHaveBeenCalledWith("forget_ai_key", { endpointId: "e1" });
  });

  it("gitRun (Phase 29) passes session, cwd, args and timeout", async () => {
    invoke.mockResolvedValue({ stdout: "", stderr: "", exitCode: 0 });
    await api.gitRun("sess1", "/repo", ["status", "--porcelain=v2"]);
    expect(invoke).toHaveBeenCalledWith("git_run", {
      sessionId: "sess1",
      cwd: "/repo",
      args: ["status", "--porcelain=v2"],
      timeoutSecs: 30,
      mirror: false,
    });
    await api.gitRun("sess1", "/repo", ["commit", "-m", "x"], 120, true);
    expect(invoke).toHaveBeenLastCalledWith("git_run", {
      sessionId: "sess1",
      cwd: "/repo",
      args: ["commit", "-m", "x"],
      timeoutSecs: 120,
      mirror: true,
    });
  });

  it("addServer / updateServer / deleteServer", async () => {
    const profile = { alias: "a" } as never;
    await api.addServer(profile);
    expect(invoke).toHaveBeenCalledWith("add_server", { profile });
    await api.updateServer("id1", profile);
    expect(invoke).toHaveBeenCalledWith("update_server", { id: "id1", profile });
    await api.deleteServer("id1");
    expect(invoke).toHaveBeenCalledWith("delete_server", { id: "id1" });
    await api.setServerNotes("id1", "deploy notes");
    expect(invoke).toHaveBeenCalledWith("set_server_notes", { id: "id1", notes: "deploy notes" });
  });

  it("folder commands", async () => {
    await api.addFolder("Prod/EU");
    expect(invoke).toHaveBeenCalledWith("add_folder", { path: "Prod/EU" });
    await api.moveFolder("Prod/EU", null);
    expect(invoke).toHaveBeenCalledWith("move_folder", { path: "Prod/EU", newParent: null });
    await api.renameFolder("Prod", "Production");
    expect(invoke).toHaveBeenCalledWith("rename_folder", { path: "Prod", newName: "Production" });
    await api.setServerGroup("id1", "Prod");
    expect(invoke).toHaveBeenCalledWith("set_server_group", { id: "id1", group: "Prod" });
  });

  it("connectSession spreads the options object into flat args", async () => {
    await api.connectSession("sess", "srv", { id: "dep" }, "pw", true, 80, 24, {
      termType: "xterm-256color",
      connectTimeout: 10,
      keepaliveInterval: 15,
      hostKeyPolicy: "ask",
    });
    expect(invoke).toHaveBeenCalledWith("connect_session", {
      sessionId: "sess",
      serverId: "srv",
      login: { id: "dep" },
      secret: "pw",
      remember: true,
      cols: 80,
      rows: 24,
      termType: "xterm-256color",
      connectTimeout: 10,
      keepaliveInterval: 15,
      hostKeyPolicy: "ask",
    });
  });

  it("writeToTerminal converts the byte array", async () => {
    await api.writeToTerminal("sess", new Uint8Array([104, 105]));
    expect(invoke).toHaveBeenCalledWith("write_to_terminal", {
      sessionId: "sess",
      data: [104, 105],
    });
  });

  it("sftp commands", async () => {
    await api.sftpList("sess", "/tmp");
    expect(invoke).toHaveBeenCalledWith("sftp_list", { sessionId: "sess", path: "/tmp" });
    const spec = {
      id: "t1",
      src: { session: "sess", local: false, label: "web" },
      dst: { session: null, local: true, label: "" },
      items: [{ from: "/r", to: "/l", isDir: true, replace: true }],
      destDir: "/",
    };
    await api.transferStart(spec);
    expect(invoke).toHaveBeenCalledWith("transfer_start", { spec });
    await api.transferList();
    expect(invoke).toHaveBeenCalledWith("transfer_list");
    await api.localKinds(["/a", "/b"]);
    expect(invoke).toHaveBeenCalledWith("local_kinds", { paths: ["/a", "/b"] });
    const targets = [{ sessionId: "s", title: "web", local: false, prod: false }];
    await api.announceCopyTargets(targets);
    expect(invoke).toHaveBeenCalledWith("announce_copy_targets", { targets });
    await api.sftpCancel("t1");
    expect(invoke).toHaveBeenCalledWith("sftp_cancel", { transferId: "t1" });
  });

  it("sftp text editor commands", async () => {
    await api.sftpReadText("sess", "/etc/app.conf", 4194304);
    expect(invoke).toHaveBeenCalledWith("sftp_read_text", {
      sessionId: "sess",
      path: "/etc/app.conf",
      maxBytes: 4194304,
    });
    await api.sftpWriteText("sess", "/etc/app.conf", "data\n", "lf", "abc123");
    expect(invoke).toHaveBeenCalledWith("sftp_write_text", {
      sessionId: "sess",
      path: "/etc/app.conf",
      content: "data\n",
      eol: "lf",
      expectedSha256: "abc123",
    });
    await api.sftpWriteAccess("sess", "/etc/app.conf");
    expect(invoke).toHaveBeenCalledWith("sftp_write_access", {
      sessionId: "sess",
      path: "/etc/app.conf",
    });
    await api.sudoCheck("sess", "password", true);
    expect(invoke).toHaveBeenCalledWith("sudo_check", {
      sessionId: "sess",
      password: "password",
      remember: true,
    });
    await api.sudoRoute("sess");
    expect(invoke).toHaveBeenCalledWith("sudo_route", { sessionId: "sess" });
    await api.saveEditorCopy("/tmp/app.conf", "data\n", "crlf", "utf-8-bom");
    expect(invoke).toHaveBeenCalledWith("save_editor_copy", {
      path: "/tmp/app.conf",
      content: "data\n",
      eol: "crlf",
      encoding: "utf-8-bom",
    });
  });

  it("local file editor commands", async () => {
    await api.readLocalText("/home/me/notes.md", 2097152);
    expect(invoke).toHaveBeenCalledWith("read_local_text", {
      path: "/home/me/notes.md",
      maxBytes: 2097152,
    });
    await api.writeLocalText("/home/me/notes.md", "hi\n", "lf", "sha9");
    expect(invoke).toHaveBeenCalledWith("write_local_text", {
      path: "/home/me/notes.md",
      content: "hi\n",
      eol: "lf",
      expectedSha256: "sha9",
    });
    await api.takePendingOpens();
    expect(invoke).toHaveBeenCalledWith("take_pending_opens");
  });

  it("local filesystem browser commands", async () => {
    await api.localHome();
    expect(invoke).toHaveBeenCalledWith("local_home");
    await api.localList("/home/me");
    expect(invoke).toHaveBeenCalledWith("local_list", { path: "/home/me" });
    await api.localMkdir("/home/me/new");
    expect(invoke).toHaveBeenCalledWith("local_mkdir", { path: "/home/me/new" });
    await api.localCreateFile("/home/me/f.txt");
    expect(invoke).toHaveBeenCalledWith("local_create_file", { path: "/home/me/f.txt" });
    await api.localDelete("/home/me/old", true);
    expect(invoke).toHaveBeenCalledWith("local_delete", { path: "/home/me/old", isDir: true });
  });

  it("directory sync commands", async () => {
    invoke.mockResolvedValue([]);
    await api.sftpHashTree("sess", "/srv/app", [".git"], "c1:remote");
    expect(invoke).toHaveBeenCalledWith("sftp_hash_tree", {
      sessionId: "sess",
      path: "/srv/app",
      excludes: [".git"],
      cancelId: "c1:remote",
    });
    await api.localHashTree("/home/me/app", [".git"], "c1:local");
    expect(invoke).toHaveBeenCalledWith("local_hash_tree", {
      path: "/home/me/app",
      excludes: [".git"],
      cancelId: "c1:local",
    });
    const actions = [{ path: "a.txt", op: "upload" as const, reason: "new" as const }];
    await api.sftpSyncStart("sess", "run-1", "/home/me/app", "/srv/app", actions);
    expect(invoke).toHaveBeenCalledWith("sftp_sync_start", {
      sessionId: "sess",
      runId: "run-1",
      localRoot: "/home/me/app",
      remoteRoot: "/srv/app",
      actions,
    });
    invoke.mockResolvedValueOnce(null);
    expect(await api.syncRunOf("sess")).toBeNull();
    expect(invoke).toHaveBeenLastCalledWith("sync_run_of", { sessionId: "sess" });
    await api.sftpGrep("sess", "/srv", "TODO", true, false);
    // Without a limit: one page, which the backend reads from `null`.
    expect(invoke).toHaveBeenCalledWith("sftp_grep", {
      sessionId: "sess",
      dir: "/srv",
      query: "TODO",
      caseInsensitive: true,
      fixed: false,
      limit: null,
    });
    await api.sftpGrep("sess", "/srv", "TODO", true, false, 3000);
    expect(invoke).toHaveBeenCalledWith("sftp_grep", expect.objectContaining({ limit: 3000 }));
    await api.lintRemote("sess", "key: val\n", "yaml");
    expect(invoke).toHaveBeenCalledWith("lint_remote", {
      sessionId: "sess",
      content: "key: val\n",
      kind: "yaml",
    });
  });

  it("server tools commands", async () => {
    await api.serverToolsStatus("sess");
    expect(invoke).toHaveBeenCalledWith("server_tools_status", { sessionId: "sess" });
    await api.runToolInstall("sess", "sudo apt-get install -y shellcheck");
    expect(invoke).toHaveBeenCalledWith("run_tool_install", {
      sessionId: "sess",
      command: "sudo apt-get install -y shellcheck",
    });
  });

  it("sftpReadText/WriteText forward sudo + backup options, and never a password", async () => {
    await api.sftpReadText("s", "/etc/sudoers", 2048, true);
    expect(invoke).toHaveBeenCalledWith("sftp_read_text", {
      sessionId: "s",
      path: "/etc/sudoers",
      maxBytes: 2048,
      sudo: true,
    });
    await api.sftpWriteText("s", "/etc/hosts", "x\n", "lf", "sha", {
      sudo: true,
      backup: true,
    });
    expect(invoke).toHaveBeenCalledWith("sftp_write_text", {
      sessionId: "s",
      path: "/etc/hosts",
      content: "x\n",
      eol: "lf",
      expectedSha256: "sha",
      sudo: true,
      backup: true,
    });
  });
});

describe("isFileChangedError", () => {
  it("matches the backend marker, ignores unrelated errors", () => {
    expect(api.isFileChangedError("file-changed: file modified on server")).toBe(true);
    expect(api.isFileChangedError(new Error("file-changed: x"))).toBe(true);
    expect(api.isFileChangedError("auth-rejected")).toBe(false);
    expect(api.isFileChangedError("some network error")).toBe(false);
  });
});

describe("isKeyExistsError", () => {
  it("matches the key-exists marker, ignores unrelated errors", () => {
    expect(api.isKeyExistsError("key-exists: a key file already exists at that path")).toBe(true);
    expect(api.isKeyExistsError(new Error("key-exists"))).toBe(true);
    expect(api.isKeyExistsError("dest-exists")).toBe(false);
    expect(api.isKeyExistsError("some network error")).toBe(false);
  });
});

describe("SSH key generation wrappers", () => {
  it("generateSshKey forwards the request under `req`", async () => {
    const key = { path: "/h/.ssh/id_ed25519", publicKeyPath: "/h/.ssh/id_ed25519.pub", publicKey: "ssh-ed25519 AAAA", fingerprint: "SHA256:x" };
    invoke.mockResolvedValueOnce(key);
    const req = { algorithm: "ed25519", path: "~/.ssh/id_ed25519", overwrite: false };
    expect(await api.generateSshKey(req)).toEqual(key);
    expect(invoke).toHaveBeenCalledWith("generate_ssh_key", { req });
  });

  it("keyPathExists forwards the path", async () => {
    invoke.mockResolvedValueOnce(true);
    expect(await api.keyPathExists("~/.ssh/id_ed25519")).toBe(true);
    expect(invoke).toHaveBeenCalledWith("key_path_exists", { path: "~/.ssh/id_ed25519" });
  });

  it("savePublicKey forwards path + publicKey", async () => {
    invoke.mockResolvedValueOnce("/h/.ssh/id_ed25519.pub");
    expect(await api.savePublicKey("/h/.ssh/id_ed25519", "ssh-ed25519 AAAA")).toBe(
      "/h/.ssh/id_ed25519.pub",
    );
    expect(invoke).toHaveBeenCalledWith("save_public_key", {
      path: "/h/.ssh/id_ed25519",
      publicKey: "ssh-ed25519 AAAA",
    });
  });
});

describe("isPermissionError", () => {
  it("matches permission-denied and no-such-file (the staging-temp quirk)", () => {
    expect(api.isPermissionError("open /etc/x: Permission denied")).toBe(true);
    expect(api.isPermissionError("write /etc/.hostname.vterm-tmp-1: No such file: No such file")).toBe(
      true,
    );
    expect(api.isPermissionError(new Error("Permission denied (3)"))).toBe(true);
    expect(api.isPermissionError("connection reset")).toBe(false);
    expect(api.isPermissionError("file-changed")).toBe(false);
  });
});

describe("remaining invoke wrappers", () => {
  it("forwards command name + args for every thin wrapper", async () => {
    invoke.mockResolvedValue(undefined);
    const cases: [Promise<unknown>, string, Record<string, unknown>][] = [
      [api.forgetSecrets("id1"), "forget_secrets", { id: "id1" }],
      [api.forgetLoginSecret("id1"), "forget_login_secret", { id: "id1", login: "" }],
      [api.forgetLoginSecret("id1", "dep"), "forget_login_secret", { id: "id1", login: "dep" }],
      [api.addServerLogin("id1", "ops"), "add_server_login", { serverId: "id1", username: "ops" }],
      [api.listFolders(), "list_folders", undefined as never],
      [api.readClipboardText(), "read_clipboard_text", undefined as never],
      [
        api.openLocalTerminal("s", 80, 24),
        "open_local_terminal",
        { sessionId: "s", cols: 80, rows: 24, shell: null, cwd: null },
      ],
      [
        api.openLocalTerminal("s", 80, 24, "powershell.exe"),
        "open_local_terminal",
        { sessionId: "s", cols: 80, rows: 24, shell: "powershell.exe", cwd: null },
      ],
      [
        api.openLocalTerminal("s", 80, 24, null, "/srv/app"),
        "open_local_terminal",
        { sessionId: "s", cols: 80, rows: 24, shell: null, cwd: "/srv/app" },
      ],
      [api.hostOs(), "host_os", undefined as never],
      [api.tabContentSave("s1", "{}"), "tab_content_save", { sessionId: "s1", content: "{}" }],
      [api.tabContentLoad("s1"), "tab_content_load", { sessionId: "s1" }],
      [api.tabContentForget(["s1"]), "tab_content_forget", { sessionIds: ["s1"] }],
      [api.tabContentKeepOnly([]), "tab_content_keep_only", { sessionIds: [] }],
      [api.shellExists("pwsh.exe"), "shell_exists", { program: "pwsh.exe" }],
      [api.deleteFolder("Prod"), "delete_folder", { path: "Prod" }],
      [api.connectPlan("id1"), "connect_plan", { id: "id1", login: null }],
      [api.connectPlan("id1", { once: "ops" }), "connect_plan", { id: "id1", login: { once: "ops" } }],
      [api.resizePty("s", 80, 24), "resize_pty", { sessionId: "s", cols: 80, rows: 24 }],
      [api.disconnect("s"), "disconnect", { sessionId: "s" }],
      [api.fetchMetrics("s"), "fetch_metrics", { sessionId: "s" }],
      [api.sftpHome("s"), "sftp_home", { sessionId: "s" }],
      [api.fetchMetricsDetail("s"), "fetch_metrics_detail", { sessionId: "s", processes: false }],
      [api.fetchMetricsDetail("s", true), "fetch_metrics_detail", { sessionId: "s", processes: true }],
      [api.fetchLiveExtras("s"), "fetch_live_extras", { sessionId: "s" }],
      [api.fetchProcessDetail("s", 42), "fetch_process_detail", { sessionId: "s", pid: 42 }],
      [api.fetchPendingUpdates("s"), "fetch_pending_updates", { sessionId: "s" }],
      [api.fetchExtras("s"), "fetch_extras", { sessionId: "s" }],
      [api.sftpMkdir("s", "/d"), "sftp_mkdir", { sessionId: "s", path: "/d" }],
      [api.sftpCreateFile("s", "/f"), "sftp_create_file", { sessionId: "s", path: "/f" }],
      [
        api.annotateRecording("s", "edited /x"),
        "annotate_recording",
        { sessionId: "s", text: "edited /x" },
      ],
      [api.sftpDelete("s", "/d", true), "sftp_delete", { sessionId: "s", path: "/d", isDir: true }],
    ];
    for (const [call, name, args] of cases) {
      await call;
      if (args === undefined) expect(invoke).toHaveBeenCalledWith(name);
      else expect(invoke).toHaveBeenCalledWith(name, args);
    }
  });

  it("pickSavePath / pickSaveDir delegate to the native dialogs", async () => {
    save.mockResolvedValueOnce("/save/here.txt");
    expect(await api.pickSavePath("here.txt")).toBe("/save/here.txt");
    expect(save).toHaveBeenCalledWith({ defaultPath: "here.txt" });

    open.mockResolvedValueOnce("/dest/dir");
    expect(await api.pickSaveDir()).toBe("/dest/dir");
    open.mockResolvedValueOnce(null);
    expect(await api.pickSaveDir()).toBeNull();
  });
});

describe("backup wrappers", () => {
  it("exportBackup / importBackup pass the right command + args", async () => {
    invoke.mockResolvedValue(undefined);
    await api.exportBackup("/tmp/b.zip", "all", { theme: "nord" });
    expect(invoke).toHaveBeenCalledWith("export_backup", {
      path: "/tmp/b.zip",
      kind: "all",
      settings: { theme: "nord" },
    });

    invoke.mockResolvedValueOnce({
      kind: "all",
      servers: 2,
      folders: 1,
      recordings: 0,
      settings: null,
    });
    const catalog = { servers: [], folders: ["A"] };
    const res = await api.importBackup("/tmp/b.zip", catalog, true);
    expect(invoke).toHaveBeenCalledWith("import_backup", {
      path: "/tmp/b.zip",
      catalog,
      recordings: true,
      scripts: false,
      projects: false,
      localDatabases: null,
    });
    expect(res.servers).toBe(2);

    invoke.mockResolvedValueOnce({ kind: "all", servers: [], folders: [], settings: true, recordings: 3 });
    const contents = await api.readBackup("/tmp/b.zip");
    expect(invoke).toHaveBeenCalledWith("read_backup", { path: "/tmp/b.zip" });
    expect(contents.recordings).toBe(3);
  });

  it("pickBackupSavePath / pickBackupFile use the archive-filtered dialogs", async () => {
    save.mockResolvedValueOnce("/out/vterm.zip");
    expect(await api.pickBackupSavePath("vterm-backup.zip")).toBe("/out/vterm.zip");
    expect(save).toHaveBeenCalledWith({
      defaultPath: "vterm-backup.zip",
      filters: [{ name: "vterm backup", extensions: ["zip"] }],
    });

    open.mockResolvedValueOnce("/in/vterm.zip");
    expect(await api.pickBackupFile()).toBe("/in/vterm.zip");
    open.mockResolvedValueOnce(null);
    expect(await api.pickBackupFile()).toBeNull();
  });

  it("importRecording / pickRecordingFile wrap the upload flow", async () => {
    invoke.mockResolvedValueOnce({ path: "/rec/x.cast", title: "x" });
    const meta = await api.importRecording("/src/x.cast");
    expect(invoke).toHaveBeenCalledWith("import_recording", { srcPath: "/src/x.cast" });
    expect(meta.path).toBe("/rec/x.cast");

    open.mockResolvedValueOnce("/src/y.cast");
    expect(await api.pickRecordingFile()).toBe("/src/y.cast");
    open.mockResolvedValueOnce(null);
    expect(await api.pickRecordingFile()).toBeNull();
  });
});

describe("event-name helpers", () => {
  it("mirror the Rust event format", () => {
    expect(api.outputEvent("s1")).toBe("term://out/s1");
    expect(api.closedEvent("s1")).toBe("term://closed/s1");
  });
});

describe("dialog helpers", () => {
  it("pickKeyFile returns the chosen path or null", async () => {
    open.mockResolvedValueOnce("/home/u/.ssh/id_ed25519");
    expect(await api.pickKeyFile()).toBe("/home/u/.ssh/id_ed25519");
    open.mockResolvedValueOnce(null);
    expect(await api.pickKeyFile()).toBeNull();
  });

  it("pickUploadFiles always returns an array", async () => {
    open.mockResolvedValueOnce(["/a", "/b"]);
    expect(await api.pickUploadFiles()).toEqual(["/a", "/b"]);
    open.mockResolvedValueOnce("/single");
    expect(await api.pickUploadFiles()).toEqual(["/single"]);
    open.mockResolvedValueOnce(null);
    expect(await api.pickUploadFiles()).toEqual([]);
  });
});
