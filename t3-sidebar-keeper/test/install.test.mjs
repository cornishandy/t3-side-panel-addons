import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { lock, unlock, writeDurable } from '../install-transaction.mjs';

const src = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const scratch = path.join(process.env.HOME, 'Library/Caches/t3-sidebar-keeper/test-runs');
fs.mkdirSync(scratch, { recursive: true });
function fixture(t) {
  const root = fs.mkdtempSync(path.join(scratch, 'install-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const home = path.join(root, '.local/share/t3-sidebar-keeper');
  const plist = path.join(root, 'Library/LaunchAgents/com.cornishandy.t3-sidebar-keeper.plist');
  fs.mkdirSync(home, { recursive: true }); fs.mkdirSync(path.dirname(plist), { recursive: true });
  fs.writeFileSync(path.join(home, 'keeper.mjs'), 'console.log("old keeper");\n');
  // What keepers up to version 25 also installed.
  fs.writeFileSync(path.join(home, 'reminders.mjs'), 'export {};\n'); fs.writeFileSync(path.join(home, 'proc-birth'), 'old helper');
  fs.mkdirSync(path.join(home, 'T3 Restart Reminders.app/Contents'), { recursive: true }); fs.writeFileSync(path.join(home, 'T3 Restart Reminders.app/Contents/Info.plist'), 'old app');
  fs.mkdirSync(path.join(home, 'vendor')); fs.writeFileSync(path.join(home, 'vendor/sentinel'), 'original');
  fs.writeFileSync(plist, '<?xml version="1.0"?><plist version="1.0"><dict><key>Label</key><string>old</string></dict></plist>');
  for (const name of ['state.json', 'disabled.json']) fs.writeFileSync(path.join(home, name), `user-owned ${name}`);
  fs.mkdirSync(path.join(home, 'backups')); fs.writeFileSync(path.join(home, 'backups/sentinel'), 'original archive backup');
  const env = { ...process.env, HOME: root, T3_KEEPER_INSTALL_ROOT: root, T3_KEEPER_STAGE_PARENT: root };
  return { root, home, plist, env };
}
function runAsync(bin, args, env, timeoutMs = 45000) {
  return new Promise((resolve, reject) => {
    const proc = spawn(bin, args, { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '', stderr = '';
    proc.stdout.on('data', c => { stdout += c; });
    proc.stderr.on('data', c => { stderr += c; });
    const timer = setTimeout(() => { proc.kill('SIGKILL'); reject(new Error(`${bin} timed out`)); }, timeoutMs);
    timer.unref();
    proc.on('error', err => { clearTimeout(timer); reject(err); });
    proc.on('exit', (status, signal) => { clearTimeout(timer); resolve({ status, signal, stdout, stderr }); });
  });
}
const install = (f, extra = {}, args = []) => runAsync('/bin/bash', [path.join(src, 'install.sh'), ...args], { ...f.env, ...extra });
const retired = ['reminders.mjs', 'proc-birth', 'T3 Restart Reminders.app/Contents/Info.plist'];
const old = f => {
  assert.equal(fs.readFileSync(path.join(f.home, 'keeper.mjs'), 'utf8'), 'console.log("old keeper");\n');
  assert.equal(fs.readFileSync(path.join(f.home, 'vendor/sentinel'), 'utf8'), 'original');
  for (const name of retired) assert.equal(fs.existsSync(path.join(f.home, name)), true, name);
};
const mutable = f => {
  for (const name of ['state.json', 'disabled.json']) assert.equal(fs.readFileSync(path.join(f.home, name), 'utf8'), `user-owned ${name}`);
  assert.equal(fs.readFileSync(path.join(f.home, 'backups/sentinel'), 'utf8'), 'original archive backup');
};
const logs = f => fs.existsSync(path.join(f.root, 'launchctl.log')) ? fs.readFileSync(path.join(f.root, 'launchctl.log'), 'utf8') : '';
async function until(fn) { const end = Date.now() + 10000; while (!fn()) { if (Date.now() > end) throw new Error('fixture timed out'); await new Promise(r => setTimeout(r, 10)); } }
function child(f, extra = {}) {
  const proc = spawn('/bin/bash', [path.join(src, 'install.sh')], { env: { ...f.env, ...extra }, stdio: ['ignore', 'pipe', 'pipe'] });
  let output = ''; proc.stdout.on('data', c => { output += c; }); proc.stderr.on('data', c => { output += c; });
  return { proc, done: new Promise((resolve, reject) => { proc.on('error', reject); proc.on('exit', (code, signal) => resolve({ code, signal, output })); }) };
}

describe('keeper installer transactions', { concurrency: 2 }, () => {
  for (const boundary of ['stage', 'validate', 'quiesce', 'replace-1', 'replace-2', 'replace-3', 'replace', 'plist', 'bootstrap']) {
    test(`installer failure at ${boundary} restores compatible code and keeps mutable state`, async t => {
      const f = fixture(t); const result = await install(f, { T3_KEEPER_INSTALL_FAIL_AT: boundary });
      assert.notEqual(result.status, 0, result.stdout + result.stderr); old(f); mutable(f);
      assert.equal(fs.existsSync(path.join(f.home, 'node-path')), false, 'failed fresh install must not leave node-path behind');
      assert.equal(fs.existsSync(path.join(f.home, 'install-in-progress.json')), false);
      if (['stage', 'validate'].includes(boundary)) assert.equal(logs(f), '', 'staging must precede scheduler quiescence');
      else assert.match(logs(f), /bootout.*\nbootstrap/s);
    });
  }

  test('K3: failed update with a different T3X_NODE atomically rolls back node-path', async t => {
    await Promise.all(['stage', 'validate', 'quiesce', 'replace-3', 'replace', 'plist', 'bootstrap'].map(async boundary => {
      const f = fixture(t);
      const oldNode = path.join(f.root, 'old-bin', 'node');
      const newNode = path.join(f.root, 'new-bin', 'node');
      for (const p of [oldNode, newNode]) {
        fs.mkdirSync(path.dirname(p), { recursive: true });
        fs.symlinkSync(fs.realpathSync(process.execPath), p);
      }
      assert.equal((await install(f, { T3X_NODE: oldNode })).status, 0);
      assert.equal(fs.readFileSync(path.join(f.home, 'node-path'), 'utf8'), `${oldNode}\n`);
      const failed = await install(f, { T3X_NODE: newNode, T3_KEEPER_INSTALL_FAIL_AT: boundary });
      assert.notEqual(failed.status, 0, boundary);
      assert.equal(fs.readFileSync(path.join(f.home, 'node-path'), 'utf8'), `${oldNode}\n`, `node-path rolled back at ${boundary}`);
      assert.equal(fs.lstatSync(path.join(f.home, 'node-path')).mode & 0o777, 0o600, `node-path mode 0600 at ${boundary}`);
      mutable(f);
    }));
  });

  test('an update drops what older keepers installed; an explicit rollback brings it back, never saved settings', async t => {
    const f = fixture(t); let result = await install(f); assert.equal(result.status, 0, result.stderr);
    assert.equal(fs.readFileSync(path.join(f.home, 'keeper.mjs'), 'utf8'), fs.readFileSync(path.join(src, 'keeper.mjs'), 'utf8')); mutable(f);
    assert.ok(fs.existsSync(path.join(f.home, 'vendor/acorn/acorn.mjs')));
    for (const name of [...retired, 'vendor/sentinel']) assert.equal(fs.existsSync(path.join(f.home, name)), false, name);
    const backups = fs.readdirSync(path.join(f.home, 'install-rollback')); assert.equal(backups.length, 1);
    const backup = path.join(f.home, 'install-rollback', backups[0]);
    assert.equal(fs.existsSync(path.join(backup, 'state.json')), false, 'saved state must never enter a code rollback');
    fs.writeFileSync(path.join(f.home, 'state.json'), 'written after the update');
    result = await install(f, {}, ['--rollback', backup]); assert.equal(result.status, 0, result.stderr);
    old(f); assert.equal(fs.readFileSync(path.join(f.home, 'state.json'), 'utf8'), 'written after the update');
    assert.notEqual((await install(f, {}, ['--rollback', f.home])).status, 0, 'only a retained copy can be restored');
  });

  test('rollback to a pre-K3 snapshot without node-path preserves existing node-path', async t => {
    const f = fixture(t);
    const keepNode = path.join(f.root, 'brew-bin', 'node');
    fs.mkdirSync(path.dirname(keepNode), { recursive: true });
    fs.symlinkSync(fs.realpathSync(process.execPath), keepNode);
    assert.equal((await install(f, { T3X_NODE: keepNode })).status, 0);
    assert.equal(fs.readFileSync(path.join(f.home, 'node-path'), 'utf8'), `${keepNode}\n`);
    const backup = path.join(f.home, 'install-rollback', fs.readdirSync(path.join(f.home, 'install-rollback'))[0]);
    // Simulate a pre-K3 backup currently on disk (never captured node-path or snapshot.json).
    fs.rmSync(path.join(backup, 'node-path'), { force: true });
    fs.rmSync(path.join(backup, 'snapshot.json'), { force: true });
    const rolled = await install(f, {}, ['--rollback', backup]);
    assert.equal(rolled.status, 0, rolled.stderr);
    assert.equal(fs.readFileSync(path.join(f.home, 'node-path'), 'utf8'), `${keepNode}\n`, 'pre-K3 rollback keeps live node-path');
  });

  test('only the last two code copies are kept', async t => {
    const f = fixture(t);
    for (let i = 0; i < 4; i++) assert.equal((await install(f)).status, 0);
    const kept = fs.readdirSync(path.join(f.home, 'install-rollback'));
    assert.equal(kept.length, 2);
    for (const name of kept) assert.equal(fs.readFileSync(path.join(f.home, 'install-rollback', name, 'keeper.mjs'), 'utf8'), fs.readFileSync(path.join(src, 'keeper.mjs'), 'utf8'));
  });

  test('manual keeper during installation fails busy before importing a missing sibling', async t => {
    const f = fixture(t); let result = await install(f); assert.equal(result.status, 0, result.stderr);
    const flag = path.join(f.root, 'paused'); const job = child(f, { T3_KEEPER_INSTALL_PAUSE_AT: 'replace', T3_KEEPER_INSTALL_PAUSE_FLAG: flag });
    await until(() => fs.existsSync(flag));
    fs.renameSync(path.join(f.home, 'vendor'), path.join(f.home, 'temporarily-missing'));
    const cmd = await runAsync(process.execPath, [path.join(f.home, 'keeper.mjs'), '--status'], { ...f.env, T3_KEEPER_HOME: f.home });
    assert.equal(cmd.status, 75); assert.equal(JSON.parse(cmd.stdout).error, 'busy');
    fs.renameSync(path.join(f.home, 'temporarily-missing'), path.join(f.home, 'vendor'));
    fs.unlinkSync(flag); const done = await job.done; assert.equal(done.code, 0, done.output);
  });

  test('installer waits for an in-flight command and keeps what it saves', async t => {
    const f = fixture(t); const lease = lock(path.join(f.home, 'code.flock'));
    const job = child(f); await until(() => fs.existsSync(path.join(f.home, 'install-in-progress.json')));
    await new Promise(r => setTimeout(r, 100)); old(f);
    fs.writeFileSync(path.join(f.home, 'state.json'), 'saved while waiting');
    unlock(lease);
    const done = await job.done; assert.equal(done.code, 0, done.output);
    assert.equal(fs.readFileSync(path.join(f.home, 'state.json'), 'utf8'), 'saved while waiting');
  });

  test('unanticipated filesystem error after replacement also restores old code', async t => {
    const f = fixture(t); const flag = path.join(f.root, 'paused');
    const job = child(f, { T3_KEEPER_INSTALL_PAUSE_AT: 'replace', T3_KEEPER_INSTALL_PAUSE_FLAG: flag });
    await until(() => fs.existsSync(flag));
    const stage = fs.readdirSync(f.root).find(n => n.startsWith('t3-keeper-stage.'));
    fs.rmSync(path.join(f.root, stage, 'vendor'), { recursive: true });
    fs.unlinkSync(flag); const done = await job.done; assert.notEqual(done.code, 0, done.output); old(f); mutable(f);
  });

  test('interrupted replacing marker recovers old code; complete marker retains accepted code', async t => {
    await Promise.all(['quiescing', 'replacing', 'complete'].map(async phase => {
      const f = fixture(t); const backup = path.join(f.home, 'install-rollback', 'interrupted');
      fs.mkdirSync(path.join(backup, 'vendor'), { recursive: true });
      fs.copyFileSync(path.join(f.home, 'keeper.mjs'), path.join(backup, 'keeper.mjs'));
      fs.copyFileSync(path.join(f.home, 'vendor/sentinel'), path.join(backup, 'vendor/sentinel'));
      fs.copyFileSync(f.plist, path.join(backup, 'old.plist'));
      fs.writeFileSync(path.join(f.home, 'keeper.mjs'), 'console.log("accepted new code");\n');
      writeDurable(path.join(f.home, 'install-in-progress.json'), { phase, backup });
      const result = await install(f, { T3_KEEPER_INSTALL_FAIL_AT: 'quiesce' }); assert.notEqual(result.status, 0);
      assert.equal(fs.readFileSync(path.join(f.home, 'keeper.mjs'), 'utf8'), phase === 'replacing' ? 'console.log("old keeper");\n' : 'console.log("accepted new code");\n');
      mutable(f);
    }));
  });
});
