// Headless Chrome over the debugging protocol (Node 25 has a global WebSocket):
// a page one can click and type into, and read back.
//   const ctx = await open(url, { w, h, scale }); await ctx.click(sel); await ctx.shot(path); await ctx.close();
import { spawn } from "node:child_process";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function open(url, { w = 1000, h = 600, scale = 2, port = 9333 } = {}) {
  const profile = await mkdtemp(join(tmpdir(), "vterm-cdp-"));
  const chrome = spawn(
    CHROME,
    [
      "--headless=new",
      `--remote-debugging-port=${port}`,
      `--window-size=${w},${h}`,
      `--force-device-scale-factor=${scale}`,
      "--disable-background-timer-throttling",
      "--disable-renderer-backgrounding",
      "--hide-scrollbars",
      "--no-first-run",
      `--user-data-dir=${profile}`,
      "about:blank",
    ],
    { stdio: "ignore" },
  );

  let wsUrl = null;
  for (let i = 0; i < 50 && !wsUrl; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
      wsUrl = list.find((t) => t.type === "page")?.webSocketDebuggerUrl ?? null;
    } catch {
      /* not up yet */
    }
    if (!wsUrl) await sleep(200);
  }
  if (!wsUrl) throw new Error("Chrome did not open the debugging port");

  const ws = new WebSocket(wsUrl);
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = reject;
  });
  let seq = 0;
  const pending = new Map();
  /** What the page said: exceptions, errors, warnings. */
  const said = [];
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = ++seq;
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
    });
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) {
      const p = pending.get(msg.id);
      pending.delete(msg.id);
      msg.error ? p.reject(new Error(`${msg.error.message} ${msg.error.data ?? ""}`)) : p.resolve(msg.result);
      return;
    }
    if (msg.method === "Runtime.exceptionThrown") {
      const d = msg.params.exceptionDetails;
      said.push(`EXCEPTION ${d.text} ${d.exception?.description ?? ""}`.slice(0, 1200));
    } else if (msg.method === "Runtime.consoleAPICalled" && ["error", "warning", "assert"].includes(msg.params.type)) {
      said.push(`${msg.params.type.toUpperCase()} ${msg.params.args.map((a) => a.value ?? a.description ?? a.type).join(" ")}`.slice(0, 1200));
    } else if (msg.method === "Log.entryAdded" && ["error", "warning"].includes(msg.params.entry.level)) {
      said.push(`LOG.${msg.params.entry.level} ${msg.params.entry.text} ${msg.params.entry.url ?? ""}`.slice(0, 1200));
    }
  };

  await send("Runtime.enable");
  await send("Log.enable");
  await send("Page.enable");
  await send("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: scale, mobile: false });
  await send("Page.navigate", { url });

  const evaluate = async (expression) => {
    const r = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(`the page threw: ${r.exceptionDetails.text} ${r.exceptionDetails.exception?.description ?? ""}`);
    return r.result?.value;
  };
  const mouse = (type, x, y, clickCount = 1) => send("Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount });
  const centre = async (finder) =>
    evaluate(`(() => { const el = ${finder}; if (!el) return null; const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  const clickAt = async (point, clickCount = 1) => {
    await mouse("mouseMoved", point.x, point.y, 0);
    for (let i = 1; i <= clickCount; i++) {
      await mouse("mousePressed", point.x, point.y, i);
      await mouse("mouseReleased", point.x, point.y, i);
    }
  };
  const KEYS = {
    Enter: ["Enter", 13],
    Escape: ["Escape", 27],
    Tab: ["Tab", 9],
    F2: ["F2", 113],
    ArrowDown: ["ArrowDown", 40],
    ArrowUp: ["ArrowUp", 38],
    ArrowLeft: ["ArrowLeft", 37],
    ArrowRight: ["ArrowRight", 39],
    Backspace: ["Backspace", 8],
  };
  const press = async (key, { modifiers = 0 } = {}) => {
    const [code, vk] = KEYS[key];
    await send("Input.dispatchKeyEvent", { type: "rawKeyDown", key, code, windowsVirtualKeyCode: vk, modifiers });
    await send("Input.dispatchKeyEvent", { type: "keyUp", key, code, windowsVirtualKeyCode: vk, modifiers });
  };

  /** The centre of the first element `selector` matches, scrolled into view first. */
  const place = (selector) =>
    centre(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); el?.scrollIntoView({ block: "nearest", inline: "center" }); return el; })()`);
  return {
    said,
    evaluate,
    /** A click on the first element `selector` matches. */
    click: async (selector) => clickAt(await place(selector), 1),
    /** A double-click on the first element `selector` matches. */
    dblclick: async (selector) => clickAt(await place(selector), 2),
    /** A click on the element of `selector` whose text is exactly `text`; false when there is none. */
    clickText: async (selector, text) => {
      const p = await centre(`[...document.querySelectorAll(${JSON.stringify(selector)})].find((e) => e.textContent.trim() === ${JSON.stringify(text)})`);
      if (p) await clickAt(p);
      return !!p;
    },
    type: (text) => send("Input.insertText", { text }),
    press,
    sleep,
    shot: async (path) => {
      const s = await send("Page.captureScreenshot", { format: "png" });
      await writeFile(path, Buffer.from(s.data, "base64"));
    },
    close: async () => {
      await send("Browser.close").catch(() => {});
      ws.close();
      await sleep(300);
      try {
        chrome.kill("SIGKILL");
      } catch {
        /* Chrome is gone already */
      }
      await rm(profile, { recursive: true, force: true });
    },
  };
}
