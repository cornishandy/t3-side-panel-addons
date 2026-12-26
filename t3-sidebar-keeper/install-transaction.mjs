/** Installer-only coordinator. Never installed; never snapshots mutable state. */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';

/** An advisory lock held by the open file, so it ends with this process. Returns the fd, or null when someone holds it. */
export function lock(file) {
  const fd = fs.openSync(file, 'a+', 0o600);
  const run = spawnSync('/usr/bin/lockf', ['-s', '-t', '0', '3'], { stdio: ['ignore', 'pipe', 'pipe', fd], timeout: 5000 });
  if (run.status === 0) return fd;
  fs.closeSync(fd);
  if (run.status === 75) return null;
  throw new Error(`lock failed (${run.error?.code ?? run.status})`);
}
export const unlock = fd => { if (fd) fs.closeSync(fd); };
export function writeDurable(file, value) {
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600, flush: true });
    fs.renameSync(tmp, file);
  } catch (error) {
    try { fs.rmSync(tmp, { force: true }); } catch {}
    throw error;
  }
}
function copyAtomic(src, dest) {
  const tmp = `${dest}.${process.pid}.tmp`;
  try {
    fs.copyFileSync(src, tmp);
    const fd = fs.openSync(tmp, 'r+');
    try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    fs.renameSync(tmp, dest);
  } catch (error) {
    try { fs.rmSync(tmp, { force: true }); } catch {}
    throw error;
  }
}
if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(import.meta.filename)) main();

function main() {
  const [home, stage, plist, domain, mode] = process.argv.slice(2);
  const rollingBack = mode === 'rollback';
  const label = 'com.cornishandy.t3-sidebar-keeper';
  const testing = Boolean(process.env.T3_KEEPER_INSTALL_ROOT);
  const items = ['keeper.mjs', 'vendor', 'node-path'];
  const retired = ['reminders.mjs', 'proc-birth', 'T3 Restart Reminders.app']; // installed by keepers up to version 25
  const KEEP_ROLLBACKS = 2;
  const marker = path.join(home, 'install-in-progress.json');
  const failAt = process.env.T3_KEEPER_INSTALL_FAIL_AT;
  const delay = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  const hit = boundary => { if (failAt === boundary) throw new Error(`injected failure at ${boundary}`); };
  function ctl(args, { optional = false } = {}) {
    if (testing) { fs.appendFileSync(path.join(process.env.T3_KEEPER_INSTALL_ROOT, 'launchctl.log'), `${args.join(' ')}\n`); return; }
    const run = spawnSync('/bin/launchctl', args, { encoding: 'utf8', timeout: 15000 });
    if (!optional && (run.error || run.status !== 0)) throw new Error(`launchctl ${args[0]} failed: ${run.error?.message ?? run.stderr.trim()}`);
  }
  /** Keeper processes still running from the installed folder. */
  function running() {
    const run = spawnSync('/bin/ps', ['-axww', '-o', 'pid=,command='], { encoding: 'utf8' });
    if (run.status !== 0) throw new Error('Cannot inspect running keeper processes; code unchanged.');
    const script = path.join(home, 'keeper.mjs');
    return run.stdout.split('\n').some(line => {
      // ps preserves argv[0], which can be simply "node" or a Homebrew versioned path.
      const m = /^\s*(\d+)\s+(.*)$/.exec(line), at = m ? m[2].indexOf(` ${script}`) : -1;
      return at > 0 && Number(m[1]) !== process.pid && /(?:^|\/)node$/.test(m[2].slice(0, at)) && [undefined, ' '].includes(m[2][at + 1 + script.length]);
    });
  }
  function until(done, message) {
    const deadline = Date.now() + 30000;
    let got;
    while (!(got = done())) {
      if (Date.now() >= deadline) throw new Error(message);
      delay(100);
    }
    return got;
  }
  function quiesce() {
    ctl(['bootout', `${domain}/${label}`], { optional: true });
    until(() => !running(), 'The keeper is still running; no code was replaced. Try again.');
  }
  function snapshot(dir) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    for (const item of [...items, ...retired]) if (fs.existsSync(path.join(home, item))) fs.cpSync(path.join(home, item), path.join(dir, item), { recursive: true, preserveTimestamps: true });
    if (fs.existsSync(plist)) fs.copyFileSync(plist, path.join(dir, 'old.plist'));
    writeDurable(path.join(dir, 'snapshot.json'), { schema: 2, hadNodePath: fs.existsSync(path.join(home, 'node-path')) });
  }
  function restore(dir) {
    const preK3 = !fs.existsSync(path.join(dir, 'snapshot.json'));
    for (const item of [...items, ...retired]) {
      const hasBackup = fs.existsSync(path.join(dir, item));
      // Pre-K3 rollback snapshots did not capture node-path; keep the installed node-path instead of deleting it.
      if (item === 'node-path' && !hasBackup && preK3) continue;
      fs.rmSync(path.join(home, item), { recursive: true, force: true });
      if (hasBackup) {
        fs.cpSync(path.join(dir, item), path.join(home, item), { recursive: true });
        if (item === 'node-path') fs.chmodSync(path.join(home, item), 0o600);
      }
    }
    if (fs.existsSync(path.join(dir, 'old.plist'))) copyAtomic(path.join(dir, 'old.plist'), plist);
    else fs.rmSync(plist, { force: true });
  }
  // launchd opens keeper.log itself (stdout/stderr), so make it a regular 0600 file first.
  function prepareLog() {
    const file = path.join(home, 'keeper.log');
    try { if (fs.lstatSync(file).isSymbolicLink()) fs.rmSync(file); } catch {}
    const fd = fs.openSync(file, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_APPEND | fs.constants.O_NOFOLLOW, 0o600);
    try { fs.fchmodSync(fd, 0o600); } finally { fs.closeSync(fd); }
  }
  // Every start, rollback included, prepares the log first; if that fails the job stays stopped.
  function bootstrap() {
    if (!fs.existsSync(plist)) return;
    prepareLog();
    ctl(['bootstrap', domain, plist]);
  }

  let installLock, codeLock, backup, recovery = null, touched = false, paused = false, success = false;
  try {
    fs.mkdirSync(home, { recursive: true, mode: 0o700 });
    fs.chmodSync(home, 0o700);
    fs.mkdirSync(path.dirname(plist), { recursive: true });
    installLock = lock(path.join(home, 'install.flock'));
    if (!installLock) throw new Error('Another install is running.');
    if (fs.existsSync(marker)) {
      const previous = JSON.parse(fs.readFileSync(marker, 'utf8'));
      if (!['quiescing', 'replacing', 'complete'].includes(previous.phase)
        || typeof previous.backup !== 'string'
        || path.dirname(path.resolve(previous.backup)) !== path.join(path.resolve(home), 'install-rollback')
        || !fs.statSync(previous.backup).isDirectory()) throw new Error('Unknown interrupted-install marker; refusing code changes.');
      recovery = previous;
      quiesce(); paused = true;
      codeLock = lock(path.join(home, 'code.flock'));
      if (!codeLock) throw new Error('Existing code is busy; retry installation.');
      if (previous.phase === 'replacing') restore(previous.backup);
      fs.rmSync(marker);
      recovery = null;
      unlock(codeLock); codeLock = null;
    }
    backup = path.join(home, 'install-rollback', `${new Date().toISOString().replace(/[:.]/g, '-')}-${crypto.randomBytes(4).toString('hex')}`);
    snapshot(backup);
    writeDurable(marker, { phase: 'quiescing', backup, pid: process.pid });
    paused = true;
    quiesce();
    hit('quiesce');
    codeLock = until(() => lock(path.join(home, 'code.flock')), 'A keeper command is still active; code unchanged.');
    if (process.env.T3_KEEPER_INSTALL_PAUSE_AT === 'replace') {
      const flag = process.env.T3_KEEPER_INSTALL_PAUSE_FLAG || path.join(process.env.T3_KEEPER_INSTALL_ROOT, 'install-paused');
      fs.writeFileSync(flag, '');
      until(() => !fs.existsSync(flag), 'install pause timed out');
    }
    writeDurable(marker, { phase: 'replacing', backup, pid: process.pid });
    touched = true;
    const replaced = rollingBack ? [...items, ...retired] : items; // an older copy may still need its own files
    const preK3Rollback = rollingBack && !fs.existsSync(path.join(stage, 'snapshot.json'));
    for (const [index, item] of replaced.entries()) {
      const next = path.join(home, `.install-next-${index}`);
      fs.rmSync(next, { recursive: true, force: true });
      const present = fs.existsSync(path.join(stage, item));
      if (!present && !rollingBack) throw new Error(`Missing staged code: ${item}`);
      // Rolling back to a pre-K3 snapshot without node-path preserves the current node-path.
      if (preK3Rollback && item === 'node-path' && !present) {
        hit(`replace-${index + 1}`);
        continue;
      }
      if (present) {
        fs.cpSync(path.join(stage, item), next, { recursive: true });
        if (item === 'node-path') fs.chmodSync(next, 0o600);
      }
      // Every failure from here is caught, not only explicit test injections.
      fs.rmSync(path.join(home, item), { recursive: true, force: true });
      if (present) fs.renameSync(next, path.join(home, item));
      hit(`replace-${index + 1}`);
    }
    if (!rollingBack) for (const item of retired) fs.rmSync(path.join(home, item), { recursive: true, force: true });
    hit('replace');
    if (fs.existsSync(path.join(stage, 'agent.plist'))) copyAtomic(path.join(stage, 'agent.plist'), plist);
    else if (rollingBack) fs.rmSync(plist, { force: true });
    else throw new Error('Missing staged LaunchAgent');
    hit('plist');
    hit('bootstrap');
    // Leave the marker until bootstrap returns; a timed run launched in between says busy, and the next one retries.
    bootstrap();
    writeDurable(marker, { phase: 'complete', backup, pid: process.pid });
    fs.rmSync(marker);
    success = true;
    try {
      const kept = path.dirname(backup);
      for (const old of fs.readdirSync(kept).sort().slice(0, -KEEP_ROLLBACKS)) fs.rmSync(path.join(kept, old), { recursive: true, force: true });
    } catch {}
    console.log(JSON.stringify({ ok: true, installed: home, rollback: backup }));
  } catch (error) {
    console.error(error.stack);
    let recovered = true;
    try {
      // A failed interrupted-install recovery must retain its existing marker.
      // In particular, never bootstrap mixed code just because its lease was busy.
      if (recovery) throw new Error(`Interrupted installation still needs recovery from ${recovery.backup}`);
      if (touched) {
        ctl(['bootout', `${domain}/${label}`], { optional: true });
        restore(backup);
      }
      if (paused) {
        fs.rmSync(marker, { force: true });
        bootstrap();
      }
    } catch (rollbackError) { recovered = false; console.error(`Rollback incomplete: ${rollbackError.message}. Retained ${backup}`); }
    // An incomplete rollback keeps its marker, so commands fail closed until the
    // next installer recovers the retained code snapshot. User state stays live.
    if (!recovered && backup && !recovery) writeDurable(marker, { phase: 'replacing', backup, pid: process.pid });
    process.exitCode = 1;
  } finally {
    unlock(codeLock);
    unlock(installLock);
    if (!success) console.error('Install failed; the previous code is back, and saved settings were not touched.');
  }
}
