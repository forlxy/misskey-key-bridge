import { mkdir, mkdtemp } from 'node:fs/promises';
import { resolve } from 'node:path';

export async function makeTempDir(prefix) {
  const parent = resolve(process.cwd(), '.tmp', 'test-runs');
  await mkdir(parent, { recursive: true });
  return await mkdtemp(resolve(parent, prefix));
}
