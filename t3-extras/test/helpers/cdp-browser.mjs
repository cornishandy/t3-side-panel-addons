// Shared headless Chrome CDP helper for t3-extras browser tests.
// Uses --remote-debugging-pipe (no DevToolsActivePort polling), stores profiles in os.tmpdir(),
// and clears/.unref()s all timers so tests never stall 3 s after Chrome exits.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";

const KEYS = {
  ArrowDown: { code: "ArrowDown", vk: 40 },
  ArrowUp: { code: "ArrowUp", vk: 38 },
  ArrowLeft: { code: "ArrowLeft", vk: 37 },
  ArrowRight: { code: "ArrowRight", vk: 39 },
  Enter: { code: "Enter", vk: 13, text: "\r" },
  Escape: { code: "Escape", vk: 27 },
  Tab: { code: "Tab", vk: 9 },
  " ": { code: "Space", vk: 32, text: " " },
};

export function newestHeadlessChrome() {
  const root = path.join(os.homedir(), ".t3/tools/chrome-headless-shell/mac-arm64");
  const versions = fs.existsSync(root)
    ? fs.readdirSync(root).filter((v) => /^\d+(\.\d+)+$/.test(v))
    : [];
  versions.sort((a, b) => b.localeCompare(a, "en", { numeric: true }));
  return path.join(root, versions[0] ?? "missing", "chrome-headless-shell");
}

export function resolveChromePath() {
  return process.env.T3X_CHROME || process.env.CHROME_BIN || newestHeadlessChrome();
}

export function testOutDir(...parts) {
  const root = process.env.T3X_TEST_OUT
    || process.env.T3X_GROUPING_OUT
    || path.join(os.tmpdir(), "t3-extras-test-out");
  return path.join(root, ...parts);
}

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function waitForExit(child, timeoutMs = 3000) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
  return new Promise((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      child.off("exit", finish);
      resolve();
    };
    const timer = setTimeout(finish, timeoutMs);
    timer.unref();
    child.once("exit", finish);
  });
}

export async function waitFor(fn, { timeoutMs = 5000, intervalMs = 15, label = "condition" } = {}) {
  const deadline = Date.now() + timeoutMs;
  let lastErr = null;
  while (true) {
    try {
      const value = await fn();
      if (value) return value;
    } catch (err) {
      lastErr = err;
    }
    if (Date.now() >= deadline) {
      const suffix = lastErr ? ` (last error: ${lastErr.message})` : "";
      throw new Error(`Timed out waiting for ${label} after ${timeoutMs}ms${suffix}`);
    }
    await sleep(intervalMs);
  }
}

export async function launchCdpBrowser({
  chromePath = resolveChromePath(),
  width = 1280,
  height = 860,
  deviceScaleFactor = 1,
  hideScrollbars = true,
  disableCache = false,
  prefix = "t3x-cdp-",
  killAfterMs = 0,
  extraArgs = [],
} = {}) {
  if (!fs.existsSync(chromePath)) {
    throw new Error(`headless Chrome missing: ${chromePath}`);
  }
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const args = [
    "--headless",
    "--no-sandbox",
    "--disable-gpu",
    "--disable-dev-shm-usage",
    "--disable-background-networking",
    "--disable-background-timer-throttling",
    "--disable-backgrounding-occluded-windows",
    "--disable-renderer-backgrounding",
    ...(hideScrollbars ? ["--hide-scrollbars"] : []),
    ...(width && height ? [`--window-size=${width},${height}`] : []),
    "--remote-debugging-pipe",
    `--user-data-dir=${profile}`,
    ...extraArgs,
    "about:blank",
  ];
  const chrome = spawn(chromePath, args, { stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"] });
  let killTimer = null;
  if (killAfterMs > 0) {
    killTimer = setTimeout(() => {
      try { chrome.kill("SIGKILL"); } catch {}
    }, killAfterMs);
    killTimer.unref();
  }

  let nextId = 0;
  let buffer = "";
  let sessionId = null;
  let closed = false;
  const pending = new Map();
  const listeners = new Map();
  const exceptions = [];

  const rejectAll = (reason) => {
    for (const { reject } of pending.values()) reject(reason);
    pending.clear();
  };

  chrome.once("exit", (code, signal) => {
    rejectAll(new Error(`Chrome exited unexpectedly (code=${code}, signal=${signal})`));
  });
  chrome.stdio[3].on("error", () => {});
  chrome.stdio[4].setEncoding("utf8").on("data", (chunk) => {
    buffer += chunk;
    for (let end; (end = buffer.indexOf("\0")) >= 0;) {
      const raw = buffer.slice(0, end);
      buffer = buffer.slice(end + 1);
      if (!raw) continue;
      let msg;
      try { msg = JSON.parse(raw); } catch { continue; }
      if (msg.id && pending.has(msg.id)) {
        const p = pending.get(msg.id);
        pending.delete(msg.id);
        if (msg.error) p.reject(new Error(`${msg.error.message || "CDP error"} (code ${msg.error.code})`));
        else p.resolve(msg.result);
      } else if (msg.method) {
        if (msg.method === "Runtime.exceptionThrown") {
          exceptions.push(msg.params?.exceptionDetails?.exception?.description ?? "exception");
        }
        const handlers = listeners.get(msg.method);
        if (handlers) {
          for (const h of [...handlers]) h(msg.params, msg);
        }
      }
    }
  });

  const on = (method, handler) => {
    let set = listeners.get(method);
    if (!set) { set = new Set(); listeners.set(method, set); }
    set.add(handler);
    return () => set.delete(handler);
  };
  const off = (method, handler) => listeners.get(method)?.delete(handler);

  const sendRaw = (method, params = {}, sid = undefined) => new Promise((resolve, reject) => {
    if (closed || chrome.exitCode !== null || chrome.signalCode !== null) {
      return reject(new Error(`Cannot send ${method}: Chrome is closed`));
    }
    const id = ++nextId;
    pending.set(id, { resolve, reject });
    const payload = sid ? { id, method, params, sessionId: sid } : { id, method, params };
    chrome.stdio[3].write(JSON.stringify(payload) + "\0");
  });

  const sendBrowser = (method, params = {}) => sendRaw(method, params, undefined);
  const send = (method, params = {}) => sendRaw(method, params, sessionId);

  const ev = async (expression) => {
    const r = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (r?.exceptionDetails) {
      throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 900));
    }
    return r?.result?.value;
  };

  const frames = (count = 2) => ev(
    `new Promise((r) => { let n = ${count}; const step = () => (--n <= 0 ? r(1) : requestAnimationFrame(step)); requestAnimationFrame(step); })`
  );

  const waitForPage = async (expression, { timeoutMs = 5000, intervalMs = 15, label = expression } = {}) => {
    const maxTries = Math.max(1, Math.ceil(timeoutMs / intervalMs));
    const ok = await ev(`(async () => {
      for (let i = 0; i < ${maxTries}; i++) {
        try { const v = (${expression}); if (v) return { ok: true, value: v }; } catch {}
        await new Promise((r) => setTimeout(r, ${intervalMs}));
      }
      try { const v = (${expression}); if (v) return { ok: true, value: v }; } catch {}
      return { ok: false };
    })()`);
    if (!ok?.ok) throw new Error(`Timed out waiting for ${label} after ${timeoutMs}ms`);
    return ok.value;
  };

  const setViewport = (w, h, opts = {}) => send("Emulation.setDeviceMetricsOverride", {
    width: w,
    height: h,
    deviceScaleFactor: opts.deviceScaleFactor ?? deviceScaleFactor,
    mobile: opts.mobile ?? false,
  });

  const navigate = async (url, { timeoutMs = 10_000 } = {}) => {
    let loaded;
    let loadTimer;
    const loadDone = new Promise((resolve, reject) => {
      loaded = () => {
        clearTimeout(loadTimer);
        off("Page.loadEventFired", loaded);
        resolve();
      };
      loadTimer = setTimeout(() => {
        off("Page.loadEventFired", loaded);
        reject(new Error(`Timed out waiting for Page.loadEventFired on ${url}`));
      }, timeoutMs);
      loadTimer.unref();
      on("Page.loadEventFired", loaded);
    });
    const nav = await send("Page.navigate", { url });
    if (nav?.errorText) {
      clearTimeout(loadTimer);
      off("Page.loadEventFired", loaded);
      throw new Error(`Navigation failed (${url}): ${nav.errorText}`);
    }
    if (nav?.loaderId) {
      await loadDone;
    } else {
      clearTimeout(loadTimer);
      off("Page.loadEventFired", loaded);
    }
    return nav;
  };

  const mouse = (type, x, y, opts = {}) => send("Input.dispatchMouseEvent", {
    type,
    x,
    y,
    button: opts.button ?? (type === "mouseMoved" ? "none" : "left"),
    clickCount: opts.clickCount ?? (type === "mouseMoved" ? 0 : 1),
    modifiers: opts.modifiers ?? 0,
  });

  const move = (x, y) => mouse("mouseMoved", x, y);
  const click = async (x, y) => {
    await mouse("mouseMoved", x, y);
    await mouse("mousePressed", x, y);
    await mouse("mouseReleased", x, y);
  };

  const key = async (k, { code, vk, modifiers = 0, text } = {}) => {
    const def = KEYS[k] ?? {};
    const c = code ?? def.code ?? k;
    const v = vk ?? def.vk ?? 0;
    const t = text ?? def.text;
    await send("Input.dispatchKeyEvent", {
      type: t ? "keyDown" : "rawKeyDown",
      key: k,
      code: c,
      windowsVirtualKeyCode: v,
      modifiers,
      ...(t ? { text: t } : {}),
    });
    await send("Input.dispatchKeyEvent", {
      type: "keyUp",
      key: k,
      code: c,
      windowsVirtualKeyCode: v,
      modifiers,
    });
  };

  const addInitScript = (source) => send("Page.addScriptToEvaluateOnNewDocument", { source });

  const installClock = async () => {
    await addInitScript(`(() => {
      if (window.__t3xClockInstalled) return;
      window.__t3xClockInstalled = true;
      window.__t3xClockOffset = 0;
      const origDateNow = Date.now.bind(Date);
      const origPerfNow = performance.now.bind(performance);
      Date.now = () => origDateNow() + window.__t3xClockOffset;
      performance.now = () => origPerfNow() + window.__t3xClockOffset;
    })();`);
    return {
      advance: (ms) => ev(`window.__t3xClockOffset = (window.__t3xClockOffset || 0) + ${Number(ms)}`),
      reset: () => ev(`window.__t3xClockOffset = 0`),
    };
  };

  const screenshot = async (filePath, { clip, format = "png" } = {}) => {
    const p = await send("Page.captureScreenshot", clip ? { format, clip } : { format });
    if (filePath) {
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      fs.writeFileSync(filePath, Buffer.from(p.data, "base64"));
    }
    return p.data;
  };

  const close = async () => {
    if (closed) return;
    closed = true;
    if (killTimer) clearTimeout(killTimer);
    try { chrome.stdio[3].end(); } catch {}
    try { chrome.kill("SIGKILL"); } catch {}
    await waitForExit(chrome, 3000);
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 8, retryDelay: 50 });
  };

  try {
    const { targetId } = await sendBrowser("Target.createTarget", { url: "about:blank" });
    ({ sessionId } = await sendBrowser("Target.attachToTarget", { targetId, flatten: true }));
    await send("Runtime.enable");
    await send("Page.enable");
    if (disableCache) {
      await send("Network.enable");
      await send("Network.setCacheDisabled", { cacheDisabled: true });
    }
    if (width && height) {
      await setViewport(width, height, { deviceScaleFactor });
    }
  } catch (err) {
    await close();
    throw err;
  }

  return {
    chrome,
    profile,
    exceptions,
    clearExceptions: () => { exceptions.length = 0; },
    on,
    off,
    send,
    sendBrowser,
    ev,
    frames,
    waitFor,
    waitForPage,
    navigate,
    setViewport,
    mouse,
    move,
    click,
    key,
    addInitScript,
    installClock,
    screenshot,
    close,
  };
}
