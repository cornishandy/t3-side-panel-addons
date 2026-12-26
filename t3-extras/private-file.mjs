/**
 * Open a log or history file without following a symlink, then force mode 0600
 * on that descriptor (fchmod), including when the file already existed.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export const READ_ONLY = fs.constants.O_RDONLY;
export const WRITE_APPEND = fs.constants.O_WRONLY | fs.constants.O_APPEND | fs.constants.O_CREAT;
export const WRITE_NEW = fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL;

export function openPrivate(file, flags) {
  const fd = fs.openSync(file, flags | fs.constants.O_NOFOLLOW, 0o600);
  try {
    fs.fchmodSync(fd, 0o600);
    return fd;
  } catch (error) {
    fs.closeSync(fd);
    throw error;
  }
}

export function writeAtomicPrivate(filePath, data, opts = {}) {
  if (!filePath) return;
  if (opts.mkdir) fs.mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 });
  const tmp = `${filePath}.tmp-${process.pid}-${crypto.randomBytes(6).toString("hex")}`;
  let renamed = false;
  try {
    const fd = openPrivate(tmp, WRITE_NEW);
    try {
      fs.writeFileSync(fd, data);
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(tmp, filePath);
    renamed = true;
  } finally {
    if (!renamed) {
      try { fs.unlinkSync(tmp); } catch {}
    }
  }
}
