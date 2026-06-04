import assert from 'node:assert/strict';
import { chmod, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import test from 'node:test';
import { saveMatchedContent } from '../src/storage.js';

test('overwrites matched content', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'misskey-key-bridge-'));
  try {
    const path = join(dir, 'out.txt');
    await saveMatchedContent('first', { path, mode: 'overwrite' });
    await saveMatchedContent('second', { path, mode: 'overwrite' });
    assert.equal(await readFile(path, 'utf8'), 'second');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('appends one line per matched content', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'misskey-key-bridge-'));
  try {
    const path = join(dir, 'out.txt');
    await saveMatchedContent('first', { path, mode: 'append' });
    await saveMatchedContent('second', { path, mode: 'append' });
    assert.equal(await readFile(path, 'utf8'), 'first\nsecond\n');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('tightens permissions on existing output file where supported', async (t) => {
  if (process.platform === 'win32') {
    t.skip('POSIX file mode assertions are not reliable on Windows ACLs');
    return;
  }

  const dir = await mkdtemp(join(tmpdir(), 'misskey-key-bridge-'));
  try {
    const path = join(dir, 'out.txt');
    await writeFile(path, 'old', 'utf8');
    await chmod(path, 0o644);
    await saveMatchedContent('secret', { path, mode: 'overwrite' });
    assert.equal((await stat(path)).mode & 0o777, 0o600);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
