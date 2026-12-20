// Test archives use the same fixed-length integrity records as Electron.
// This lets apply and restore exercise the real writer and read-back checks.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export function serverArchive(tmp, entries) {
  const files = {}, chunks = [];
  const hash = buf => crypto.createHash("sha256").update(buf).digest("hex");
  const blockSize = 4194304;
  let offset = 0;
  for (const [name, source] of Object.entries(entries)) {
    const buf = Buffer.from(source);
    const blocks = [];
    for (let i = 0; i < buf.length; i += blockSize) blocks.push(hash(buf.subarray(i, i + blockSize)));
    const integrity = { algorithm: "SHA256", hash: hash(buf), blockSize, blocks };
    files[name] = { size: buf.length, offset: String(offset), integrity };
    chunks.push(buf);
    offset += buf.length;
  }
  const json = Buffer.from(JSON.stringify({
    files: { apps: { files: { server: { files: { dist: { files } } } } } },
  }));
  const header = Buffer.alloc(16 + Math.ceil(json.length / 4) * 4);
  [4, header.length - 8, header.length - 12, json.length].forEach((v, i) => header.writeUInt32LE(v, i * 4));
  json.copy(header, 16);
  const out = path.join(tmp, `server-${crypto.randomUUID()}.asar`);
  fs.writeFileSync(out, Buffer.concat([header, ...chunks]));
  return out;
}
