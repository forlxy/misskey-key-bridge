import { chmod, mkdir, writeFile, appendFile } from 'node:fs/promises';
import { dirname } from 'node:path';

export async function saveMatchedContent(content, output) {
  const path = output?.path;
  if (!path) throw new Error('output.path is required');
  const mode = output?.mode === 'append' ? 'append' : 'overwrite';
  await mkdir(dirname(path), { recursive: true });
  if (mode === 'append') {
    await appendFile(path, `${content}\n`, { encoding: 'utf8', mode: 0o600 });
  } else {
    await writeFile(path, content, { encoding: 'utf8', mode: 0o600 });
  }
  await chmod(path, 0o600);
  return { path, mode };
}
