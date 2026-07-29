// Zero-dependency .env loader (ESM). Mirrors the sibling project's approach:
// read KEY=VALUE lines from the repo-root .env without overriding vars already
// present in the real environment. The .env file itself is git-ignored — no
// secret ever lives in source.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_ENV_PATH = path.join(HERE, '..', '.env');

let loaded = false;

export function loadEnv(envPath = DEFAULT_ENV_PATH) {
  if (loaded) return process.env;
  loaded = true;
  let raw;
  try {
    raw = fs.readFileSync(envPath, 'utf8');
  } catch (e) {
    if (e.code === 'ENOENT') return process.env; // no .env → rely on real env
    throw e;
  }
  for (const line of raw.split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=(.*)$/);
    if (!m) continue; // blank / comment / malformed
    const key = m[1];
    let val = m[2].trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    if (process.env[key] === undefined) process.env[key] = val;
  }
  return process.env;
}
