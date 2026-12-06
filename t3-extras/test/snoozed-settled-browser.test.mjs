// Snoozed nightcaps & settled checkmarks (V8):
// Verifies real extras.css + extras.js in headless Chrome under Nightly's CSP, exact 5-theme
// Nightly tokens (Stock Dark, Stock Light, Ocean, Ember, Iris), tight/outline clearance,
// iconless/folder rows, 140 px zero-shift invariant, multi-select ON-vs-OFF icon fidelity,
// 40-state real-pixel halo matching (zero icon bleed), AA contrast, reduced motion, panel
// switches, cross-window storage sync, Reset defaults, and t3xTeardown cleanup.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const SRC = fileURLToPath(new URL('..', import.meta.url));

function newestHeadlessChrome() {
  const root = path.join(os.homedir(), '.t3/tools/chrome-headless-shell/mac-arm64');
  const versions = fs.existsSync(root) ? fs.readdirSync(root).filter(v => /^\d+(\.\d+)+$/.test(v)) : [];
  versions.sort((a, b) => b.localeCompare(a, 'en', { numeric: true }));
  return path.join(root, versions[0] ?? 'missing', 'chrome-headless-shell');
}

function decodePng(buf) {
  let pos = 8, width = 0, height = 0, colorType = 0;
  const idat = [];
  while (pos < buf.length) {
    const len = buf.readUInt32BE(pos);
    const type = buf.subarray(pos + 4, pos + 8).toString('ascii');
    const data = buf.subarray(pos + 8, pos + 8 + len);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      colorType = data[9];
    } else if (type === 'IDAT') {
      idat.push(data);
    } else if (type === 'IEND') break;
    pos += 12 + len;
  }
  const bpp = colorType === 6 ? 4 : 3;
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = width * bpp;
  const out = Buffer.alloc(height * stride);
  const paeth = (a, b, c) => {
    const p = a + b - c;
    const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
    return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
  };
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const rowIn = y * (stride + 1) + 1;
    const rowOut = y * stride;
    for (let x = 0; x < stride; x++) {
      const val = raw[rowIn + x];
      const left = x >= bpp ? out[rowOut + x - bpp] : 0;
      const up = y > 0 ? out[rowOut - stride + x] : 0;
      const upleft = y > 0 && x >= bpp ? out[rowOut - stride + x - bpp] : 0;
      let recon = val;
      if (filter === 1) recon = (val + left) & 255;
      else if (filter === 2) recon = (val + up) & 255;
      else if (filter === 3) recon = (val + ((left + up) >> 1)) & 255;
      else if (filter === 4) recon = (val + paeth(left, up, upleft)) & 255;
      out[rowOut + x] = recon;
    }
  }
  return {
    width, height,
    pixel(x, y) {
      const i = (Math.round(y) * width + Math.round(x)) * bpp;
      return [out[i], out[i + 1], out[i + 2]];
    },
  };
}

const maxDiff = (a, b) => Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]), Math.abs(a[2] - b[2]));
const lum = ([r, g, b]) => [r, g, b].map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }).reduce((a, v, i) => a + v * [0.2126, 0.7152, 0.0722][i], 0);
const contrastRatio = (c1, c2) => { const l1 = lum(c1), l2 = lum(c2); return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05); };

// Exact Nightly shipped theme tokens (verified against T3 Code Nightly themeResolver & themePalette).
const THEMES = {
  stockDark: {
    dark: true,
    vars: {
      '--background': '#000000',
      '--foreground': '#f1f3f7',
      '--muted-foreground': '#a3a3a3',
      '--secondary-label': '#8f8f8f',
      '--sidebar': '#111111',
      '--sidebar-foreground': '#f1f3f7',
      '--sidebar-muted-foreground': '#a3a3a3',
      '--sidebar-border': 'color-mix(in oklab, #ffffff 8%, transparent)',
      '--sidebar-row-hover': 'color-mix(in srgb, #f1f3f7 8%, transparent)',
      '--sidebar-row-active': 'color-mix(in srgb, #f1f3f7 11%, transparent)',
      '--sidebar-row-selected': 'color-mix(in srgb, #f1f3f7 7%, transparent)',
      '--contrast-sidebar-row-hover': 'color-mix(in srgb, #f1f3f7 8%, transparent)',
      '--contrast-sidebar-row-active': 'color-mix(in srgb, #f1f3f7 11%, transparent)',
      '--success': 'oklch(69.6% .17 162.48)',
      '--success-foreground': 'oklch(76.5% .177 163.223)',
      '--warning': 'oklch(76.9% .188 70.08)',
      '--warning-foreground': 'oklch(82.8% .189 84.429)',
      '--primary': 'oklch(57.1% .21 264)',
      '--ring': 'oklch(57.1% .21 264)',
    },
  },
  stockLight: {
    dark: false,
    vars: {
      '--background': 'oklch(99.2% 0 0)',
      '--foreground': 'oklch(21% .006 285.885)',
      '--muted-foreground': 'oklch(55.2% .016 285.938)',
      '--secondary-label': 'oklch(55.2% .016 285.938)',
      '--sidebar': 'oklch(98.5% 0 none)',
      '--sidebar-foreground': 'oklch(21% .006 285.885)',
      '--sidebar-muted-foreground': 'oklch(55.2% .016 285.938)',
      '--sidebar-border': 'oklch(92% .004 286.32)',
      '--sidebar-row-hover': 'oklch(99.2% 0 0)',
      '--sidebar-row-active': '#ffffff',
      '--sidebar-row-selected': '#ffffff',
      '--contrast-sidebar-row-hover': 'oklch(99.2% 0 0)',
      '--contrast-sidebar-row-active': '#ffffff',
      '--success': 'oklch(69.6% .17 162.48)',
      '--success-foreground': 'oklch(50.8% .118 165.612)',
      '--warning': 'oklch(76.9% .188 70.08)',
      '--warning-foreground': 'oklch(55.5% .163 48.998)',
      '--primary': 'oklch(48.8% .217 264)',
      '--ring': 'oklch(48.8% .217 264)',
    },
  },
  ocean: {
    dark: true,
    vars: {
      '--background': 'oklch(0.242641 0.024125 250.573)',
      '--foreground': 'oklch(0.990339 0.008411 325.64)',
      '--muted-foreground': 'oklch(0.691936 0.016294 261.588)',
      '--secondary-label': 'oklch(0.652227 0.01149 273.31)',
      '--sidebar': 'oklch(0.290387 0.032043 247.274)',
      '--sidebar-foreground': 'oklch(0.990339 0.008411 325.64)',
      '--sidebar-muted-foreground': 'oklch(0.69099 0.01395 266.424)',
      '--sidebar-border': 'oklch(0.55859 0.019001 256.223)',
      '--sidebar-row-hover': 'oklch(0.353381 0.042285 245.043)',
      '--sidebar-row-active': 'oklch(0.393878 0.048778 244.179)',
      '--sidebar-row-selected': 'oklch(0.413744 0.051943 243.848)',
      '--contrast-sidebar-row-hover': 'oklch(0.353381 0.042285 245.043)',
      '--contrast-sidebar-row-active': 'oklch(0.393878 0.048778 244.179)',
      '--success': 'oklch(69.6% .17 162.48)',
      '--success-foreground': 'oklch(76.5% .177 163.223)',
      '--warning': 'oklch(0.772406 0.172798 65.367)',
      '--warning-foreground': 'oklch(0.829017 0.171221 81.038)',
      '--primary': 'oklch(0.758933 0.105833 241.548)',
      '--ring': 'oklch(0.758933 0.105833 241.548)',
    },
  },
  ember: {
    dark: true,
    vars: {
      '--background': 'oklch(0.245899 0.019144 42.044)',
      '--foreground': 'oklch(0.990339 0.008411 325.64)',
      '--muted-foreground': 'oklch(0.692479 0.015227 30.963)',
      '--secondary-label': 'oklch(0.654017 0.009505 13.287)',
      '--sidebar': 'oklch(0.293349 0.029554 46.882)',
      '--sidebar-foreground': 'oklch(0.990339 0.008411 325.64)',
      '--sidebar-muted-foreground': 'oklch(0.691874 0.012538 24.638)',
      '--sidebar-border': 'oklch(0.560372 0.016998 36.179)',
      '--sidebar-row-hover': 'oklch(0.356163 0.042933 49.385)',
      '--sidebar-row-active': 'oklch(0.396617 0.051353 50.201)',
      '--sidebar-row-selected': 'oklch(0.416477 0.055442 50.489)',
      '--contrast-sidebar-row-hover': 'oklch(0.356163 0.042933 49.385)',
      '--contrast-sidebar-row-active': 'oklch(0.396617 0.051353 50.201)',
      '--success': 'oklch(69.6% .17 162.48)',
      '--success-foreground': 'oklch(76.5% .177 163.223)',
      '--warning': 'oklch(0.772406 0.172798 65.367)',
      '--warning-foreground': 'oklch(0.829017 0.171221 81.038)',
      '--primary': 'oklch(0.762174 0.124117 52.082)',
      '--ring': 'oklch(0.762174 0.124117 52.082)',
    },
  },
  iris: {
    dark: true,
    vars: {
      '--background': 'oklch(0.225975 0.031062 293.741)',
      '--foreground': 'oklch(0.990339 0.008411 325.64)',
      '--muted-foreground': 'oklch(0.663321 0.025932 301.862)',
      '--secondary-label': 'oklch(0.640465 0.016197 304.171)',
      '--sidebar': 'oklch(0.266743 0.044689 294.138)',
      '--sidebar-foreground': 'oklch(0.990339 0.008411 325.64)',
      '--sidebar-muted-foreground': 'oklch(0.668773 0.021522 302.949)',
      '--sidebar-border': 'oklch(0.545895 0.027522 299.871)',
      '--sidebar-row-hover': 'oklch(0.320808 0.062152 294.23)',
      '--sidebar-row-active': 'oklch(0.355677 0.073167 294.217)',
      '--sidebar-row-selected': 'oklch(0.372806 0.078525 294.203)',
      '--contrast-sidebar-row-hover': 'oklch(0.320808 0.062152 294.23)',
      '--contrast-sidebar-row-active': 'oklch(0.355677 0.073167 294.217)',
      '--success': 'oklch(69.6% .17 162.48)',
      '--success-foreground': 'oklch(76.5% .177 163.223)',
      '--warning': 'oklch(0.772406 0.172798 65.367)',
      '--warning-foreground': 'oklch(0.829017 0.171221 81.038)',
      '--primary': 'oklch(0.671712 0.169136 293.929)',
      '--ring': 'oklch(0.671712 0.169136 293.929)',
    },
  },
};

function slimRow(id, parent, { active = false, selected = false, iconless = false, icoCls = 'ico-blue', title = id, slot = '2h' } = {}) {
  const stateCls = active
    ? 'bg-sidebar-row-active text-sidebar-foreground'
    : selected
      ? 'bg-sidebar-row-selected text-sidebar-foreground'
      : `${parent === 'shelf:settled' ? 'settled-secondary ' : ''}text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground`;
  const dimmedNative = (!active || parent === 'shelf:settled');
  const wrapCls = `flex shrink-0 items-center ${dimmedNative ? 'opacity-40 grayscale group-hover-restore group-focus-restore' : ''}`;
  const icoHtml = iconless
    ? `<span class="${wrapCls}"></span>`
    : `<span class="${wrapCls}"><span class="size-4 p-ico ${icoCls}">A</span></span>`;
  return `<li data-thread-item="env:${id}"><div id="${id}" role="button" tabindex="0" data-sidebar-row="env:${id}" data-sidebar-parent="${parent}" ${active ? 'aria-current="page"' : ''} data-testid="sidebar-row-slim" class="group/sidebar-row relative w-full cursor-pointer overflow-hidden rounded-md text-left outline-none select-none flex h-9 items-center gap-2.5 px-2.5 ${stateCls}">
    <div class="contents">${icoHtml}<span class="min-w-0 flex-1 truncate text-start text-sm font-medium">${title}</span><span class="relative ml-auto flex h-6 min-w-8 shrink-0 items-center justify-end text-xs tabular-nums text-secondary-label">${slot}</span></div>
  </div></li>`;
}

function folderRow(id, parent, { active = false, selected = false, title = id } = {}) {
  const stateCls = active
    ? 'bg-sidebar-row-active text-sidebar-foreground'
    : selected
      ? 'bg-sidebar-row-selected text-sidebar-foreground'
      : `${parent === 'shelf:settled' ? 'settled-secondary ' : ''}text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground`;
  return `<li data-thread-item="env:${id}"><div id="${id}" role="button" tabindex="0" data-sidebar-row="env:${id}" data-sidebar-parent="${parent}" ${active ? 'aria-current="page"' : ''} data-testid="sidebar-row-folder" class="group/sidebar-row relative w-full cursor-pointer overflow-hidden rounded-md text-left outline-none select-none flex h-9 items-center gap-2.5 px-2.5 ps-9 ${stateCls}">
    <span class="min-w-0 flex-1 truncate text-start text-sm font-medium">${title}</span>
  </div></li>`;
}

const PAGE = `<!doctype html><html class="dark"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; connect-src 'self';">
<style>
@layer utilities {
  :root { --font-sans: -apple-system, BlinkMacSystemFont, Arial, sans-serif; --popover: #222; --border: #333; }
  *, *::before, *::after { box-sizing: border-box; }
  body { margin: 0; font: 14px var(--font-sans); background: var(--sidebar); color: var(--sidebar-foreground); }
  #side { width: 260px; padding: 6px; background: var(--sidebar); }
  #narrow { width: 140px; padding: 0; background: var(--sidebar); margin-top: 8px; }
  ul { margin: 0; padding: 0; list-style: none; display: flex; flex-direction: column; gap: 2px; }
  li { list-style: none; }
  .relative { position: relative; } .w-full { width: 100%; } .overflow-hidden { overflow: hidden; }
  .rounded-md { border-radius: 6px; } .outline-none { outline: none; } .select-none { user-select: none; }
  .cursor-pointer { cursor: pointer; } .text-left { text-align: left; } .text-start { text-align: start; }
  .flex { display: flex; } .contents { display: contents; } .flex-1 { flex: 1 1 0%; } .min-w-0 { min-width: 0; }
  .min-w-8 { min-width: 32px; } .shrink-0 { flex-shrink: 0; } .items-center { align-items: center; } .justify-end { justify-content: flex-end; }
  .ml-auto { margin-left: auto; } .h-9 { height: 36px; } .h-6 { height: 24px; } .size-4 { width: 16px; height: 16px; }
  .gap-2\\.5 { gap: 10px; } .px-2\\.5 { padding-inline: 10px; } .ps-9 { padding-inline-start: 36px; }
  .text-sm { font-size: 14px; line-height: 20px; } .text-xs { font-size: 12px; } .font-medium { font-weight: 500; }
  .truncate { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .tabular-nums { font-variant-numeric: tabular-nums; }
  .opacity-40 { opacity: .4; } .grayscale { filter: grayscale(1); }
  .group\\/sidebar-row:hover .group-hover-restore { opacity: 1; filter: none; }
  .group\\/sidebar-row:focus-within .group-focus-restore { opacity: 1; filter: none; }
  .bg-sidebar-row-hover { background-color: var(--contrast-sidebar-row-hover); }
  .bg-sidebar-row-active { background-color: var(--contrast-sidebar-row-active); }
  .bg-sidebar-row-selected { background-color: var(--sidebar-row-selected); }
  .hover\\:bg-sidebar-row-hover:hover { background-color: var(--contrast-sidebar-row-hover); }
  .text-sidebar-foreground { color: var(--sidebar-foreground); }
  .text-sidebar-muted-foreground { color: var(--sidebar-muted-foreground); }
  .text-secondary-label { color: var(--secondary-label); }
  .text-primary { color: var(--primary); }
  .hover\\:text-sidebar-foreground:hover { color: var(--sidebar-foreground); }
  .invisible { visibility: hidden; }
  button { border: 0; background: transparent; cursor: pointer; font: inherit; }
  /* Exact (0,4,0) Nightly settled secondary-label selector that V8's (0,6,2) rule must beat at rest */
  .settled-secondary:not(:hover):not(:focus-within) *:not(.live-activity-focus *) { color: var(--secondary-label); }
  .p-ico { display: inline-flex; align-items: center; justify-content: center; border-radius: 4px; font: 700 9.5px/1 inherit; color: #fff; }
  .ico-blue { background: #4f7cff; }
  .ico-purple { background: #9333ea; }
}
</style>
<link rel="stylesheet" href="/extras.css">
</head><body>
<div id="side" data-slot="sidebar-content"><ul>
  ${slimRow('px-settled', 'shelf:settled', { title: 'Pixel halo probe settled row' })}
  ${slimRow('sn-rest', 'shelf:snoozed', { title: 'Snoozed normal row', slot: '3h' })}
  ${slimRow('sn-active', 'shelf:snoozed', { active: true, title: 'Snoozed active row', slot: '1h' })}
  ${slimRow('sn-multi', 'shelf:snoozed', { selected: true, title: 'Snoozed multi-selected', slot: '4h' })}
  ${slimRow('sn-iconless', 'shelf:snoozed', { iconless: true, title: 'Snoozed iconless row', slot: '2h' })}
  ${folderRow('sn-folder', 'shelf:snoozed', { active: true, title: 'Snoozed folder active' })}
  ${folderRow('sn-folder-needs', 'shelf:snoozed', { active: true, title: 'Snoozed folder needs you' })}
  <li data-testid="sidebar-settled-header" class="h-8"><button id="sd-hdr-btn" type="button" data-testid="sidebar-settled-shelf-toggle" class="flex h-8 w-full items-center gap-2 px-2 rounded-md text-xs text-sidebar-muted-foreground"><span class="truncate">Settled</span><span aria-hidden="true" class="h-px min-w-2 flex-1 invisible"></span><span>18</span></button></li>
  ${slimRow('sd-rest', 'shelf:settled', { title: 'Settled rest row', slot: '2d' })}
  ${slimRow('sd-multi', 'shelf:settled', { selected: true, title: 'Settled multi-selected', slot: '3d' })}
  ${slimRow('sd-iconless', 'shelf:settled', { iconless: true, title: 'Settled iconless rest', slot: '1d' })}
  ${slimRow('sd-iconless-multi', 'shelf:settled', { iconless: true, selected: true, title: 'Settled iconless multi', slot: '1d' })}
  ${folderRow('sd-folder', 'shelf:settled', { title: 'Settled folder rest' })}
  ${folderRow('sd-folder-needs', 'shelf:settled', { title: 'Settled folder needs you' })}
  ${folderRow('sd-folder-sfx', 'shelf:settled', { title: 'A deliberately long settled folder thread title that overflows (14)' })}
  ${folderRow('sd-folder-multi', 'shelf:settled', { selected: true, title: 'Settled folder multi' })}
  ${slimRow('sd-sfx-model', 'shelf:settled', { title: 'A deliberately long settled sidebar thread title that overflows (GPT-6-Astra)', slot: '1d' })}
  ${slimRow('work-other', 'shelf:working', { title: 'Working row untouched', slot: '5m' })}
  ${slimRow('normal-other', 'shelf:active', { title: 'Active row untouched', slot: 'now' })}
</ul></div>
<div id="narrow"><ul>
  ${slimRow('n-sn-ico', 'shelf:snoozed', { title: 'Narrow snoozed with icon', slot: '2h' })}
  ${slimRow('n-sd-ico', 'shelf:settled', { title: 'Narrow settled with icon', slot: '1d' })}
  ${slimRow('n-sn-nil', 'shelf:snoozed', { iconless: true, title: 'Narrow snoozed iconless', slot: '2h' })}
  ${slimRow('n-sd-nil', 'shelf:settled', { iconless: true, title: 'Narrow settled iconless', slot: '1d' })}
</ul></div>
<div id="narrow-sfx" style="width:140px;background:var(--sidebar)"><ul>
  ${slimRow('sd-sfx-num', 'shelf:settled', { title: 'A deliberately long settled sidebar thread title (23)', slot: '1d' })}
</ul></div>
<button id="anchor" type="button">Panel</button>
<script>
  window.__CSP_VIOLATIONS = [];
  document.addEventListener('securitypolicyviolation', e => window.__CSP_VIOLATIONS.push({ directive: e.violatedDirective, uri: e.blockedURI }));
  window.__T3X_PICK_TEST__ = {};
</script>
<script src="/extras.js"></script>
</body></html>`;

test('snoozed nightcaps & settled checkmarks: switches, geometry, 5-theme AA, 40-state pixel halo, multi-select, reduced motion & teardown', { timeout: 90_000 }, async t => {
  const chromePath = newestHeadlessChrome();
  assert.ok(fs.existsSync(chromePath), `headless Chrome missing: ${chromePath}`);

  const server = http.createServer((req, res) => {
    const name = new URL(req.url, 'http://x').pathname;
    const mime = { '/extras.css': 'text/css', '/extras.js': 'text/javascript' }[name];
    res.writeHead(200, { 'Content-Type': `${mime || 'text/html'}; charset=utf-8` });
    if (name === '/font-catalog') return res.end('{"families":[]}');
    if (name === '/needs') return res.end(JSON.stringify({ ok: true, threads: { 'sn-folder-needs': { n: 1, topics: ['Review cue'], shelf: 'snoozed' }, 'sd-folder-needs': { n: 1, topics: ['Review cue'], shelf: 'settled' } } }));
    if (name === '/state') return res.end('{"localEnvironmentId":"env"}');
    if (name !== '/' && !mime) return res.end('{}');
    res.end(mime ? fs.readFileSync(path.join(SRC, 'public', name.slice(1)), 'utf8').replace('const BASE = "http://127.0.0.1:8793/";', 'const BASE = location.origin + "/";') : PAGE);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));

  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 't3x-snoozed-settled-'));
  const chrome = spawn(chromePath, ['--headless', '--disable-gpu', `--user-data-dir=${profile}`, '--remote-debugging-port=0', 'about:blank'], { stdio: 'ignore' });
  const timer = setTimeout(() => chrome.kill('SIGKILL'), 85_000);
  let ws;
  try {
    let wsUrl;
    for (let i = 0; i < 100 && !wsUrl; i++) {
      await new Promise(r => setTimeout(r, 100));
      try {
        const [port] = fs.readFileSync(path.join(profile, 'DevToolsActivePort'), 'utf8').split('\n');
        wsUrl = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find(p => p.type === 'page')?.webSocketDebuggerUrl;
      } catch {}
    }
    assert.ok(wsUrl, 'no debugger page');
    ws = new WebSocket(wsUrl);
    await new Promise((resolve, reject) => { ws.addEventListener('open', resolve, { once: true }); ws.addEventListener('error', reject, { once: true }); });
    let id = 0;
    const pending = new Map();
    const errors = [];
    ws.addEventListener('message', e => {
      const m = JSON.parse(e.data);
      if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
      else if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails);
    });
    const send = (method, params = {}) => new Promise(resolve => { const n = ++id; pending.set(n, resolve); ws.send(JSON.stringify({ id: n, method, params })); });
    const ev = async expression => {
      const m = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
      assert.ok(!m.result?.exceptionDetails, JSON.stringify(m.result?.exceptionDetails));
      return m.result?.result?.value;
    };
    const frames = () => ev('new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => r(1))))');
    const setTheme = async themeKey => {
      const th = THEMES[themeKey];
      await ev(`(() => {
        const r = document.documentElement;
        r.classList.toggle('dark', ${Boolean(th.dark)});
        for (const [k, v] of Object.entries(${JSON.stringify(th.vars)})) r.style.setProperty(k, v);
        return 1;
      })()`);
      await frames();
    };

    await send('Runtime.enable');
    await send('Page.enable');
    await send('DOM.enable');
    await send('CSS.enable');
    await send('Emulation.setDeviceMetricsOverride', { width: 420, height: 1100, deviceScaleFactor: 2, mobile: false });
    await send('Page.navigate', { url: `http://127.0.0.1:${server.address().port}/` });
    assert.equal(await ev(`(async () => {
      for (let i = 0; i < 100; i++) {
        if (window.__T3X_PICK_TEST__?.openPanel && document.documentElement.hasAttribute('data-t3x-snoozed-hat') && document.documentElement.hasAttribute('data-t3x-settled-done')) return 'ready';
        await new Promise(r => setTimeout(r, 50));
      }
      return 'missing';
    })()`), 'ready');
    await setTheme('stockDark');
    const settleTransitions = selector => ev(`(async () => {
      const els = [...document.querySelectorAll(${JSON.stringify(selector)})];
      for (const el of els) void getComputedStyle(el).filter;
      for (let i = 0; i < 10; i++) {
        const anims = els.flatMap(el => el.getAnimations());
        if (!anims.length) break;
        await Promise.all(anims.map(a => a.finished.catch(() => {})));
        await new Promise(r => requestAnimationFrame(r));
      }
      return 1;
    })()`);
    await settleTransitions('#sn-rest .size-4, #sn-multi .size-4');

    await t.test('geometry, tight & outline clearance, folder active bar, 140px zero shift, and scope isolation', async () => {
      // 32 px tight (default tighter: true -> data-t3x-tight present)
      const tightGeo = await ev(`(() => {
        const row = document.getElementById('sn-rest');
        const rb = row.getBoundingClientRect();
        const wrap = row.querySelector(':scope > div > span:first-child');
        const wb = wrap.getBoundingClientRect();
        const bs = getComputedStyle(wrap, '::before');
        const as = getComputedStyle(wrap, '::after');
        const ico = wrap.querySelector('.size-4');
        const is = getComputedStyle(ico);
        const capTop = wb.top + parseFloat(bs.top);
        const capBottom = capTop + parseFloat(bs.height);
        const zzzTop = wb.top + parseFloat(as.top);
        const zzzRight = wb.left + parseFloat(as.left) + parseFloat(as.width);
        const titleLeft = row.querySelector('span.min-w-0.flex-1').getBoundingClientRect().left;
        return {
          rowH: Math.round(rb.height),
          capContent: bs.content,
          capTopOffset: +(capTop - rb.top).toFixed(2),
          capBottomMargin: +(rb.bottom - capBottom).toFixed(2),
          zzzContent: as.content,
          zzzTopOffset: +(zzzTop - rb.top).toFixed(2),
          zzzTitleGap: +(titleLeft - zzzRight).toFixed(2),
          icoOpacity: is.opacity,
          icoFilter: is.filter,
          workBefore: getComputedStyle(document.querySelector('#work-other > div > span:first-child'), '::before').content,
          normalBefore: getComputedStyle(document.querySelector('#normal-other > div > span:first-child'), '::before').content,
          normalBgImg: getComputedStyle(document.getElementById('normal-other')).backgroundImage,
        };
      })()`);
      assert.equal(tightGeo.rowH, 32, 'tight slim row should be 32px');
      assert.equal(tightGeo.capContent, '""');
      assert.ok(tightGeo.capTopOffset >= 0, `32px tight cap clipped at top: ${tightGeo.capTopOffset}`);
      assert.ok(tightGeo.capBottomMargin >= 10, `32px tight cap bottom margin too small: ${tightGeo.capBottomMargin}`);
      assert.equal(tightGeo.zzzContent, '""', 'snoozed slim icon row must paint still zzz ::after');
      assert.ok(tightGeo.zzzTopOffset >= 1, `32px tight zzz clipped at top: ${tightGeo.zzzTopOffset}`);
      assert.ok(tightGeo.zzzTitleGap >= 0.5, `32px tight zzz touched title: gap=${tightGeo.zzzTitleGap}`);
      assert.equal(tightGeo.icoOpacity, '0.4');
      assert.equal(tightGeo.icoFilter, 'grayscale(1)');
      assert.equal(tightGeo.workBefore, 'none', 'Working row must not receive nightcap or checkmark');
      assert.equal(tightGeo.normalBefore, 'none', 'Active row must not receive nightcap or checkmark');
      assert.equal(tightGeo.normalBgImg, 'none');

      // 36 px non-tight with outline marker
      const outlineGeo = await ev(`(() => {
        document.documentElement.removeAttribute('data-t3x-tight');
        document.documentElement.setAttribute('data-t3x-marker', 'outline');
        const row = document.getElementById('sn-active');
        const rb = row.getBoundingClientRect();
        const wrap = row.querySelector(':scope > div > span:first-child');
        const wb = wrap.getBoundingClientRect();
        const bs = getComputedStyle(wrap, '::before');
        const ico = wrap.querySelector('.size-4');
        const is = getComputedStyle(ico);
        const capTop = wb.top + parseFloat(bs.top);
        document.documentElement.setAttribute('data-t3x-tight', '');
        document.documentElement.setAttribute('data-t3x-marker', 'bar');
        return {
          rowH: Math.round(rb.height),
          capTopOffset: +(capTop - rb.top).toFixed(2),
          activeIcoOpacity: is.opacity,
          activeIcoFilter: is.filter,
        };
      })()`);
      assert.equal(outlineGeo.rowH, 36);
      assert.ok(outlineGeo.capTopOffset >= 2, `36px outline cap must clear 2px outline (${outlineGeo.capTopOffset})`);
      assert.equal(outlineGeo.activeIcoOpacity, '1', 'active snoozed row restores full-color icon');
      assert.equal(outlineGeo.activeIcoFilter, 'none');

      // Snoozed idle multi-select keeps exact 0.4 / grayscale(1) icon dimming; real hover & focus restore full color
      const snMulti = await ev(`(() => {
        const ico = document.querySelector('#sn-multi .size-4');
        const cs = getComputedStyle(ico);
        return { opacity: cs.opacity, filter: cs.filter };
      })()`);
      assert.equal(snMulti.opacity, '0.4');
      assert.equal(snMulti.filter, 'grayscale(1)');
      await ev(`document.getElementById('sn-rest').focus(); 1`);
      await settleTransitions('#sn-rest .size-4');
      const snFocus = await ev(`(() => {
        const cs = getComputedStyle(document.querySelector('#sn-rest .size-4'));
        const out = { opacity: cs.opacity, filter: cs.filter };
        document.getElementById('sn-rest').blur();
        return out;
      })()`);
      assert.equal(snFocus.opacity, '1', 'focused snoozed row restores full-color icon');
      assert.equal(snFocus.filter, 'none');
      await settleTransitions('#sn-rest .size-4');

      // Folder rows: ::before cue clears 3px ::after active bar
      const folder = await ev(`(() => {
        const sn = document.getElementById('sn-folder');
        const sd = document.getElementById('sd-folder');
        const snB = getComputedStyle(sn, '::before');
        const snA = getComputedStyle(sn, '::after');
        const sdB = getComputedStyle(sd, '::before');
        return {
          snCap: snB.content, snLeft: parseFloat(snB.left), snBar: snA.content, snBarW: parseFloat(snA.width),
          sdCheck: sdB.content, sdLeft: parseFloat(sdB.left),
        };
      })()`);
      assert.equal(folder.snCap, '""');
      assert.equal(folder.snLeft, 9);
      assert.equal(folder.snBar, '""', 'active bar ::after stays intact on folder row');
      assert.equal(folder.snBarW, 3);
      assert.equal(folder.sdCheck, '""');
      assert.equal(folder.sdLeft, 11);

      // 140 px narrow with-icon & iconless: 0.00 px width/position shift on ON vs OFF + clear left margin
      const narrow = await ev(`(() => {
        const rows = [...document.querySelectorAll('#narrow [data-testid="sidebar-row-slim"]')];
        const rect = el => { const r = el.getBoundingClientRect(); return { x: +r.x.toFixed(2), w: +r.width.toFixed(2) }; };
        const snap = () => rows.map(r => ({
          id: r.id,
          rowW: Math.round(r.getBoundingClientRect().width),
          title: rect(r.querySelector('span.min-w-0.flex-1')),
          slot: rect(r.querySelector('span.ml-auto')),
        }));
        const on = snap();
        const iconlessCues = ['n-sn-nil', 'n-sd-nil'].map(id => {
          const r = document.getElementById(id);
          const w = r.querySelector('div > span:first-child');
          const bs = getComputedStyle(w, '::before');
          const rb = r.getBoundingClientRect();
          const wb = w.getBoundingClientRect();
          const tb = r.querySelector('span.min-w-0.flex-1').getBoundingClientRect();
          const left = +(wb.left + parseFloat(bs.left) - rb.left).toFixed(2);
          const right = +(left + parseFloat(bs.width)).toFixed(2);
          return { id, content: bs.content, left, right, titleLeft: +(tb.left - rb.left).toFixed(2) };
        });
        document.documentElement.removeAttribute('data-t3x-snoozed-hat');
        document.documentElement.removeAttribute('data-t3x-settled-done');
        const off = snap();
        document.documentElement.setAttribute('data-t3x-snoozed-hat', '');
        document.documentElement.setAttribute('data-t3x-settled-done', '');
        const maxDelta = on.reduce((acc, row, i) => {
          const o = off[i];
          return Math.max(acc, Math.abs(row.title.x - o.title.x), Math.abs(row.title.w - o.title.w), Math.abs(row.slot.x - o.slot.x), Math.abs(row.slot.w - o.slot.w));
        }, 0);
        return { rowWs: on.map(x => x.rowW), maxDelta, iconlessCues };
      })()`);
      assert.deepEqual(narrow.rowWs, [140, 140, 140, 140]);
      assert.equal(narrow.maxDelta, 0, 'toggling cues must shift title/slot by 0.00 px');
      for (const cue of narrow.iconlessCues) {
        assert.equal(cue.content, '""', `${cue.id} must paint iconless cue`);
        assert.ok(cue.left >= 4, `${cue.id} left ${cue.left} must clear 3px bar`);
        assert.ok(cue.right < cue.titleLeft, `${cue.id} right ${cue.right} must clear title at ${cue.titleLeft}`);
      }
    });

    await t.test('Needs you bottom lane keeps folder nightcap & checkmark centered on the title and preserves active marker', async () => {
      const rows = await ev(`(async () => {
        const needsIds = ['sn-folder-needs', 'sd-folder-needs'];
        for (let i = 0; i < 100 && !needsIds.every(id => document.getElementById(id).parentElement.hasAttribute('data-t3x-needs')); i++) {
          await new Promise(r => setTimeout(r, 50));
        }
        return ['sn-folder', 'sn-folder-needs', 'sd-folder', 'sd-folder-needs'].map(id => {
          const row = document.getElementById(id);
          const r = row.getBoundingClientRect();
          const title = row.querySelector('span.min-w-0.flex-1').getBoundingClientRect();
          const cue = getComputedStyle(row, '::before');
          const bar = getComputedStyle(row, '::after');
          return {
            id,
            needs: row.parentElement.getAttribute('data-t3x-needs'),
            rowHeight: Math.round(r.height),
            titleCenter: +(title.y + title.height / 2 - r.y).toFixed(2),
            cueCenter: +parseFloat(cue.top).toFixed(2),
            cueContent: cue.content,
            barContent: bar.content,
            barWidth: parseFloat(bar.width),
          };
        });
      })()`);
      for (const row of rows) {
        const isNeeds = row.id.endsWith('-needs');
        assert.equal(row.needs, isNeeds ? '1' : null, `${row.id} needs state`);
        assert.equal(row.rowHeight, isNeeds ? 58 : 36, `${row.id} expected height`);
        assert.equal(row.cueContent, '""', `${row.id} cue must paint`);
        assert.ok(Math.abs(row.cueCenter - row.titleCenter) <= 0.5, `${row.id}: cue center ${row.cueCenter} drifted from title center ${row.titleCenter}`);
        if (row.id.startsWith('sn-folder')) {
          assert.equal(row.barContent, '""', `${row.id} active marker ::after must render`);
          assert.equal(row.barWidth, 3, `${row.id} active marker width`);
        }
      }
    });

    await t.test('one-row titles visible numeric & model suffixes match resting settled title and yield on hover/focus/active/multi-select', async () => {
      for (const themeKey of ['stockLight', 'stockDark']) {
        await setTheme(themeKey);
        await ev(`(() => {
          const next = JSON.stringify({ oneRowTitles: true, snoozedHat: true, settledDone: true });
          localStorage.setItem('t3x:settings:v1', next);
          window.dispatchEvent(new StorageEvent('storage', { key: 't3x:settings:v1', newValue: next }));
          return 1;
        })()`);
        await frames();
        for (const [id, wantSfx] of [['sd-sfx-num', '(23)'], ['sd-sfx-model', '(GPT-6-Astra)'], ['sd-folder-sfx', '(14)']]) {
          const rest = await ev(`(() => {
            const row = document.getElementById(${JSON.stringify(id)});
            const title = row.querySelector('span.min-w-0.flex-1');
            const sfx = row.querySelector('span[data-t3x="sfx"]');
            const ts = getComputedStyle(title);
            const ss = sfx ? getComputedStyle(sfx) : null;
            const c = document.createElement('canvas'); c.width = 1; c.height = 1;
            const ctx = c.getContext('2d');
            ctx.fillStyle = getComputedStyle(row).getPropertyValue('--secondary-label').trim();
            ctx.fillRect(0, 0, 1, 1);
            const secCss = 'rgb(' + [...ctx.getImageData(0, 0, 1, 1).data.slice(0, 3)].join(', ') + ')';
            return {
              hasSfx: Boolean(sfx), hidden: sfx?.hidden ?? true, text: sfx?.textContent ?? '',
              titleColor: ts.color, titleWeight: ts.fontWeight,
              sfxColor: ss?.color ?? null, sfxWeight: ss?.fontWeight ?? null,
              secCss,
            };
          })()`);
          assert.equal(rest.hasSfx, true, `${themeKey}/${id}: suffix element must exist`);
          assert.equal(rest.hidden, false, `${themeKey}/${id}: suffix must be visible at 140px`);
          assert.equal(rest.text, wantSfx);
          assert.equal(rest.titleWeight, '400', `${themeKey}/${id}: rest title weight`);
          assert.equal(rest.sfxWeight, rest.titleWeight, `${themeKey}/${id}: suffix weight must match rest title`);
          assert.equal(rest.sfxColor, rest.titleColor, `${themeKey}/${id}: suffix color must match rest title`);
          assert.notEqual(rest.sfxColor, rest.secCss, `${themeKey}/${id}: suffix must override native --secondary-label at rest`);

          // Hover yields cleanly on both title and suffix
          const box = await ev(`(() => { const r = document.getElementById(${JSON.stringify(id)}).getBoundingClientRect(); return { x: Math.round(r.x + 40), y: Math.round(r.y + r.height / 2) }; })()`);
          await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: box.x, y: box.y });
          await frames();
          const hov = await ev(`(() => {
            const row = document.getElementById(${JSON.stringify(id)});
            const ts = getComputedStyle(row.querySelector('span.min-w-0.flex-1'));
            const ss = getComputedStyle(row.querySelector('span[data-t3x="sfx"]'));
            return { titleColor: ts.color, titleWeight: ts.fontWeight, sfxColor: ss.color, sfxWeight: ss.fontWeight };
          })()`);
          await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 390, y: 1080 });
          await frames();
          assert.equal(hov.titleWeight, '500', `${themeKey}/${id}: hover yields title weight`);
          assert.equal(hov.sfxWeight, '500', `${themeKey}/${id}: hover yields suffix weight`);
          assert.equal(hov.sfxColor, hov.titleColor, `${themeKey}/${id}: hover keeps title & suffix color matched`);
          assert.notEqual(hov.sfxColor, rest.sfxColor, `${themeKey}/${id}: hover yields rest color`);

          // Focus, active, and multi-select all yield cleanly on both title and suffix
          const statesYield = await ev(`(() => {
            const row = document.getElementById(${JSON.stringify(id)});
            const title = row.querySelector('span.min-w-0.flex-1');
            const sfx = row.querySelector('span[data-t3x="sfx"]');
            const snap = () => ({ tW: getComputedStyle(title).fontWeight, sW: getComputedStyle(sfx).fontWeight, tC: getComputedStyle(title).color, sC: getComputedStyle(sfx).color });
            row.focus();
            const focused = snap();
            row.blur();
            const origCls = row.className;
            row.setAttribute('aria-current', 'page');
            row.className = 'group/sidebar-row relative w-full cursor-pointer overflow-hidden rounded-md text-left outline-none select-none flex h-9 items-center gap-2.5 px-2.5 bg-sidebar-row-active text-sidebar-foreground';
            const active = snap();
            row.removeAttribute('aria-current');
            row.className = 'group/sidebar-row relative w-full cursor-pointer overflow-hidden rounded-md text-left outline-none select-none flex h-9 items-center gap-2.5 px-2.5 bg-sidebar-row-selected text-sidebar-foreground';
            const selected = snap();
            row.className = origCls;
            return { focused, active, selected };
          })()`);
          for (const [label, st] of Object.entries(statesYield)) {
            assert.notEqual(st.sW, '400', `${themeKey}/${id}/${label}: suffix must yield resting 400 weight`);
            assert.equal(st.sC, st.tC, `${themeKey}/${id}/${label}: suffix color must match title`);
          }
        }
      }
      await setTheme('stockDark');
    });

    await t.test('real PNG artwork proof: all three SVG cues actually paint distinct pixels on screen', async () => {
      await setTheme('stockDark');
      await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 390, y: 880 });
      await frames();

      // 1. Snoozed nightcap paints indigo + cream pixels above #sn-rest's project icon
      const snBox = await ev(`(() => {
        const w = document.querySelector('#sn-rest > div > span:first-child').getBoundingClientRect();
        return { x: Math.floor(w.x - 4), y: Math.floor(w.y - 9), w: 26, h: 22 };
      })()`);
      const snOnShot = await send('Page.captureScreenshot', { format: 'png', clip: { x: snBox.x, y: snBox.y, width: snBox.w, height: snBox.h, scale: 1 } });
      await ev(`document.documentElement.removeAttribute('data-t3x-snoozed-hat'); 1`);
      await frames();
      const snOffShot = await send('Page.captureScreenshot', { format: 'png', clip: { x: snBox.x, y: snBox.y, width: snBox.w, height: snBox.h, scale: 1 } });
      await ev(`document.documentElement.setAttribute('data-t3x-snoozed-hat', ''); 1`);
      await settleTransitions('#sn-rest .size-4');
      const snOn = decodePng(Buffer.from(snOnShot.result.data, 'base64'));
      const snOff = decodePng(Buffer.from(snOffShot.result.data, 'base64'));
      let capChanged = 0, indigoPx = 0, creamPx = 0;
      for (let y = 0; y < snOn.height; y++) {
        for (let x = 0; x < snOn.width; x++) {
          const p1 = snOn.pixel(x, y), p2 = snOff.pixel(x, y);
          if (maxDiff(p1, p2) >= 25) capChanged++;
          if (p1[2] > p1[0] + 25 && p1[2] > 90 && p1[0] < 110) indigoPx++;
          if (p1[0] > 180 && p1[1] > 170 && p1[2] > 140) creamPx++;
        }
      }
      assert.ok(capChanged >= 40, `nightcap artwork did not paint enough pixels (${capChanged})`);
      assert.ok(indigoPx >= 15, `nightcap missing twilight-indigo pixels (${indigoPx})`);
      assert.ok(creamPx >= 15, `nightcap missing warm-cream stripe/cuff/pom pixels (${creamPx})`);

      // 1b. Snoozed zzz ::after paints distinct ascending Z pixels in the upper-right pocket above the cap's tail
      const zzzBox = await ev(`(() => {
        const w = document.querySelector('#sn-rest > div > span:first-child').getBoundingClientRect();
        return { x: Math.floor(w.x + 14), y: Math.floor(w.y - 7), w: 12, h: 11 };
      })()`);
      const zzzOnShot = await send('Page.captureScreenshot', { format: 'png', clip: { x: zzzBox.x, y: zzzBox.y, width: zzzBox.w, height: zzzBox.h, scale: 1 } });
      await ev(`(() => {
        let s = document.getElementById('sn-hide-zzz');
        if (!s) { s = document.createElement('style'); s.id = 'sn-hide-zzz'; document.head.appendChild(s); }
        s.textContent = '#sn-rest > div > span::after { display: none !important; }';
        return 1;
      })()`);
      await frames();
      const zzzOffShot = await send('Page.captureScreenshot', { format: 'png', clip: { x: zzzBox.x, y: zzzBox.y, width: zzzBox.w, height: zzzBox.h, scale: 1 } });
      await ev(`document.getElementById('sn-hide-zzz').textContent = ''; 1`);
      await frames();
      const zzzOn = decodePng(Buffer.from(zzzOnShot.result.data, 'base64'));
      const zzzOff = decodePng(Buffer.from(zzzOffShot.result.data, 'base64'));
      let zzzChanged = 0;
      for (let y = 0; y < zzzOn.height; y++) {
        for (let x = 0; x < zzzOn.width; x++) {
          if (maxDiff(zzzOn.pixel(x, y), zzzOff.pixel(x, y)) >= 35) zzzChanged++;
        }
      }
      assert.ok(zzzChanged >= 20, `snoozed zzz artwork did not paint enough pixels (${zzzChanged})`);

      // 2. Settled rest check-circle paints --t3x-done-ink pixels inside #sd-rest's 16x16 icon slot (while .size-4 has opacity: 0)
      const sdBox = await ev(`(() => {
        const w = document.querySelector('#sd-rest > div > span:first-child').getBoundingClientRect();
        return { x: Math.floor(w.x), y: Math.floor(w.y), w: Math.ceil(w.width), h: Math.ceil(w.height) };
      })()`);
      const sdOnShot = await send('Page.captureScreenshot', { format: 'png', clip: { x: sdBox.x, y: sdBox.y, width: sdBox.w, height: sdBox.h, scale: 1 } });
      const sdBg = await ev(`(() => {
        const r = document.getElementById('sd-rest').getBoundingClientRect();
        return { x: Math.floor(r.x + r.width - 50), y: Math.floor(r.y + r.height / 2) };
      })()`);
      const sdBgShot = await send('Page.captureScreenshot', { format: 'png', clip: { x: sdBg.x, y: sdBg.y, width: 2, height: 2, scale: 1 } });
      const sdOn = decodePng(Buffer.from(sdOnShot.result.data, 'base64'));
      const sdSurf = decodePng(Buffer.from(sdBgShot.result.data, 'base64')).pixel(0, 0);
      let checkPx = 0;
      for (let y = 0; y < sdOn.height; y++) {
        for (let x = 0; x < sdOn.width; x++) {
          const p = sdOn.pixel(x, y);
          // Sage check-circle pixel: bright and green-leaning vs dark sidebar wash
          if (maxDiff(p, sdSurf) >= 40 && p[1] >= p[0] && p[1] >= p[2]) checkPx++;
        }
      }
      assert.ok(checkPx >= 30, `settled check-circle artwork did not paint enough sage pixels (${checkPx})`);

      // 3. Settled hover corner check ::after paints --t3x-done-ink pixels over the opaque halo on #px-settled
      const pxBox = await ev(`(() => {
        const row = document.getElementById('px-settled');
        const rr = row.getBoundingClientRect();
        const wr = row.querySelector('div > span:first-child').getBoundingClientRect();
        return { rx: Math.round(rr.x + 120), ry: Math.round(rr.y + rr.height / 2), x: Math.floor(wr.x + wr.width - 7), y: Math.floor(wr.y + wr.height - 8), w: 12, h: 12 };
      })()`);
      await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: pxBox.rx, y: pxBox.ry });
      await frames();
      const cornerOnShot = await send('Page.captureScreenshot', { format: 'png', clip: { x: pxBox.x, y: pxBox.y, width: pxBox.w, height: pxBox.h, scale: 1 } });
      await ev(`(() => {
        let s = document.getElementById('px-hide-after');
        if (!s) { s = document.createElement('style'); s.id = 'px-hide-after'; document.head.appendChild(s); }
        s.textContent = '#px-settled > div > span::after { display: none !important; }';
        return 1;
      })()`);
      await frames();
      const cornerOffShot = await send('Page.captureScreenshot', { format: 'png', clip: { x: pxBox.x, y: pxBox.y, width: pxBox.w, height: pxBox.h, scale: 1 } });
      await ev(`document.getElementById('px-hide-after').textContent = ''; 1`);
      await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 390, y: 880 });
      await frames();
      const cornerOn = decodePng(Buffer.from(cornerOnShot.result.data, 'base64'));
      const cornerOff = decodePng(Buffer.from(cornerOffShot.result.data, 'base64'));
      let cornerChanged = 0;
      for (let y = 0; y < cornerOn.height; y++) {
        for (let x = 0; x < cornerOn.width; x++) {
          if (maxDiff(cornerOn.pixel(x, y), cornerOff.pixel(x, y)) >= 40) cornerChanged++;
        }
      }
      assert.ok(cornerChanged >= 40, `settled corner check artwork did not paint enough pixels (${cornerChanged})`);
    });

    await t.test('prefers-reduced-motion disables snoozed icon transition', async () => {
      await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
      await frames();
      const dur = await ev(`getComputedStyle(document.querySelector('#sn-rest .size-4')).transitionDuration`);
      await send('Emulation.setEmulatedMedia', { features: [] });
      await frames();
      assert.equal(dur, '0s');
    });

    await t.test('multi-select settled rows preserve Nightly idle opacity 0.4 + grayscale(1) identically ON vs OFF', async () => {
      const multi = await ev(`(() => {
        const row = document.getElementById('sd-multi');
        const wrap = row.querySelector('div > span:first-child');
        const ico = wrap.querySelector('.size-4');
        const snap = () => {
          const ws = getComputedStyle(wrap), is = getComputedStyle(ico);
          return {
            wrapOpacity: ws.opacity, wrapFilter: ws.filter,
            icoOpacity: is.opacity, icoFilter: is.filter,
            before: getComputedStyle(wrap, '::before').content,
            after: getComputedStyle(wrap, '::after').content,
          };
        };
        const on = snap();
        document.documentElement.removeAttribute('data-t3x-settled-done');
        const off = snap();
        document.documentElement.setAttribute('data-t3x-settled-done', '');
        return {
          on, off,
          iconlessBefore: getComputedStyle(document.querySelector('#sd-iconless-multi > div > span:first-child'), '::before').content,
          folderBefore: getComputedStyle(document.getElementById('sd-folder-multi'), '::before').content,
        };
      })()`);
      assert.deepEqual(multi.on, multi.off, 'multi-selected settled slim row must be identical ON vs OFF');
      assert.equal(multi.on.wrapOpacity, '0.4');
      assert.equal(multi.on.wrapFilter, 'grayscale(1)');
      assert.equal(multi.on.before, 'none');
      assert.equal(multi.on.after, 'none');
      assert.equal(multi.iconlessBefore, 'none');
      assert.equal(multi.folderBefore, 'none');
    });

    await t.test('5-theme AA rest title & badge contrast plus 40-state real-pixel halo probe (0 icon bleed)', async () => {
      const states = [
        { name: 'hover-real', hover: true, focus: false, highlight: false, active: false },
        { name: 'focus-plain-real', hover: false, focus: true, highlight: false, active: false },
        { name: 'focus-highlight', hover: false, focus: true, highlight: true, active: false },
        { name: 'focus+hover-real', hover: true, focus: true, highlight: false, active: false },
        { name: 'active', hover: false, focus: false, highlight: false, active: true },
        { name: 'active+hover-real', hover: true, focus: false, highlight: false, active: true },
        { name: 'active+focus-real', hover: false, focus: true, highlight: false, active: true },
        { name: 'active+hover+focus-real', hover: true, focus: true, highlight: false, active: true },
      ];
      // Use non-tight 36px for exact pixel coordinates on #px-settled
      await ev(`document.documentElement.removeAttribute('data-t3x-tight'); 1`);
      let totalChecks = 0;

      for (const themeKey of Object.keys(THEMES)) {
        await setTheme(themeKey);
        await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 390, y: 880 });
        await ev(`document.getElementById('px-settled').blur(); 1`);
        await frames();

        // Rest title contrast (beating (0,4,0) .settled-secondary), clean upright un-struck, and badge contrast
        const restAudit = await ev(`(() => {
          const row = document.getElementById('sd-rest');
          const rs = getComputedStyle(row);
          const title = row.querySelector('span.min-w-0.flex-1');
          const ts = getComputedStyle(title);
          const c = document.createElement('canvas'); c.width = 1; c.height = 1;
          const ctx = c.getContext('2d', { willReadFrequently: true });
          const toRgb = (col, bg = null) => {
            ctx.clearRect(0, 0, 1, 1);
            if (bg) { ctx.fillStyle = bg; ctx.fillRect(0, 0, 1, 1); }
            ctx.fillStyle = col; ctx.fillRect(0, 0, 1, 1);
            return [...ctx.getImageData(0, 0, 1, 1).data.slice(0, 3)];
          };
          const sideRgb = toRgb(rs.getPropertyValue('--sidebar').trim());
          const sideCss = 'rgb(' + sideRgb.join(',') + ')';
          const washRgb = toRgb(rs.getPropertyValue('--t3x-done-wash').trim(), sideCss);
          const titleRgb = toRgb(ts.color, sideCss);
          const secRgb = toRgb(rs.getPropertyValue('--secondary-label').trim(), sideCss);
          const doneInk = toRgb(rs.getPropertyValue('--t3x-done-ink').trim(), sideCss);
          const hoverRgb = toRgb(rs.getPropertyValue('--contrast-sidebar-row-hover').trim(), sideCss);
          const activeRgb = toRgb(rs.getPropertyValue('--contrast-sidebar-row-active').trim(), sideCss);
          const hdrBtn = document.getElementById('sd-hdr-btn');
          const hs = getComputedStyle(hdrBtn);
          const hdrBgRgb = toRgb(hs.backgroundColor, sideCss);
          const hdrFgRgb = toRgb(hs.color, 'rgb(' + hdrBgRgb.join(',') + ')');
          return {
            washBgImg: rs.backgroundImage,
            railShadow: rs.boxShadow,
            fontWeight: ts.fontWeight,
            fontStyle: ts.fontStyle,
            textDeco: ts.textDecorationLine,
            titleRgb, secRgb, washRgb, sideRgb, doneInk, hoverRgb, activeRgb,
            hdrBgRgb, hdrFgRgb,
          };
        })()`);
        assert.match(restAudit.washBgImg, /linear-gradient/, `${themeKey}: settled rest row must carry sage wash`);
        assert.match(restAudit.railShadow, /inset/, `${themeKey}: settled rest row must carry 2px inset sage rail`);
        assert.match(restAudit.railShadow, /2px/, `${themeKey}: settled rail must be 2px`);
        assert.equal(restAudit.fontWeight, '400');
        assert.equal(restAudit.fontStyle, 'normal');
        assert.equal(restAudit.textDeco, 'none', 'settled title must remain clean and un-struck');
        assert.notDeepEqual(restAudit.titleRgb, restAudit.secRgb, `${themeKey}: settled rest title must override (0,4,0) text-secondary-label`);
        const titleCr = contrastRatio(restAudit.titleRgb, restAudit.washRgb);
        assert.ok(titleCr >= 4.66, `${themeKey}: settled title contrast ${titleCr.toFixed(2)}:1 below 4.66:1`);
        const hdrCr = contrastRatio(restAudit.hdrFgRgb, restAudit.hdrBgRgb);
        assert.ok(hdrCr >= 4.5, `${themeKey}: sage settled header contrast ${hdrCr.toFixed(2)}:1 below WCAG AA 4.5:1`);
        const dG = restAudit.hdrBgRgb[1] - restAudit.sideRgb[1];
        const dR = restAudit.hdrBgRgb[0] - restAudit.sideRgb[0];
        const dB = restAudit.hdrBgRgb[2] - restAudit.sideRgb[2];
        assert.ok(dG > dR && dG > dB, `${themeKey}: settled header band must shift green relative to sidebar (hdr=${restAudit.hdrBgRgb} vs side=${restAudit.sideRgb})`);
        for (const [surfName, surfRgb] of [['sidebar', restAudit.sideRgb], ['hover', restAudit.hoverRgb], ['active', restAudit.activeRgb]]) {
          const bCr = contrastRatio(restAudit.doneInk, surfRgb);
          assert.ok(bCr >= 4.5, `${themeKey} ${surfName}: badge contrast ${bCr.toFixed(2)}:1 below 4.5:1`);
        }

        // 8 real states x 2 icon colors (blue vs purple) -> real PNG pixel sampling
        for (const st of states) {
          const sample = async icoCls => {
            await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 390, y: 1080 });
            const box = await ev(`(() => {
              const row = document.getElementById('px-settled');
              row.blur();
              const base = 'group/sidebar-row relative w-full cursor-pointer overflow-hidden rounded-md text-left outline-none select-none flex h-9 items-center gap-2.5 px-2.5';
              if (${st.active}) {
                row.setAttribute('aria-current', 'page');
                row.className = base + ' bg-sidebar-row-active text-sidebar-foreground';
              } else {
                row.removeAttribute('aria-current');
                row.className = base + ' settled-secondary text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground' + (${st.highlight} ? ' bg-sidebar-row-hover' : '');
              }
              row.querySelector('.size-4').className = 'size-4 p-ico ${icoCls}';
              if (${st.focus}) row.focus();
              const rr = row.getBoundingClientRect();
              const wr = row.querySelector('div > span:first-child').getBoundingClientRect();
              return { rx: rr.x, ry: rr.y, rw: rr.width, rh: rr.height, wx: wr.x, wy: wr.y, ww: wr.width, wh: wr.height };
            })()`);
            if (st.hover) {
              await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: Math.round(box.rx + 120), y: Math.round(box.ry + box.rh / 2) });
            }
            await frames();
            const shot = await send('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, width: 280, height: 60, scale: 1 } });
            assert.ok(shot.result?.data, `Page.captureScreenshot failed: ${JSON.stringify(shot)}`);
            const png = decodePng(Buffer.from(shot.result.data, 'base64'));
            const bx = box.wx + box.ww - 6.5;
            const by = box.wy + box.wh - 7.5;
            const rowPx = png.pixel((box.wx + box.ww + 6) * 2, (box.ry + box.rh / 2) * 2);
            let tickCutout = null, bestDist = 999;
            for (let py = Math.round((by + 2) * 2); py <= Math.round((by + 8) * 2); py++) {
              for (let px = Math.round((bx + 2) * 2); px <= Math.round((bx + 8) * 2); px++) {
                const p = png.pixel(px, py);
                const d = maxDiff(p, rowPx);
                if (d < bestDist) { bestDist = d; tickCutout = p; }
              }
            }
            await ev(`(() => {
              let s = document.getElementById('px-hide-after');
              if (!s) { s = document.createElement('style'); s.id = 'px-hide-after'; document.head.appendChild(s); }
              s.textContent = '#px-settled > div > span::after { display: none !important; }';
              return 1;
            })()`);
            await frames();
            const shotHalo = await send('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, width: 280, height: 60, scale: 1 } });
            await ev(`document.getElementById('px-hide-after').textContent = ''; 1`);
            const pngHalo = decodePng(Buffer.from(shotHalo.result.data, 'base64'));
            const haloOverIcon = pngHalo.pixel((bx + 2.5) * 2, (by + 2.5) * 2);
            return { haloOverIcon, tickCutout, rowPx };
          };
          const blue = await sample('ico-blue');
          const purple = await sample('ico-purple');
          const haloDelta = Math.max(maxDiff(blue.haloOverIcon, blue.rowPx), maxDiff(purple.haloOverIcon, purple.rowPx));
          const tickDelta = Math.max(maxDiff(blue.tickCutout, blue.rowPx), maxDiff(purple.tickCutout, purple.rowPx));
          const iconDelta = Math.max(maxDiff(blue.haloOverIcon, purple.haloOverIcon), maxDiff(blue.tickCutout, purple.tickCutout));
          assert.ok(haloDelta <= 1, `${themeKey}/${st.name}: halo ${blue.haloOverIcon} drifted from row ${blue.rowPx} (delta=${haloDelta})`);
          assert.ok(tickDelta <= 2, `${themeKey}/${st.name}: tick cutout ${blue.tickCutout} drifted from row ${blue.rowPx} (delta=${tickDelta})`);
          assert.equal(iconDelta, 0, `${themeKey}/${st.name}: icon bled through halo (blue=${blue.haloOverIcon}/${blue.tickCutout} vs purple=${purple.haloOverIcon}/${purple.tickCutout})`);
          totalChecks++;
        }
      }
      assert.equal(totalChecks, 40, 'must complete all 40 theme x state real-pixel halo checks');
      await ev(`document.documentElement.setAttribute('data-t3x-tight', ''); 1`);
      await setTheme('stockDark');
    });

    await t.test('panel switches are independent, sync across windows via storage event, reset cleanly, and teardown strips attributes', async () => {
      const panelInfo = await ev(`(() => {
        window.__T3X_PICK_TEST__.openPanel(document.getElementById('anchor'));
        const det = document.querySelector('[data-t3x="pop"] details.t3x-more');
        if (det) det.open = true;
        const wk = document.querySelector('[data-focus="sw-workingHeader"]');
        const sn = document.querySelector('[data-focus="sw-snoozedHat"]');
        const sd = document.querySelector('[data-focus="sw-settledDone"]');
        const rows = [...document.querySelectorAll('[data-t3x="pop"] .t3x-switch')].map(el => el.getAttribute('data-focus'));
        return {
          wkIdx: rows.indexOf('sw-workingHeader'),
          snIdx: rows.indexOf('sw-snoozedHat'),
          sdIdx: rows.indexOf('sw-settledDone'),
          snText: sn?.closest('.t3x-set')?.textContent || '',
          sdText: sd?.closest('.t3x-set')?.textContent || '',
          snChecked: sn?.getAttribute('aria-checked'),
          sdChecked: sd?.getAttribute('aria-checked'),
        };
      })()`);
      assert.equal(panelInfo.snIdx, panelInfo.wkIdx + 1, 'Nightcaps switch must sit right below Stronger section headers');
      assert.equal(panelInfo.sdIdx, panelInfo.snIdx + 1, 'Checkmarks switch must sit right below Nightcaps switch');
      assert.match(panelInfo.snText, /Nightcaps on snoozed threads/);
      assert.match(panelInfo.snText, /A little striped nightcap and tiny zzz on each snoozed thread's icon; titles stay untouched\./);
      assert.match(panelInfo.sdText, /Checkmarks on settled threads/);
      assert.match(panelInfo.sdText, /A green done section with solid checkmarks and a soft sage tint; hover reveals the project icon with a corner check\./);
      assert.equal(panelInfo.snChecked, 'true');
      assert.equal(panelInfo.sdChecked, 'true');

      // Toggle snoozedHat OFF: nightcap and zzz disappear, settled checkmarks & wash stay ON
      await ev(`document.querySelector('[data-focus="sw-snoozedHat"]').click(); 1`);
      await frames();
      const afterHatOff = await ev(`({
        hatAttr: document.documentElement.hasAttribute('data-t3x-snoozed-hat'),
        settledAttr: document.documentElement.hasAttribute('data-t3x-settled-done'),
        snBefore: getComputedStyle(document.querySelector('#sn-rest > div > span:first-child'), '::before').content,
        snAfter: getComputedStyle(document.querySelector('#sn-rest > div > span:first-child'), '::after').content,
        sdBefore: getComputedStyle(document.querySelector('#sd-rest > div > span:first-child'), '::before').content,
        sdBgImg: getComputedStyle(document.getElementById('sd-rest')).backgroundImage,
      })`);
      assert.equal(afterHatOff.hatAttr, false);
      assert.equal(afterHatOff.settledAttr, true);
      assert.equal(afterHatOff.snBefore, 'none');
      assert.equal(afterHatOff.snAfter, 'none');
      assert.equal(afterHatOff.sdBefore, '""');
      assert.match(afterHatOff.sdBgImg, /linear-gradient/);

      // Toggle settledDone OFF too: settled checkmarks, wash, rail & green header revert cleanly (even with workingHeader ON)
      const hdrGreenBg = await ev(`getComputedStyle(document.getElementById('sd-hdr-btn')).backgroundColor`);
      await ev(`document.querySelector('[data-focus="sw-settledDone"]').click(); 1`);
      await frames();
      const afterBothOff = await ev(`({
        workingAttr: document.documentElement.hasAttribute('data-t3x-working'),
        settledAttr: document.documentElement.hasAttribute('data-t3x-settled-done'),
        sdBefore: getComputedStyle(document.querySelector('#sd-rest > div > span:first-child'), '::before').content,
        sdBgImg: getComputedStyle(document.getElementById('sd-rest')).backgroundImage,
        sdShadow: getComputedStyle(document.getElementById('sd-rest')).boxShadow,
        hdrBgOff: getComputedStyle(document.getElementById('sd-hdr-btn')).backgroundColor,
      })`);
      assert.equal(afterBothOff.workingAttr, true);
      assert.equal(afterBothOff.settledAttr, false);
      assert.equal(afterBothOff.sdBefore, 'none');
      assert.equal(afterBothOff.sdBgImg, 'none');
      assert.equal(afterBothOff.sdShadow, 'none');
      assert.notEqual(afterBothOff.hdrBgOff, hdrGreenBg, 'turning settledDone off reverts Settled header from green to neutral');

      // Cross-window storage event turns snoozedHat back ON while keeping settledDone OFF
      await ev(`(() => {
        const next = JSON.stringify({ snoozedHat: true, settledDone: false });
        localStorage.setItem('t3x:settings:v1', next);
        window.dispatchEvent(new StorageEvent('storage', { key: 't3x:settings:v1', newValue: next }));
        return 1;
      })()`);
      await frames();
      assert.deepEqual(await ev(`({
        hat: document.documentElement.hasAttribute('data-t3x-snoozed-hat'),
        settled: document.documentElement.hasAttribute('data-t3x-settled-done'),
      })`), { hat: true, settled: false });

      // Reset defaults restores both ON
      await ev(`document.querySelector('[data-focus="reset"]').click(); 1`);
      await frames();
      assert.deepEqual(await ev(`({
        hat: document.documentElement.hasAttribute('data-t3x-snoozed-hat'),
        settled: document.documentElement.hasAttribute('data-t3x-settled-done'),
      })`), { hat: true, settled: true });

      // Teardown removes both attributes cleanly
      await ev(`window.t3xTeardown(); 1`);
      await frames();
      assert.deepEqual(await ev(`({
        hat: document.documentElement.hasAttribute('data-t3x-snoozed-hat'),
        settled: document.documentElement.hasAttribute('data-t3x-settled-done'),
        cspViolations: window.__CSP_VIOLATIONS,
      })`), { hat: false, settled: false, cspViolations: [] });
    });

    assert.deepEqual(errors, []);
  } finally {
    clearTimeout(timer);
    try { ws?.close(); } catch {}
    chrome.kill('SIGKILL');
    await new Promise(resolve => {
      if (chrome.exitCode !== null || chrome.signalCode !== null) resolve();
      else { chrome.once('exit', resolve); setTimeout(resolve, 3000); }
    });
    server.close();
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
  }
});
