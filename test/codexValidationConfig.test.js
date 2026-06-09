import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import {
  loadCodexValidationCredential,
  parseCodexConfigToml,
  resolveValidationCredential,
} from '../src/codexValidationConfig.js';
import { makeTempDir } from '../test-support/tempDir.js';

test('parses Codex provider model, base URL, and Responses protocol', () => {
  const parsed = parseCodexConfigToml(`
model_provider = "mine"
model = "gpt-5.5"

[model_providers.mine]
base_url = "https://provider.example/v1"
wire_api = "responses"
`);

  assert.equal(parsed.modelProvider, 'mine');
  assert.equal(parsed.model, 'gpt-5.5');
  assert.deepEqual(parsed.modelProviders.mine, {
    base_url: 'https://provider.example/v1',
    wire_api: 'responses',
  });
});

test('loads Codex validation credential from config.toml and auth.json', async () => {
  const dir = await makeTempDir('bridge-codex-validation-');
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, 'config.toml'), `
model_provider = "mine"
model = "gpt-5.5"

[model_providers.mine]
base_url = "https://provider.example/v1"
wire_api = "responses"
`, 'utf8');
  await writeFile(join(dir, 'auth.json'), JSON.stringify({
    OPENAI_API_KEY: 'codex-secret-key',
    auth_mode: 'apikey',
  }), 'utf8');

  const credential = await loadCodexValidationCredential({ codexHome: dir });

  assert.equal(credential.ok, true);
  assert.equal(credential.source, 'codex');
  assert.equal(credential.provider, 'mine');
  assert.equal(credential.key, 'codex-secret-key');
  assert.deepEqual(credential.validation, {
    baseUrl: 'https://provider.example/v1',
    endpoint: 'responses',
    model: 'gpt-5.5',
  });
});

test('rejects non-Responses Codex provider for real validation', async () => {
  const dir = await makeTempDir('bridge-codex-validation-chat-');
  await writeFile(join(dir, 'config.toml'), `
model_provider = "mine"

[model_providers.mine]
base_url = "https://provider.example/v1"
wire_api = "chat"
`, 'utf8');
  await writeFile(join(dir, 'auth.json'), JSON.stringify({
    OPENAI_API_KEY: 'codex-secret-key',
  }), 'utf8');

  const credential = await loadCodexValidationCredential({ codexHome: dir });

  assert.equal(credential.ok, false);
  assert.match(credential.message, /wire_api = "responses"/);
  assert.doesNotMatch(JSON.stringify(credential), /codex-secret-key/);
});

test('prefers explicit validation.testKey before Codex auth fallback', async () => {
  const credential = await resolveValidationCredential({
    validation: {
      testKey: 'configured-secret',
      baseUrl: 'https://configured.example/v1',
    },
  }, {
    env: {},
    loadCodexValidationCredential: async () => {
      throw new Error('Codex fallback should not be called');
    },
  });

  assert.equal(credential.ok, true);
  assert.equal(credential.source, 'validation.testKey');
  assert.equal(credential.key, 'configured-secret');
  assert.equal(credential.validation.baseUrl, 'https://configured.example/v1');
});
