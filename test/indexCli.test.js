import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

function execNode(args) {
  return new Promise((resolve) => {
    execFile(process.execPath, args, {
      cwd: process.cwd(),
      env: { ...process.env, OPENAI_API_KEY: '' },
    }, (error, stdout, stderr) => {
      resolve({
        code: error?.code ?? 0,
        stdout,
        stderr,
      });
    });
  });
}

test('index help exits cleanly', async () => {
  const result = await execNode(['src/index.js', '--help']);

  assert.equal(result.code, 0);
  assert.match(result.stdout, /Usage:/);
  assert.equal(result.stderr, '');
});

test('index config failures print a concise fatal message', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'bridge-index-cli-'));
  const configPath = join(dir, 'invalid.json');
  await writeFile(configPath, '{}', 'utf8');

  try {
    const result = await execNode(['src/index.js', '--probe', configPath]);

    assert.equal(result.code, 1);
    assert.match(result.stderr, /^fatal: Missing config:/);
    assert.equal(result.stderr.includes('at '), false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
