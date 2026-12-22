// The page token every request carries, for the tests that run the real service.
import fs from "node:fs";
import path from "node:path";

export const TOKEN = "ab".repeat(16); // the right shape, nobody's token
export const writeToken = (dir) => fs.writeFileSync(path.join(dir, "loader-key.json"), JSON.stringify({ token: TOKEN }), { mode: 0o600 });
export const withToken = (p) => `${p}${p.includes("?") ? "&" : "?"}k=${TOKEN}`;
