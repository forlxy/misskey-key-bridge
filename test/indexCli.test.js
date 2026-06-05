import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { makeTempDir } from '../test-support/tempDir.js';

function execNode(args, options = {}) {
  return new Promise((resolve) => {
    const cwd = options.cwd || process.cwd();
    execFile(process.execPath, args, {
      cwd,
      env: {
        ...process.env,
        OPENAI_API_KEY: '',
        ...(cwd === process.cwd() ? {} : { GIT_CEILING_DIRECTORIES: dirname(cwd) }),
      },
    }, (error, stdout, stderr) => {
      resolve({
        code: error?.code ?? 0,
        stdout,
        stderr,
      });
    });
  });
}

function execGit(args, options = {}) {
  return new Promise((resolve) => {
    const cwd = options.cwd || process.cwd();
    execFile('git', args, {
      cwd,
      env: {
        ...process.env,
        ...(cwd === process.cwd() ? {} : { GIT_CEILING_DIRECTORIES: dirname(cwd) }),
      },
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

test('release check help exits cleanly', async () => {
  const result = await execNode(['scripts/release-check.mjs', '--help']);

  assert.equal(result.code, 0);
  assert.match(result.stdout, /Usage:/);
  assert.match(result.stdout, /verify:release:real/);
  assert.match(result.stdout, /publish-check\.mjs/);
  assert.match(result.stdout, /git diff --cached --check/);
  assert.match(result.stdout, /push remote presence report/);
  assert.equal(result.stderr, '');
});

test('publish check help exits cleanly', async () => {
  const result = await execNode(['scripts/publish-check.mjs', '--help']);

  assert.equal(result.code, 0);
  assert.match(result.stdout, /Usage:/);
  assert.match(result.stdout, /verify:publish/);
  assert.match(result.stdout, /current Node version satisfies package engines/);
  assert.match(result.stdout, /package-lock root version/);
  assert.match(result.stdout, /release notes exist and name/);
  assert.match(result.stdout, /git push remote/);
  assert.equal(result.stderr, '');
});

test('private publish help exits cleanly', async () => {
  const result = await execNode(['scripts/publish-private.mjs', '--help']);

  assert.equal(result.code, 0);
  assert.match(result.stdout, /publish:private/);
  assert.match(result.stdout, /pushes the current branch/);
  assert.equal(result.stderr, '');
});

test('publish check rejects unsatisfied Node engine', async () => {
  const dir = await makeTempDir('bridge-publish-check-');
  await mkdir(join(dir, 'docs'), { recursive: true });
  await writeFile(join(dir, 'package.json'), JSON.stringify({
    name: 'misskey-key-bridge',
    version: '0.3.0',
    engines: {
      node: '>=999.0.0',
    },
  }), 'utf8');
  await writeFile(join(dir, 'package-lock.json'), JSON.stringify({
    name: 'misskey-key-bridge',
    version: '0.3.0',
    lockfileVersion: 3,
    packages: {
      '': {
        name: 'misskey-key-bridge',
        version: '0.3.0',
      },
    },
  }), 'utf8');
  await writeFile(join(dir, 'docs', 'release-0.3.0.md'), '# Release 0.3.0\n', 'utf8');

  try {
    const result = await execNode([join(process.cwd(), 'scripts/publish-check.mjs')], { cwd: dir });

    assert.equal(result.code, 1);
    assert.match(result.stderr, /Node \d+\.\d+\.\d+ does not satisfy engines\.node >=999\.0\.0/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('publish check rejects stale package lock version', async () => {
  const dir = await makeTempDir('bridge-publish-check-');
  await writeFile(join(dir, 'package.json'), JSON.stringify({
    name: 'misskey-key-bridge',
    version: '0.3.0',
  }), 'utf8');
  await writeFile(join(dir, 'package-lock.json'), JSON.stringify({
    name: 'misskey-key-bridge',
    version: '0.2.0',
    lockfileVersion: 3,
    packages: {
      '': {
        name: 'misskey-key-bridge',
        version: '0.2.0',
      },
    },
  }), 'utf8');

  try {
    const result = await execNode([join(process.cwd(), 'scripts/publish-check.mjs')], { cwd: dir });

    assert.equal(result.code, 1);
    assert.match(result.stderr, /package-lock version does not match package version/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('publish check rejects missing release notes', async () => {
  const dir = await makeTempDir('bridge-publish-check-');
  await writeFile(join(dir, 'package.json'), JSON.stringify({
    name: 'misskey-key-bridge',
    version: '0.3.0',
  }), 'utf8');
  await writeFile(join(dir, 'package-lock.json'), JSON.stringify({
    name: 'misskey-key-bridge',
    version: '0.3.0',
    lockfileVersion: 3,
    packages: {
      '': {
        name: 'misskey-key-bridge',
        version: '0.3.0',
      },
    },
  }), 'utf8');

  try {
    const result = await execNode([join(process.cwd(), 'scripts/publish-check.mjs')], { cwd: dir });

    assert.equal(result.code, 1);
    assert.match(result.stderr, /docs\/release-0\.3\.0\.md is missing/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('publish check reports when git status cannot run', async () => {
  const dir = await makeTempDir('bridge-publish-check-');
  await mkdir(join(dir, 'docs'), { recursive: true });
  await writeFile(join(dir, 'package.json'), JSON.stringify({
    name: 'misskey-key-bridge',
    version: '0.3.0',
  }), 'utf8');
  await writeFile(join(dir, 'package-lock.json'), JSON.stringify({
    name: 'misskey-key-bridge',
    version: '0.3.0',
    lockfileVersion: 3,
    packages: {
      '': {
        name: 'misskey-key-bridge',
        version: '0.3.0',
      },
    },
  }), 'utf8');
  await writeFile(join(dir, 'docs', 'release-0.3.0.md'), '# Release 0.3.0\n', 'utf8');

  try {
    const result = await execNode([join(process.cwd(), 'scripts/publish-check.mjs')], { cwd: dir });

    assert.equal(result.code, 1);
    assert.match(result.stderr, /git status failed/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('publish check reports when git remote cannot run', async () => {
  const dir = await makeTempDir('bridge-publish-check-');
  await mkdir(join(dir, 'docs'), { recursive: true });
  await writeFile(join(dir, 'package.json'), JSON.stringify({
    name: 'misskey-key-bridge',
    version: '0.3.0',
  }), 'utf8');
  await writeFile(join(dir, 'package-lock.json'), JSON.stringify({
    name: 'misskey-key-bridge',
    version: '0.3.0',
    lockfileVersion: 3,
    packages: {
      '': {
        name: 'misskey-key-bridge',
        version: '0.3.0',
      },
    },
  }), 'utf8');
  await writeFile(join(dir, 'docs', 'release-0.3.0.md'), '# Release 0.3.0\n', 'utf8');

  try {
    const result = await execNode([join(process.cwd(), 'scripts/publish-check.mjs')], { cwd: dir });

    assert.equal(result.code, 1);
    assert.match(result.stderr, /git remote failed/);
    assert.equal(result.stderr.includes('add a private remote'), false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('publish check rejects release notes for another version', async () => {
  const dir = await makeTempDir('bridge-publish-check-');
  await mkdir(join(dir, 'docs'), { recursive: true });
  await writeFile(join(dir, 'package.json'), JSON.stringify({
    name: 'misskey-key-bridge',
    version: '0.3.0',
  }), 'utf8');
  await writeFile(join(dir, 'package-lock.json'), JSON.stringify({
    name: 'misskey-key-bridge',
    version: '0.3.0',
    lockfileVersion: 3,
    packages: {
      '': {
        name: 'misskey-key-bridge',
        version: '0.3.0',
      },
    },
  }), 'utf8');
  await writeFile(join(dir, 'docs', 'release-0.3.0.md'), '# Release 0.2.0\n', 'utf8');

  try {
    const result = await execNode([join(process.cwd(), 'scripts/publish-check.mjs')], { cwd: dir });

    assert.equal(result.code, 1);
    assert.match(result.stderr, /docs\/release-0\.3\.0\.md does not mention Release 0\.3\.0/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('publish check rejects missing push remote with setup hint', async () => {
  const dir = await makeTempDir('bridge-publish-check-');
  await mkdir(join(dir, 'docs'), { recursive: true });
  await writeFile(join(dir, 'package.json'), JSON.stringify({
    name: 'misskey-key-bridge',
    version: '0.3.0',
  }), 'utf8');
  await writeFile(join(dir, 'package-lock.json'), JSON.stringify({
    name: 'misskey-key-bridge',
    version: '0.3.0',
    lockfileVersion: 3,
    packages: {
      '': {
        name: 'misskey-key-bridge',
        version: '0.3.0',
      },
    },
  }), 'utf8');
  await writeFile(join(dir, 'docs', 'release-0.3.0.md'), '# Release 0.3.0\n', 'utf8');

  try {
    assert.equal((await execGit(['init'], { cwd: dir })).code, 0);
    assert.equal((await execGit(['config', 'user.email', 'test@example.local'], { cwd: dir })).code, 0);
    assert.equal((await execGit(['config', 'user.name', 'Test User'], { cwd: dir })).code, 0);
    assert.equal((await execGit(['add', '.'], { cwd: dir })).code, 0);
    assert.equal((await execGit(['commit', '-m', 'release fixture'], { cwd: dir })).code, 0);
    assert.equal((await execGit(['tag', 'v0.3.0'], { cwd: dir })).code, 0);

    const result = await execNode([join(process.cwd(), 'scripts/publish-check.mjs')], { cwd: dir });

    assert.equal(result.code, 1);
    assert.match(result.stderr, /no git push remote is configured/);
    assert.match(result.stderr, /git remote add origin <url>/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('publish check accepts matching version tag when other tags also point at HEAD', async () => {
  const dir = await makeTempDir('bridge-publish-check-');
  await mkdir(join(dir, 'docs'), { recursive: true });
  await writeFile(join(dir, 'package.json'), JSON.stringify({
    name: 'misskey-key-bridge',
    version: '0.3.0',
  }), 'utf8');
  await writeFile(join(dir, 'package-lock.json'), JSON.stringify({
    name: 'misskey-key-bridge',
    version: '0.3.0',
    lockfileVersion: 3,
    packages: {
      '': {
        name: 'misskey-key-bridge',
        version: '0.3.0',
      },
    },
  }), 'utf8');
  await writeFile(join(dir, 'docs', 'release-0.3.0.md'), '# Release 0.3.0\n', 'utf8');

  try {
    assert.equal((await execGit(['init'], { cwd: dir })).code, 0);
    assert.equal((await execGit(['config', 'user.email', 'test@example.local'], { cwd: dir })).code, 0);
    assert.equal((await execGit(['config', 'user.name', 'Test User'], { cwd: dir })).code, 0);
    assert.equal((await execGit(['add', '.'], { cwd: dir })).code, 0);
    assert.equal((await execGit(['commit', '-m', 'release fixture'], { cwd: dir })).code, 0);
    assert.equal((await execGit(['tag', 'v0.3.0'], { cwd: dir })).code, 0);
    assert.equal((await execGit(['tag', '-a', 'v9.9.9', '-m', 'other tag'], { cwd: dir })).code, 0);

    const result = await execNode([join(process.cwd(), 'scripts/publish-check.mjs')], { cwd: dir });

    assert.equal(result.code, 1);
    assert.equal(result.stderr.includes('HEAD is not tagged as v0.3.0'), false);
    assert.match(result.stderr, /no git push remote is configured/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('private publish pushes current branch and version tag to configured remote', async () => {
  const remoteDir = await makeTempDir('bridge-private-publish-remote-');
  const dir = await makeTempDir('bridge-private-publish-work-');
  await mkdir(join(dir, 'docs'), { recursive: true });
  await mkdir(join(dir, 'scripts'), { recursive: true });
  await writeFile(join(dir, 'package.json'), JSON.stringify({
    name: 'misskey-key-bridge',
    version: '0.3.0',
    engines: {
      node: '>=22.0.0',
    },
  }), 'utf8');
  await writeFile(join(dir, 'package-lock.json'), JSON.stringify({
    name: 'misskey-key-bridge',
    version: '0.3.0',
    lockfileVersion: 3,
    packages: {
      '': {
        name: 'misskey-key-bridge',
        version: '0.3.0',
      },
    },
  }), 'utf8');
  await writeFile(join(dir, 'docs', 'release-0.3.0.md'), '# Release 0.3.0\n', 'utf8');
  await writeFile(join(dir, 'scripts', 'publish-check.mjs'), `
import { spawnSync } from 'node:child_process';
const status = spawnSync('git', ['status', '--short'], { encoding: 'utf8' });
if (status.status !== 0) process.exit(1);
if (status.stdout.trim()) {
  console.error('fatal: Publish check failed: git worktree is not clean');
  process.exit(1);
}
console.log('publish-check: fixture ready');
`, 'utf8');

  try {
    assert.equal((await execGit(['init', '--bare'], { cwd: remoteDir })).code, 0);
    assert.equal((await execGit(['init'], { cwd: dir })).code, 0);
    assert.equal((await execGit(['config', 'user.email', 'test@example.local'], { cwd: dir })).code, 0);
    assert.equal((await execGit(['config', 'user.name', 'Test User'], { cwd: dir })).code, 0);
    assert.equal((await execGit(['add', '.'], { cwd: dir })).code, 0);
    assert.equal((await execGit(['commit', '-m', 'release fixture'], { cwd: dir })).code, 0);
    assert.equal((await execGit(['tag', 'v0.3.0'], { cwd: dir })).code, 0);
    assert.equal((await execGit(['remote', 'add', 'origin', remoteDir], { cwd: dir })).code, 0);

    const result = await execNode([join(process.cwd(), 'scripts/publish-private.mjs')], { cwd: dir });
    const remoteHeads = await execGit(['--git-dir', remoteDir, 'show-ref']);

    assert.equal(result.code, 0);
    assert.match(result.stdout, /publish-private: pushed/);
    assert.match(remoteHeads.stdout, /refs\/heads\/master|refs\/heads\/main/);
    assert.match(remoteHeads.stdout, /refs\/tags\/v0\.3\.0/);
  } finally {
    await rm(remoteDir, { recursive: true, force: true });
    await rm(dir, { recursive: true, force: true });
  }
});

test('index config failures print a concise fatal message', async () => {
  const dir = await makeTempDir('bridge-index-cli-');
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

test('index scan prints queue and Meta API preflight stats', async () => {
  const dir = await makeTempDir('bridge-index-scan-');
  const configPath = join(dir, 'scan.json');
  await writeFile(configPath, JSON.stringify({
    misskey: {
      baseUrl: 'http://127.0.0.1:1',
      token: 'token',
      historyTimeoutMs: 10,
    },
    match: {
      roomIds: [],
    },
    output: {
      path: join(dir, 'out.txt'),
    },
    validation: {
      baseUrl: 'https://api.example/v1',
    },
    metapi: {
      baseUrl: 'http://127.0.0.1:4000',
      token: 'token',
    },
  }), 'utf8');

  try {
    const result = await execNode(['src/index.js', '--scan-once', configPath]);
    const body = JSON.parse(result.stdout);

    assert.equal(result.code, 0);
    assert.equal(body.scanned, 0);
    assert.deepEqual(body.counts, {});
    assert.equal(typeof body.queue.dropped, 'number');
    assert.deepEqual(body.metapiPreflight, {
      checks: 0,
      cacheHits: 0,
      inFlightHits: 0,
      cached: false,
      inFlight: false,
      cacheTtlMs: 30000,
      failureCacheTtlMs: 5000,
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
