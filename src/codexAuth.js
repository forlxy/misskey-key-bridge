import { chmod, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { homedir } from 'node:os';

function expandUserPath(path) {
  return String(path)
    .replace(/^~(?=$|[\\/])/, homedir())
    .replace(/%USERPROFILE%/gi, process.env.USERPROFILE || homedir());
}

export function resolveCodexAuthPath(options = {}) {
  return expandUserPath(options.path || process.env.CODEX_AUTH_PATH || join(homedir(), '.codex', 'auth.json'));
}

export function setJsonPathValue(target, path, value) {
  const parts = String(path || 'OPENAI_API_KEY').split('.').filter(Boolean);
  if (parts.length === 0) throw new Error('codexAuth.keyPath is required');
  let cursor = target;
  for (const part of parts.slice(0, -1)) {
    if (!cursor[part] || typeof cursor[part] !== 'object' || Array.isArray(cursor[part])) {
      cursor[part] = {};
    }
    cursor = cursor[part];
  }
  cursor[parts.at(-1)] = value;
  return target;
}

async function readJsonIfExists(path) {
  try {
    return JSON.parse(await readFile(path, 'utf8'));
  } catch (error) {
    if (error?.code === 'ENOENT') return {};
    throw error;
  }
}

export async function updateCodexAuthKey(key, options = {}) {
  if (!key) throw new Error('key is required');
  if (options.enabled === false) return { skipped: true };
  const path = resolveCodexAuthPath(options);
  const document = await readJsonIfExists(path);
  setJsonPathValue(document, options.keyPath || 'OPENAI_API_KEY', key);
  await mkdir(dirname(path), { recursive: true });
  const tempPath = `${path}.${process.pid}.tmp`;
  await writeFile(tempPath, `${JSON.stringify(document, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
  await rename(tempPath, path);
  await chmod(path, 0o600).catch(() => {});
  return { path };
}
