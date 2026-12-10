// A still of a page, and what the page said: headless Chrome over the debugging
// protocol (Node 25 has a global WebSocket).
//   node drive.mjs <url> <out.png> [--w 1000] [--h 600] [--scale 2] [--wait 1500] [--eval "<js>"] [--after 400]
import { spawn } from "node:child_process";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const PORT = 9333;

const args = process.argv.slice(2);
const url = args[0];
const out = args[1];
const flag = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : fallback;
};
const W = Number(flag("w", 1000));
const H = Number(flag("h", 600));
const SCALE = Number(flag("scale", 2));
const WAIT = Number(flag("wait", 1500));
const EVAL = flag("eval", null);
const AFTER = Number(flag("after", 400));

const profile = await mkdtemp(join(tmpdir(), "vterm-cdp-"));
const chrome = spawn(
  CHROME,
  [
    "--headless=new",
    `--remote-debugging-port=${PORT}`,
    `--window-size=${W},${H}`,
    `--force-device-scale-factor=${SCALE}`,
    "--disable-background-timer-throttling",
    "--disable-renderer-backgrounding",
    "--hide-scrollbars",
    "--no-first-run",
    `--user-data-dir=${profile}`,
    "about:blank",
  ],
  { stdio: "ignore" },
);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function target() {
  for (let i = 0; i < 50; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
      const page = list.find((t) => t.type === "page");
      if (page) return page.webSocketDebuggerUrl;
    } catch {
      /* not up yet */
    }
    await sleep(200);
  }
  throw new Error("Chrome did not open the debugging port");
}

const cleanup = async () => {
  try {
    chrome.kill("SIGKILL");
  } catch {
    /* Chrome is gone already */
  }
  await sleep(300);
  await rm(profile, { recursive: true, force: true });
};

try {
  const ws = new WebSocket(await target());
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = reject;
  });
  let seq = 0;
  const pending = new Map();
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
      said.push(
        `${msg.params.type.toUpperCase()} ${msg.params.args.map((a) => a.value ?? a.description ?? a.type).join(" ")}`.slice(0, 1200),
      );
    } else if (msg.method === "Log.entryAdded" && ["error", "warning"].includes(msg.params.entry.level)) {
      said.push(`LOG.${msg.params.entry.level} ${msg.params.entry.text} ${msg.params.entry.url ?? ""}`.slice(0, 1200));
    }
  };

  await send("Runtime.enable");
  await send("Log.enable");
  await send("Page.enable");
  await send("Emulation.setDeviceMetricsOverride", { width: W, height: H, deviceScaleFactor: SCALE, mobile: false });
  await send("Page.navigate", { url });
  await sleep(WAIT);
  if (EVAL) {
    const r = await send("Runtime.evaluate", { expression: EVAL, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) said.push(`EVAL-ERROR ${r.exceptionDetails.text} ${r.exceptionDetails.exception?.description ?? ""}`);
    else if (r.result?.value !== undefined) said.push(`EVAL ${JSON.stringify(r.result.value)}`);
    await sleep(AFTER);
  }
  const shot = await send("Page.captureScreenshot", { format: "png" });
  await writeFile(out, Buffer.from(shot.data, "base64"));
  await send("Browser.close").catch(() => {});
  ws.close();
  console.log(said.length ? said.join("\n") : "(the page said nothing)");
} catch (e) {
  console.log(`DRIVER ${e.message}`);
} finally {
  await cleanup();
}
