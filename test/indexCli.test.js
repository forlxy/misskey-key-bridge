import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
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
        ...(options.env || {}),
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
  assert.match(result.stdout, /scan-handoff-check\.mjs/);
  assert.match(result.stdout, /release-status\.mjs/);
  assert.match(result.stdout, /verify:scan-handoff:wait/);
  assert.match(result.stdout, /publish-check\.mjs/);
  assert.match(result.stdout, /git diff --cached --check/);
  assert.match(result.stdout, /push remote presence report/);
  assert.equal(result.stderr, '');
});

test('release status help exits cleanly', async () => {
  const result = await execNode(['scripts/release-status.mjs', '--help']);

  assert.equal(result.code, 0);
  assert.match(result.stdout, /verify:release-status/);
  assert.match(result.stdout, /token-safe scan handoff/);
  assert.match(result.stdout, /one token-safe JSON status report/);
  assert.equal(result.stderr, '');
});

test('scan handoff check help exits cleanly', async () => {
  const result = await execNode(['scripts/scan-handoff-check.mjs', '--help']);

  assert.equal(result.code, 0);
  assert.match(result.stdout, /Usage:/);
  assert.match(result.stdout, /verify:scan-handoff/);
  assert.match(result.stdout, /verify:scan-handoff:wait/);
  assert.match(result.stdout, /without printing message content/);
  assert.equal(result.stderr, '');
});

test('release check real mode rejects invalid real gate arguments early', async () => {
  const result = await execNode([
    'scripts/release-check.mjs',
    '--real',
    '--timeout-ms',
    '9999',
    '--scan-limit',
    '1',
  ]);

  assert.equal(result.code, 1);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /fatal: --timeout-ms must be at least 10000/);
  assert.doesNotMatch(result.stdout + result.stderr, /release-check: release script syntax/);
  assert.doesNotMatch(result.stdout + result.stderr, /scan handoff input check/);
});

test('release check real mode delegates validation key handling to real verification', async () => {
  const dir = await makeTempDir('bridge-release-real-delegate-');
  await mkdir(join(dir, 'scripts'), { recursive: true });
  await mkdir(join(dir, 'test'), { recursive: true });

  await writeFile(join(dir, 'scripts', 'release-check.mjs'), 'export {};\n', 'utf8');
  await writeFile(join(dir, 'scripts', 'scan-handoff-check.mjs'), `
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
const previous = existsSync('scan-handoff-ran.json')
  ? JSON.parse(readFileSync('scan-handoff-ran.json', 'utf8'))
  : { count: 0 };
writeFileSync('scan-handoff-ran.json', JSON.stringify({
  count: previous.count + 1,
  argv: process.argv.slice(2),
  openaiApiKey: process.env.OPENAI_API_KEY || null,
}), 'utf8');
`, 'utf8');
  await writeFile(join(dir, 'scripts', 'release-status.mjs'), 'export {};\n', 'utf8');
  await writeFile(join(dir, 'scripts', 'publish-check.mjs'), 'export {};\n', 'utf8');
  await writeFile(join(dir, 'scripts', 'publish-private.mjs'), 'export {};\n', 'utf8');
  await writeFile(join(dir, 'scripts', 'real-verify-with-metapi.mjs'), `
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
const previous = existsSync('real-ran.json')
  ? JSON.parse(readFileSync('real-ran.json', 'utf8'))
  : { count: 0 };
writeFileSync('real-ran.json', JSON.stringify({
  count: previous.count + 1,
  argv: process.argv.slice(2),
  openaiApiKey: process.env.OPENAI_API_KEY || null,
}), 'utf8');
`, 'utf8');
  await writeFile(join(dir, 'test', 'fixture.test.js'), `
import test from 'node:test';
test('fixture passes', () => {});
`, 'utf8');
  await writeFile(join(dir, 'config.local.json'), JSON.stringify({
    validation: {
      testKey: 'configured-release-secret',
    },
  }), 'utf8');

  try {
    assert.equal((await execGit(['init'], { cwd: dir })).code, 0);

    const result = await execNode([
      join(process.cwd(), 'scripts/release-check.mjs'),
      '--real',
      'config.local.json',
      '10000',
      '1',
    ], { cwd: dir });
    const handoffMarker = JSON.parse(await readFile(join(dir, 'scan-handoff-ran.json'), 'utf8'));
    const marker = JSON.parse(await readFile(join(dir, 'real-ran.json'), 'utf8'));

    assert.equal(result.code, 0);
    assert.match(result.stdout, /release-check: scan handoff input check/);
    assert.match(result.stdout, /release-check: real verification 3 pass\(es\)/);
    assert.doesNotMatch(result.stdout, /release-check: real verification 1\/3/);
    assert.equal(handoffMarker.count, 1);
    assert.deepEqual(handoffMarker.argv, ['config.local.json', '1']);
    assert.equal(handoffMarker.openaiApiKey, null);
    assert.equal(marker.count, 1);
    assert.deepEqual(marker.argv, ['config.local.json', '10000', '1', '--passes', '3']);
    assert.equal(marker.openaiApiKey, null);
    assert.doesNotMatch(result.stdout, /configured-release-secret/);
    assert.doesNotMatch(result.stderr, /configured-release-secret/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('release check real mode stops before real verification when scan handoff is not ready', async () => {
  const dir = await makeTempDir('bridge-release-real-handoff-');
  await mkdir(join(dir, 'scripts'), { recursive: true });
  await mkdir(join(dir, 'test'), { recursive: true });

  await writeFile(join(dir, 'scripts', 'release-check.mjs'), 'export {};\n', 'utf8');
  await writeFile(join(dir, 'scripts', 'scan-handoff-check.mjs'), `
import { writeFileSync } from 'node:fs';
writeFileSync('scan-handoff-ran.json', JSON.stringify({
  argv: process.argv.slice(2),
  openaiApiKey: process.env.OPENAI_API_KEY || null,
}), 'utf8');
console.error('scan handoff input is not ready');
process.exitCode = 1;
`, 'utf8');
  await writeFile(join(dir, 'scripts', 'release-status.mjs'), 'export {};\n', 'utf8');
  await writeFile(join(dir, 'scripts', 'publish-check.mjs'), 'export {};\n', 'utf8');
  await writeFile(join(dir, 'scripts', 'publish-private.mjs'), 'export {};\n', 'utf8');
  await writeFile(join(dir, 'scripts', 'real-verify-with-metapi.mjs'), `
import { writeFileSync } from 'node:fs';
writeFileSync('real-ran.json', 'true', 'utf8');
`, 'utf8');
  await writeFile(join(dir, 'test', 'fixture.test.js'), `
import test from 'node:test';
test('fixture passes', () => {});
`, 'utf8');
  await writeFile(join(dir, 'config.local.json'), JSON.stringify({
    validation: {
      testKey: 'configured-release-secret',
    },
  }), 'utf8');

  try {
    const result = await execNode([
      join(process.cwd(), 'scripts/release-check.mjs'),
      '--real',
      'config.local.json',
      '10000',
      '7',
    ], { cwd: dir });
    const handoffMarker = JSON.parse(await readFile(join(dir, 'scan-handoff-ran.json'), 'utf8'));

    assert.equal(result.code, 1);
    assert.match(result.stdout, /release-check: scan handoff input check/);
    assert.doesNotMatch(result.stdout, /release-check: real verification \d+ pass\(es\)/);
    assert.match(result.stderr, /scan handoff input is not ready/);
    assert.match(result.stderr, /fatal: scan handoff input check failed: exit=1 signal=none/);
    assert.deepEqual(handoffMarker.argv, ['config.local.json', '7']);
    assert.equal(handoffMarker.openaiApiKey, null);
    assert.doesNotMatch(result.stdout, /configured-release-secret/);
    assert.doesNotMatch(result.stderr, /configured-release-secret/);
    await assert.rejects(() => readFile(join(dir, 'real-ran.json'), 'utf8'));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('release status reports scan handoff blocker without printing secrets', async () => {
  const dir = await makeTempDir('bridge-release-status-blocked-');
  await mkdir(join(dir, 'scripts'), { recursive: true });
  await writeFile(join(dir, 'package.json'), JSON.stringify({
    name: 'misskey-key-bridge',
    version: '0.5.0',
  }), 'utf8');
  await writeFile(join(dir, 'scripts', 'release-check.mjs'), `
console.log('release fixture passed');
`, 'utf8');
  await writeFile(join(dir, 'scripts', 'scan-handoff-check.mjs'), `
console.log(JSON.stringify({
  readyForStrictScan: false,
  totals: {
    roomsChecked: 1,
    scanErrors: 0,
    fetched: 100,
    allowedSenderMessages: 0,
    matchedKeyLikeMessages: 0,
    probeSeenInConfiguredRooms: 0
  },
  timings: { roomScanMs: 12 },
  failure: {
    code: 'no_allowed_sender_messages',
    nextAction: 'have an allowed sender post the public scan handoff probe',
    actions: ['post the public probe from the allowed sender']
  }
}, null, 2));
console.error('scan-handoff-check: action: post the public probe from the allowed sender');
process.exitCode = 1;
`, 'utf8');
  await writeFile(join(dir, 'scripts', 'publish-check.mjs'), `
console.error('fatal: Publish check failed: HEAD is not tagged as v0.5.0');
process.exitCode = 1;
`, 'utf8');
  await writeFile(join(dir, 'config.local.json'), JSON.stringify({
    validation: {
      testKey: 'configured-release-secret',
    },
  }), 'utf8');

  try {
    const result = await execNode([
      join(process.cwd(), 'scripts/release-status.mjs'),
      'config.local.json',
      '100',
    ], { cwd: dir });
    const report = JSON.parse(result.stdout);

    assert.equal(result.code, 1);
    assert.equal(report.ok, false);
    assert.equal(report.version, '0.5.0');
    assert.equal(report.checks.release.ok, true);
    assert.equal(report.checks.scanHandoff.readyForStrictScan, false);
    assert.equal(report.checks.scanHandoff.failureCode, 'no_allowed_sender_messages');
    assert.equal(report.checks.publish.missingVersionTag, true);
    assert.equal(report.decision.canRunStrictReal, false);
    assert.match(report.decision.nextAction, /allowed sender/);
    assert.match(report.decision.actions[0], /public probe/);
    assert.doesNotMatch(result.stdout, /configured-release-secret/);
    assert.equal(result.stderr, '');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('release status keeps tag blocked until strict real gate is rerun', async () => {
  const dir = await makeTempDir('bridge-release-status-tag-');
  await mkdir(join(dir, 'scripts'), { recursive: true });
  await writeFile(join(dir, 'package.json'), JSON.stringify({
    name: 'misskey-key-bridge',
    version: '0.5.0',
  }), 'utf8');
  await writeFile(join(dir, 'scripts', 'release-check.mjs'), 'export {};\n', 'utf8');
  await writeFile(join(dir, 'scripts', 'scan-handoff-check.mjs'), `
console.log(JSON.stringify({
  readyForStrictScan: true,
  totals: {
    roomsChecked: 1,
    scanErrors: 0,
    fetched: 100,
    allowedSenderMessages: 1,
    matchedKeyLikeMessages: 1,
    probeSeenInConfiguredRooms: 1
  },
  timings: { roomScanMs: 10 }
}));
`, 'utf8');
  await writeFile(join(dir, 'scripts', 'publish-check.mjs'), `
console.error('fatal: Publish check failed: HEAD is not tagged as v0.5.0');
process.exitCode = 1;
`, 'utf8');

  try {
    const result = await execNode([
      join(process.cwd(), 'scripts/release-status.mjs'),
      '--config',
      'config.local.json',
      '--scan-limit',
      '100',
    ], { cwd: dir });
    const report = JSON.parse(result.stdout);

    assert.equal(result.code, 1);
    assert.equal(report.checks.release.ok, true);
    assert.equal(report.checks.scanHandoff.readyForStrictScan, true);
    assert.equal(report.checks.publish.missingVersionTag, true);
    assert.equal(report.decision.canRunStrictReal, true);
    assert.equal(report.decision.canTag, false);
    assert.match(report.decision.nextAction, /verify:release:real/);
    assert.match(report.decision.nextAction, /tag v0\.5\.0/);
    assert.equal(result.stderr, '');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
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

test('release evidence docs distinguish historical runs from current checkout proof', async () => {
  const release = await readFile(join(process.cwd(), 'docs/release-0.5.0.md'), 'utf8');
  const workQueue = await readFile(join(process.cwd(), 'docs/work-queue.md'), 'utf8');

  assert.match(release, /historical 0\.5\.0 release-preparation results/i);
  assert.match(release, /Current checkout validation must rerun `npm run verify:release`/);
  assert.match(workQueue, /cumulative historical evidence/);
  assert.match(workQueue, /NAS deployment remains blocked until an approved deployment target/);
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

test('index probe removes disabled TLS verification env from report', async () => {
  const dir = await makeTempDir('bridge-index-probe-tls-');
  const configPath = join(dir, 'probe.json');
  await writeFile(configPath, JSON.stringify({
    misskey: {
      baseUrl: 'http://127.0.0.1:65535',
      token: 'token',
      channels: [],
      probeTimeoutMs: 10,
      streamProbeTimeoutMs: 10,
    },
    match: {
      roomIds: [],
    },
    output: {
      path: join(dir, 'out.txt'),
    },
    validation: {
      baseUrl: 'https://127.0.0.1:65535/v1',
      testKey: 'sk-test',
      timeoutMs: 10,
    },
    metapi: {
      baseUrl: 'http://127.0.0.1:65535',
      token: 'token',
      timeoutMs: 10,
    },
    codexAuth: {
      path: dir,
    },
  }), 'utf8');

  try {
    const result = await execNode(['src/index.js', '--probe', configPath], {
      env: { NODE_TLS_REJECT_UNAUTHORIZED: '0' },
    });
    const body = JSON.parse(result.stdout);

    assert.equal(result.code, 1);
    assert.equal(result.stderr, '');
    assert.deepEqual(body.environment, {
      tlsVerificationDisabledEnvRemoved: true,
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('index import-test removes disabled TLS verification env from report', async () => {
  const dir = await makeTempDir('bridge-index-import-tls-');
  const configPath = join(dir, 'import.json');
  await writeFile(configPath, JSON.stringify({
    misskey: {
      baseUrl: 'https://misskey.example',
      token: 'token',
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
      baseUrl: 'http://127.0.0.1:65535',
      token: 'token',
    },
  }), 'utf8');

  try {
    const result = await execNode(['src/index.js', '--import-test-key', configPath], {
      env: {
        CODEX_HOME: join(dir, 'codex-home'),
        NODE_TLS_REJECT_UNAUTHORIZED: '0',
      },
    });
    const body = JSON.parse(result.stdout);

    assert.equal(result.code, 1);
    assert.equal(result.stderr, '');
    assert.equal(body.status, 'missing_key');
    assert.deepEqual(body.environment, {
      tlsVerificationDisabledEnvRemoved: true,
    });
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
    const result = await execNode(['src/index.js', '--scan-once', configPath], {
      env: { NODE_TLS_REJECT_UNAUTHORIZED: '0' },
    });
    const body = JSON.parse(result.stdout);

    assert.equal(result.code, 0);
    assert.equal(result.stderr, '');
    assert.equal(body.scanned, 0);
    assert.deepEqual(body.counts, {});
    assert.deepEqual(body.environment, {
      tlsVerificationDisabledEnvRemoved: true,
    });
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

test('index scan exits nonzero when room history scan records errors', async () => {
  const dir = await makeTempDir('bridge-index-scan-error-');
  const configPath = join(dir, 'scan-error.json');
  await writeFile(configPath, JSON.stringify({
    misskey: {
      baseUrl: 'http://127.0.0.1:65535',
      token: 'token',
      historyTimeoutMs: 10,
    },
    match: {
      roomIds: ['room-1'],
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

    assert.equal(result.code, 1);
    assert.equal(body.scanned, 1);
    assert.equal(body.counts.scan_error, 1);
    assert.match(result.stderr, /room 1:/);
    assert.equal(result.stderr.includes('room-1'), false);
    assert.equal(result.stdout.includes('room-1'), false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
