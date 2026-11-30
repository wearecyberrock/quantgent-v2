import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** Where Quantgent keeps its state, audit log and arm files. Override with QUANTGENT_HOME. */
export function homeDir() {
  const dir = process.env.QUANTGENT_HOME || path.join(os.homedir(), '.quantgent');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}
export const homePath = (...parts) => path.join(homeDir(), ...parts);

/** Load KEY=value lines from <home>/.env into process.env (never overrides a variable already set). */
export function loadEnv(file = homePath('.env')) {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch { return false; }
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
    if (!m || line.trim().startsWith('#')) continue;
    if (process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
  }
  return true;
}
