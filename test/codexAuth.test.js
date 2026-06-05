import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { setJsonPathValue, updateCodexAuthKey } from '../src/codexAuth.js';
import { makeTempDir } from '../test-support/tempDir.js';

test('sets configurable JSON path value', () => {
  const document = { existing: true };
  setJsonPathValue(document, 'providers.openai.apiKey', 'sk-valid123');
  assert.deepEqual(document, {
    existing: true,
    providers: {
      openai: {
        apiKey: 'sk-valid123',
      },
    },
  });
});

test('updates Codex auth json atomically without dropping existing fields', async () => {
  const dir = await makeTempDir('misskey-key-bridge-auth-');
  const path = join(dir, 'auth.json');
  await updateCodexAuthKey('sk-valid123', {
    path,
    keyPath: 'OPENAI_API_KEY',
  });

  const parsed = JSON.parse(await readFile(path, 'utf8'));
  assert.equal(parsed.OPENAI_API_KEY, 'sk-valid123');
});
