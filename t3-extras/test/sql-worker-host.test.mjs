import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createSqlWorkerHost } from "../sql-worker-host.mjs";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "t3x-host-"));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

test("single-flight host never spawns a second worker or leaks exit listeners across repeated timeouts", async () => {
  const workerFile = path.join(tmp, "slow-worker.mjs");
  const spawnsFile = path.join(tmp, "spawns.txt");
  fs.writeFileSync(workerFile, `
    import fs from "node:fs";
    import { parentPort } from "node:worker_threads";
    fs.appendFileSync(${JSON.stringify(spawnsFile)}, "1\\n");
    let count = 0;
    parentPort.on("message", ({ id, delayMs }) => {
      count++;
      setTimeout(() => parentPort.postMessage({ id, ok: true, count }), delayMs);
    });
  `);
  const warnings = [];
  const onWarn = (w) => warnings.push(w?.name || String(w));
  process.on("warning", onWarn);
  const host = createSqlWorkerHost(pathToFileURL(workerFile));
  try {
    const r1 = await host.request({ delayMs: 250 }, 30);
    assert.deepEqual(r1, { ok: false, error: "timeout" });
    // 12 rapid follow-ups while the first request is still draining must fail fast without spawning or warning
    for (let i = 0; i < 12; i++) {
      const r = await host.request({ delayMs: 10 }, 30);
      assert.deepEqual(r, { ok: false, error: "timeout" });
    }
    assert.equal(host.stats().busy, true);
    assert.equal(host.stats().busyRejects, 12);
    // Once the slow request finishes, the same worker serves the next request with its in-memory state intact
    await new Promise((r) => setTimeout(r, 280));
    const r2 = await host.request({ delayMs: 5 }, 500);
    assert.deepEqual(r2, { id: 2, ok: true, count: 2 });
    const spawns = fs.readFileSync(spawnsFile, "utf8").trim().split("\n").length;
    assert.equal(spawns, 1, "must keep exactly one worker alive across timeouts");
    assert.equal(warnings.includes("MaxListenersExceededWarning"), false);
  } finally {
    host.close();
    process.off("warning", onWarn);
  }
});
