// Nightly 6171 wrapped the sidebar footer's ul[data-slot="sidebar-menu"] in a div.drag-region
// and uses logical ms-auto (rather than ml-auto) on the right-aligned update button.
// Verify the bottom-left ✦ add-ons button mounts inside the wrapped menu, stays on the left
// before ms-auto/ml-auto items, keeps no-drag hit-testing, and opens the Add-ons panel on click.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const SRC = fileURLToPath(new URL('..', import.meta.url));
const JS = fs.readFileSync(path.join(SRC, 'public/extras.js'), 'utf8');
const CSS = fs.readFileSync(path.join(SRC, 'public/extras.css'), 'utf8');

function newestHeadlessChrome() {
  const base = path.join(os.homedir(), '.t3/tools/chrome-headless-shell/mac-arm64');
  const versions = fs.existsSync(base) ? fs.readdirSync(base).filter(v => /^\d+(\.\d+)+$/.test(v)) : [];
  versions.sort((a, b) => b.localeCompare(a, 'en', { numeric: true }));
  return path.join(base, versions[0] ?? 'missing', 'chrome-headless-shell');
}

const page = (js, css) => `<!doctype html><html><head><meta charset="utf-8"><style>
@layer native {
  :root{--font-sans:Arial,sans-serif;--warning:#fa0;--background:#111;--foreground:#eee;--border:#555;--popover:#222;--muted-foreground:#aaa;--sidebar-icon-color:#aaa;}
  body{font:14px var(--font-sans);margin:0;}
  #side{width:240px;}
  ul{margin:0;padding:0;display:flex;flex-direction:row;align-items:center;gap:4px;}
  li{list-style:none;}
  .ms-auto{margin-inline-start:auto;}
  .ml-auto{margin-left:auto;}
  .drag-region{-webkit-app-region:drag;}
  [data-slot=sidebar-footer]{width:240px;min-height:40px;}
}
</style><style id="t3x-css">${css}</style></head><body>
<div id="side" data-slot="sidebar-content"><ul id="rows"></ul></div>
<div data-sidebar="footer" data-slot="sidebar-footer" class="@container">
  <div class="-mb-1 flex flex-col gap-2 empty:hidden"></div>
  <div class="drag-region">
    <ul data-sidebar="menu" data-slot="sidebar-menu">
      <li data-slot="sidebar-menu-item" class="shrink-0"><button type="button" aria-label="Settings">S</button></li>
      <li data-slot="sidebar-menu-item" class="shrink-0"><button type="button" aria-label="Usage">U</button></li>
      <li data-slot="sidebar-menu-item" data-sidebar-update="" class="ms-auto shrink-0"><button type="button" aria-label="Check for updates">↻</button></li>
    </ul>
  </div>
</div>
<script src="/assets/main-fixture.js"></script>
<script>window.__T3X_CHECK_TEST__={};</script>
<script id="t3x-js">${js}</script>
</body></html>`;

test('Nightly 6171 wrapped sidebar footer mounts ✦ on the bottom-left before ms-auto and opens the panel', { timeout: 60_000 }, async t => {
  const chromePath = newestHeadlessChrome();
  assert.ok(fs.existsSync(chromePath), `headless Chrome missing: ${chromePath}`);

  const js = JS.replace('const BASE = "http://127.0.0.1:8793/";', 'const BASE = location.origin + "/";');
  const html = page(js, CSS);
  const server = http.createServer((req, res) => {
    const p = new URL(req.url, 'http://x').pathname;
    if (p === '/') { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); return res.end(html); }
    if (p === '/assets/main-fixture.js') { res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8' }); return res.end('window.mainFixtureLoaded=true;'); }
    if (p === '/state') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ ok: true, usage: null, t3Build: { full: '0.1.17-nightly.20261213.6171' }, t3MainJs: 'main-fixture.js', compat: { outcomes: [] }, screen: { version: 'test', results: {} } }));
    }
    if (p === '/fonts.json') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ families: [], files: [] })); }
    if (p === '/font-about.json') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end('{}'); }
    if (p === '/burn') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ ok: true, threads: {} })); }
    if (p === '/needs' || p === '/settle' || p === '/thread-times') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ ok: true, threads: {} })); }
    res.writeHead(204); res.end();
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));

  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 't3x-6171-'));
  const proc = spawn(chromePath, ['--headless', '--disable-gpu', `--user-data-dir=${profile}`, '--remote-debugging-port=0', 'about:blank'], { stdio: 'ignore' });
  let ws;
  t.after(async () => {
    try { ws?.close(); } catch {}
    const exited = proc.exitCode !== null || proc.signalCode !== null ? Promise.resolve() : new Promise(r => proc.once('exit', r));
    proc.kill('SIGKILL');
    server.closeAllConnections();
    await new Promise(r => server.close(r));
    await Promise.race([exited, new Promise(r => setTimeout(r, 3000).unref())]);
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  let endpoint;
  for (let i = 0; i < 100 && !endpoint; i++) {
    await new Promise(r => setTimeout(r, 100));
    try {
      const [port] = fs.readFileSync(path.join(profile, 'DevToolsActivePort'), 'utf8').split('\n');
      endpoint = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find(p => p.type === 'page')?.webSocketDebuggerUrl;
    } catch {}
  }
  assert.ok(endpoint, 'headless debugger did not start');
  ws = new WebSocket(endpoint);
  await new Promise((resolve, reject) => { ws.addEventListener('open', resolve, { once: true }); ws.addEventListener('error', reject, { once: true }); });
  let id = 0;
  const pending = new Map();
  const errors = [];
  ws.addEventListener('message', e => {
    const m = JSON.parse(e.data);
    if (m.id) { pending.get(m.id)?.(m); pending.delete(m.id); }
    else if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails);
  });
  const send = (method, params = {}) => new Promise(resolve => { const n = ++id; pending.set(n, resolve); ws.send(JSON.stringify({ id: n, method, params })); });
  const ev = async expression => {
    const m = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    assert.ok(!m.result?.exceptionDetails, JSON.stringify(m.result?.exceptionDetails));
    return m.result?.result?.value;
  };
  await send('Runtime.enable');
  await send('Page.enable');
  await send('Page.navigate', { url: `http://127.0.0.1:${server.address().port}/` });
  const until = async expression => {
    for (let i = 0; i < 160; i++) {
      const v = await ev(expression);
      if (v) return v;
      await new Promise(r => setTimeout(r, 50));
    }
    assert.fail(`timed out: ${expression}; errors: ${JSON.stringify(errors)}`);
  };

  await until(`Boolean(document.querySelector('[data-slot="sidebar-footer"] .drag-region ul[data-slot="sidebar-menu"] .t3x-star'))`);

  const state = await ev(`(() => {
    const ul = document.querySelector('[data-slot="sidebar-footer"] ul[data-slot="sidebar-menu"]');
    const items = [...ul.children].map(li => li.getAttribute('data-t3x') || li.querySelector('button')?.getAttribute('aria-label'));
    const btn = ul.querySelector('.t3x-star');
    const rect = btn.getBoundingClientRect();
    const updRect = ul.querySelector('[data-sidebar-update]').getBoundingClientRect();
    const css = getComputedStyle(btn);
    return {
      items,
      visible: rect.width >= 24 && rect.height >= 24,
      leftOfUpdate: rect.right <= updRect.left,
      appRegion: css.appRegion || css.webkitAppRegion || '',
      check: window.__T3X_CHECK_TEST__.read().panel,
    };
  })()`);

  assert.deepEqual(state.items, ['Settings', 'Usage', 'panel-li', 'Check for updates']);
  assert.equal(state.visible, true);
  assert.equal(state.leftOfUpdate, true);
  assert.equal(state.appRegion, 'no-drag');
  assert.deepEqual(state.check, { result: 'ok', seen: 1, matched: 1 });

  // Exercise real hit-testing instead of calling the click handler directly.
  const point = await ev(`(() => {
    const r = document.querySelector('.t3x-star').getBoundingClientRect();
    return {x: r.left + r.width/2, y: r.top + r.height/2};
  })()`);
  for (const type of ['mousePressed', 'mouseReleased']) {
    await send('Input.dispatchMouseEvent', {type, ...point, button: 'left', clickCount: 1});
  }
  const opened = await until(`Boolean(document.querySelector('.t3x-pop')) && document.querySelector('.t3x-star').getAttribute('aria-expanded') === 'true'`);
  assert.equal(opened, true);

  // Replace the native update item before ✦. Let the ordinary observer correct the order.
  await ev(`document.querySelector('.t3x-star').click(); document.activeElement.blur(); 1`);
  await ev(`(() => {
    const li = document.querySelector('.t3x-star-li');
    li.before(document.querySelector('[data-sidebar-update]'));
    return 1;
  })()`);
  await until(`Boolean(document.querySelector('.t3x-star-li + .ms-auto'))`);

  // A redraw can remove just our item. Recover without a click or a full-page reload.
  await ev(`document.querySelector('.t3x-star-li').remove(); 1`);
  await until(`Boolean(document.querySelector('.t3x-star-li + .ms-auto'))`);

  // Extra wrappers and T3's alternate attributes, with a decoy menu outside the footer.
  await ev(`(() => {
    document.querySelector('#rows').setAttribute('data-sidebar', 'menu');
    document.querySelector('[data-sidebar="footer"]').outerHTML =
      '<div data-sidebar="footer"><div><div><ul data-sidebar="menu">' +
      '<li><button>Settings</button></li><li data-sidebar-update><button>Update</button></li>' +
      '</ul></div></div></div>';
    return 1;
  })()`);
  await until(`Boolean(document.querySelector('[data-sidebar="footer"] .t3x-star-li + [data-sidebar-update]'))`);
  assert.equal(await ev(`document.querySelectorAll('.t3x-star').length`), 1);

  // Two visible menus are ambiguous. Once the extra one disappears, remount.
  await ev(`document.querySelector('[data-sidebar="footer"]').insertAdjacentHTML('beforeend', '<ul id="second" data-sidebar="menu"></ul>'); 1`);
  await until(`!document.querySelector('.t3x-star')`);
  await ev(`document.querySelector('#second').remove(); 1`);
  await until(`Boolean(document.querySelector('[data-sidebar="footer"] .t3x-star'))`);

  // Backward compatibility: legacy direct-child footer with ml-auto still mounts and places ✦ before ml-auto.
  await ev(`(() => {
    const footer = document.querySelector('[data-sidebar="footer"]');
    footer.removeAttribute('data-sidebar');
    footer.setAttribute('data-slot', 'sidebar-footer');
    footer.innerHTML = '<ul data-slot="sidebar-menu">' +
      '<li data-slot="sidebar-menu-item"><button type="button" aria-label="Settings">S</button></li>' +
      '<li data-slot="sidebar-menu-item" class="ml-auto"><button type="button" aria-label="Update">U</button></li>' +
      '</ul>';
    return 1;
  })()`);
  const legacyItems = await until(`(() => {
    const ul = document.querySelector('[data-slot="sidebar-footer"] > ul[data-slot="sidebar-menu"]');
    if (!ul?.querySelector('.t3x-star')) return null;
    return [...ul.children].map(li => li.getAttribute('data-t3x') || li.querySelector('button')?.getAttribute('aria-label'));
  })()`);
  assert.deepEqual(legacyItems, ['Settings', 'panel-li', 'Update']);

  await ev('window.t3xTeardown(); 1');
  assert.deepEqual(errors, []);
});
