import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import {
  buildScanHandoffReport,
  scanHandoffFailureMessage,
  scanHandoffReportPassed,
} from '../src/scanHandoffCheck.js';
import { makeTempDir } from '../test-support/tempDir.js';

function execNode(args, options = {}) {
  return new Promise((resolve) => {
    execFile(process.execPath, args, {
      cwd: options.cwd || process.cwd(),
      env: {
        ...process.env,
        OPENAI_API_KEY: '',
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

const baseConfig = {
  misskey: {
    baseUrl: 'https://misskey.example',
    token: 'secret-token',
  },
  match: {
    roomIds: ['room-secret-id'],
    usernames: ['allowed'],
    contentRegex: 'sk-[A-Za-z0-9_-]{6,}',
  },
  output: {
    path: 'out.txt',
  },
  validation: {
    baseUrl: 'https://api.example/v1',
  },
  metapi: {
    baseUrl: 'https://metapi.example',
    token: 'metapi-token',
  },
  verification: {
    scanHandoffProbeKey: 'sk-brv-safe',
  },
};

test('scan handoff check reports probe readiness without raw ids or content', async () => {
  const report = await buildScanHandoffReport(baseConfig, {
    limit: 100,
    fetch: async (url) => {
      if (String(url).endsWith('/api/i')) {
        return new Response(JSON.stringify({ id: 'token-user', username: 'allowed' }), { status: 200 });
      }
      return new Response(JSON.stringify([
        {
          id: 'msg-secret-1',
          text: 'sk-brv-safe',
          roomId: 'room-secret-id',
          user: { id: 'user-secret-1', username: 'allowed' },
        },
        {
          id: 'msg-secret-2',
          text: 'sk-brv-safe',
          roomId: 'room-secret-id',
          user: { id: 'user-secret-2', username: 'blocked' },
        },
        {
          id: 'msg-secret-3',
          text: 'sk-other-safe',
          roomId: 'room-secret-id',
          user: { id: 'user-secret-1', username: 'allowed' },
        },
      ]), { status: 200 });
    },
    env: {},
  });

  assert.equal(report.ok, true);
  assert.equal(scanHandoffReportPassed(report), true);
  assert.equal(report.totals.roomsConfigured, 1);
  assert.equal(report.totals.fetched, 3);
  assert.equal(report.totals.probeConfigured, true);
  assert.equal(report.totals.probeMatchesExtractRegex, true);
  assert.equal(report.totals.matchedByCurrentRules, 2);
  assert.equal(report.totals.matchedKeyLikeMessages, 2);
  assert.equal(report.totals.probeSeenInConfiguredRooms, 2);
  assert.equal(report.totals.probeSeenButSenderBlocked, 1);
  assert.equal(report.totals.importedEligibleProbeByCurrentRules, 1);
  assert.deepEqual(report.senderRules, {
    configured: true,
    counts: {
      senderIds: 0,
      usernames: 1,
      acct: 0,
    },
    currentToken: {
      checked: true,
      ok: true,
      status: 200,
      matches: true,
    },
  });
  assert.equal(report.rooms[0].roomIndex, 1);
  assert.equal(report.failure, null);

  const serialized = JSON.stringify(report);
  assert.equal(serialized.includes('sk-brv-safe'), false);
  assert.equal(serialized.includes('sk-other-safe'), false);
  assert.equal(serialized.includes('secret-token'), false);
  assert.equal(serialized.includes('room-secret-id'), false);
  assert.equal(serialized.includes('msg-secret'), false);
  assert.equal(serialized.includes('user-secret'), false);
});

test('scan handoff check distinguishes missing probe from unreadable history', async () => {
  const report = await buildScanHandoffReport(baseConfig, {
    limit: 100,
    fetch: async () => new Response(JSON.stringify([
      {
        id: 'msg-secret-1',
        text: 'hello',
        roomId: 'room-secret-id',
        user: { id: 'user-secret-1', username: 'allowed' },
      },
    ]), { status: 200 }),
    env: {},
  });

  assert.equal(report.ok, true);
  assert.equal(scanHandoffReportPassed(report), false);
  assert.equal(report.totals.scanErrors, 0);
  assert.equal(report.totals.probeSeenInConfiguredRooms, 0);
  assert.equal(report.failure.code, 'probe_not_observed');
  assert.equal(report.failure.nextAction, 'post the public scan handoff probe in a configured room under the current content rules');
  assert.equal(scanHandoffFailureMessage(report), 'scan handoff probe was not observed in configured-room history');
});

test('scan handoff check reports when no allowed sender messages are present', async () => {
  const report = await buildScanHandoffReport(baseConfig, {
    limit: 100,
    fetch: async (url) => {
      if (String(url).endsWith('/api/i')) {
        return new Response(JSON.stringify({ id: 'token-user', username: 'blocked' }), { status: 200 });
      }
      return new Response(JSON.stringify([
        {
          id: 'msg-secret-1',
          text: 'hello',
          roomId: 'room-secret-id',
          user: { id: 'user-secret-1', username: 'blocked' },
        },
      ]), { status: 200 });
    },
    env: {},
  });

  assert.equal(report.ok, true);
  assert.equal(scanHandoffReportPassed(report), false);
  assert.equal(report.totals.probeSeenInConfiguredRooms, 0);
  assert.equal(report.totals.allowedSenderMessages, 0);
  assert.equal(report.failure.code, 'no_allowed_sender_messages');
  assert.equal(
    report.failure.nextAction,
    'have a sender matching configured sender rules post the public scan handoff probe; the current token user does not match sender rules',
  );
  assert.equal(report.failure.actions.length, 3);
  assert.match(report.failure.actions[0], /configured sender rules/);
  assert.match(report.failure.actions[1], /allowed sender/);
  assert.match(report.failure.actions[2], /verify:scan-handoff:wait/);
  assert.equal(report.senderRules.currentToken.checked, true);
  assert.equal(report.senderRules.currentToken.matches, false);
  assert.equal(
    scanHandoffFailureMessage(report),
    'no allowed sender messages were found in configured-room history; an allowed sender must post the public scan handoff probe',
  );
  const serialized = JSON.stringify(report);
  assert.equal(serialized.includes('msg-secret'), false);
  assert.equal(serialized.includes('user-secret'), false);
  assert.equal(serialized.includes('token-user'), false);
  assert.equal(serialized.includes('blocked'), false);
});

test('scan handoff check reports capped history limits', async () => {
  let requestedLimit;
  const report = await buildScanHandoffReport(baseConfig, {
    limit: 500,
    fetch: async (_url, options) => {
      requestedLimit = JSON.parse(options.body).limit;
      return new Response(JSON.stringify([]), { status: 200 });
    },
    env: {},
  });

  assert.equal(requestedLimit, 100);
  assert.equal(report.totals.requestedPerRoom, 500);
  assert.equal(report.totals.effectiveLimitPerRoom, 100);
  assert.equal(report.totals.maxLimitPerRoom, 100);
  assert.equal(report.totals.limitCapped, true);
  assert.equal(scanHandoffReportPassed(report), false);
});

test('scan handoff check reads multiple room histories concurrently with timing', async () => {
  const pending = new Map();
  let activeRoomFetches = 0;
  let maxActiveRoomFetches = 0;

  const report = await buildScanHandoffReport({
    ...baseConfig,
    misskey: {
      ...baseConfig.misskey,
      historyConcurrency: 2,
    },
    match: {
      ...baseConfig.match,
      roomIds: ['room-secret-1', 'room-secret-2'],
    },
  }, {
    limit: 100,
    fetch: async (url, options) => {
      if (String(url).endsWith('/api/i')) {
        return new Response(JSON.stringify({ id: 'token-user', username: 'allowed' }), { status: 200 });
      }

      const body = JSON.parse(options.body);
      activeRoomFetches += 1;
      maxActiveRoomFetches = Math.max(maxActiveRoomFetches, activeRoomFetches);
      await new Promise((resolve) => {
        pending.set(body.roomId, resolve);
        if (pending.size === 2) {
          for (const release of pending.values()) release();
        }
      });
      activeRoomFetches -= 1;
      return new Response(JSON.stringify([
        {
          id: `msg-secret-${body.roomId}`,
          text: 'hello',
          roomId: body.roomId,
          user: { id: 'user-secret-1', username: 'allowed' },
        },
      ]), { status: 200 });
    },
    env: {},
  });

  assert.equal(maxActiveRoomFetches, 2);
  assert.equal(report.totals.roomsChecked, 2);
  assert.equal(report.totals.fetched, 2);
  assert.equal(report.rooms.length, 2);
  assert.equal(report.rooms.every((room) => typeof room.durationMs === 'number'), true);
  assert.equal(typeof report.durationMs, 'number');

  const serialized = JSON.stringify(report);
  assert.equal(serialized.includes('room-secret'), false);
  assert.equal(serialized.includes('msg-secret'), false);
});

test('scan handoff check overlaps identity, credential, and room history work', async () => {
  const started = new Set();
  let releaseGate;
  let resolveAllStarted;
  const gate = new Promise((resolve) => {
    releaseGate = resolve;
  });
  const allStarted = new Promise((resolve) => {
    resolveAllStarted = resolve;
  });
  const markStarted = (name) => {
    started.add(name);
    if (started.size === 3) resolveAllStarted();
  };
  const failTimer = setTimeout(() => {
    resolveAllStarted(new Error(`only started: ${Array.from(started).join(',')}`));
  }, 1000);
  failTimer.unref?.();

  const reportPromise = buildScanHandoffReport(baseConfig, {
    limit: 100,
    fetch: async (url) => {
      if (String(url).endsWith('/api/i')) {
        markStarted('identity');
        await gate;
        return new Response(JSON.stringify({ id: 'token-user', username: 'allowed' }), { status: 200 });
      }
      markStarted('room');
      await gate;
      return new Response(JSON.stringify([
        {
          id: 'msg-secret-1',
          text: 'sk-brv-safe',
          roomId: 'room-secret-id',
          user: { id: 'user-secret-1', username: 'allowed' },
        },
      ]), { status: 200 });
    },
    env: {},
    resolveValidationCredential: async () => {
      markStarted('credential');
      await gate;
      return {
        ok: true,
        key: 'sk-other-safe',
        validation: {
          baseUrl: 'https://provider.example/v1',
          endpoint: 'responses',
        },
      };
    },
  });

  try {
    const startResult = await allStarted;
    if (startResult instanceof Error) throw startResult;
  } finally {
    clearTimeout(failTimer);
    releaseGate();
  }

  const report = await reportPromise;

  assert.equal(scanHandoffReportPassed(report), true);
  assert.equal(typeof report.timings.validationCredentialMs, 'number');
  assert.equal(typeof report.timings.senderRulesMs, 'number');
  assert.equal(typeof report.timings.roomScanMs, 'number');
  assert.equal(typeof report.durationMs, 'number');
  assert.equal(JSON.stringify(report).includes('sk-brv-safe'), false);
});

test('scan handoff check reports a configured probe that cannot be extracted', async () => {
  const report = await buildScanHandoffReport({
    ...baseConfig,
    verification: {
      scanHandoffProbeKey: 'public-marker',
    },
  }, {
    limit: 100,
    fetch: async () => new Response(JSON.stringify([
      {
        id: 'msg-secret-1',
        text: 'public-marker',
        roomId: 'room-secret-id',
        user: { id: 'user-secret-1', username: 'allowed' },
      },
    ]), { status: 200 }),
    env: {},
  });

  assert.equal(report.ok, true);
  assert.equal(scanHandoffReportPassed(report), false);
  assert.equal(report.totals.probeConfigured, true);
  assert.equal(report.totals.probeMatchesExtractRegex, false);
  assert.equal(scanHandoffFailureMessage(report), 'configured scan handoff probe does not match key.extractRegex');
});

test('scan handoff check rejects a probe that equals the validation credential', async () => {
  const report = await buildScanHandoffReport({
    ...baseConfig,
    validation: {
      ...baseConfig.validation,
      testKey: 'sk-brv-safe',
    },
  }, {
    limit: 100,
    fetch: async () => new Response(JSON.stringify([
      {
        id: 'msg-secret-1',
        text: 'sk-brv-safe',
        roomId: 'room-secret-id',
        user: { id: 'user-secret-1', username: 'allowed' },
      },
    ]), { status: 200 }),
    env: {},
  });

  assert.equal(report.ok, true);
  assert.equal(scanHandoffReportPassed(report), false);
  assert.equal(report.totals.probeEqualsValidationKey, true);
  assert.equal(report.totals.importedEligibleProbeByCurrentRules, 1);
  assert.equal(scanHandoffFailureMessage(report), 'configured scan handoff probe must differ from the validation credential');
});

test('scan handoff check rejects a probe that equals Codex fallback credential', async () => {
  const report = await buildScanHandoffReport({
    ...baseConfig,
    validation: {
      baseUrl: 'https://api.example/v1',
    },
  }, {
    limit: 100,
    fetch: async () => new Response(JSON.stringify([
      {
        id: 'msg-secret-1',
        text: 'sk-brv-safe',
        roomId: 'room-secret-id',
        user: { id: 'user-secret-1', username: 'allowed' },
      },
    ]), { status: 200 }),
    env: {},
    resolveValidationCredential: async () => ({
      ok: true,
      source: 'codex',
      key: 'sk-brv-safe',
      validation: {
        baseUrl: 'https://provider.example/v1',
        endpoint: 'responses',
      },
    }),
  });

  assert.equal(report.ok, true);
  assert.equal(scanHandoffReportPassed(report), false);
  assert.equal(report.totals.probeEqualsValidationKey, true);
  assert.equal(scanHandoffFailureMessage(report), 'configured scan handoff probe must differ from the validation credential');
  assert.equal(JSON.stringify(report).includes('sk-brv-safe'), false);
});

test('scan handoff check keeps probe mode usable when Codex fallback is unavailable', async () => {
  const report = await buildScanHandoffReport(baseConfig, {
    limit: 100,
    fetch: async () => new Response(JSON.stringify([
      {
        id: 'msg-secret-1',
        text: 'sk-brv-safe',
        roomId: 'room-secret-id',
        user: { id: 'user-secret-1', username: 'allowed' },
      },
    ]), { status: 200 }),
    env: {},
    resolveValidationCredential: async () => ({
      ok: false,
      source: 'codex',
      message: 'Codex config.toml and auth.json are required for Codex validation fallback',
    }),
  });

  assert.equal(report.ok, true);
  assert.equal(report.totals.probeEqualsValidationKey, false);
  assert.equal(scanHandoffReportPassed(report), true);
});

test('scan handoff check reports observed probe blocked by sender rules', async () => {
  const report = await buildScanHandoffReport(baseConfig, {
    limit: 100,
    fetch: async () => new Response(JSON.stringify([
      {
        id: 'msg-secret-1',
        text: 'sk-brv-safe',
        roomId: 'room-secret-id',
        user: { id: 'user-secret-1', username: 'blocked' },
      },
    ]), { status: 200 }),
    env: {},
  });

  assert.equal(report.ok, true);
  assert.equal(scanHandoffReportPassed(report), false);
  assert.equal(report.totals.probeSeenInConfiguredRooms, 1);
  assert.equal(report.totals.importedEligibleProbeByCurrentRules, 0);
  assert.equal(scanHandoffFailureMessage(report), 'scan handoff probe was observed but did not satisfy current sender/content/room rules');
});

test('scan handoff check supports non-probe key-like input mode', async () => {
  const report = await buildScanHandoffReport({
    ...baseConfig,
    verification: {},
  }, {
    limit: 100,
    fetch: async () => new Response(JSON.stringify([
      {
        id: 'msg-secret-1',
        text: 'sk-other-safe',
        roomId: 'room-secret-id',
        user: { id: 'user-secret-1', username: 'allowed' },
      },
    ]), { status: 200 }),
    env: {},
  });

  assert.equal(report.ok, true);
  assert.equal(report.totals.probeConfigured, false);
  assert.equal(report.totals.matchedKeyLikeMessages, 1);
  assert.equal(scanHandoffReportPassed(report), true);
});

test('scan handoff check gives token-safe public-probe guidance when no probe is configured', async () => {
  const report = await buildScanHandoffReport({
    ...baseConfig,
    verification: {},
  }, {
    limit: 100,
    fetch: async () => new Response(JSON.stringify([
      {
        id: 'msg-secret-1',
        text: 'hello',
        roomId: 'room-secret-id',
        user: { id: 'user-secret-1', username: 'allowed' },
      },
    ]), { status: 200 }),
    env: {},
  });

  assert.equal(report.ok, true);
  assert.equal(scanHandoffReportPassed(report), false);
  assert.equal(report.totals.probeConfigured, false);
  assert.equal(report.totals.matchedKeyLikeMessages, 0);
  assert.equal(report.failure.code, 'no_probe_or_matched_key_like_message');
  assert.match(report.failure.nextAction, /verification\.scanHandoffProbeKey/);
  assert.equal(report.failure.actions.length, 3);
  assert.match(report.failure.actions[0], /non-secret public marker/);
  assert.match(report.failure.actions[1], /allowed sender/);
  assert.match(report.failure.actions[2], /verify:scan-handoff:wait/);

  const serialized = JSON.stringify(report);
  assert.equal(serialized.includes('secret-token'), false);
  assert.equal(serialized.includes('room-secret-id'), false);
  assert.equal(serialized.includes('msg-secret'), false);
  assert.equal(serialized.includes('user-secret'), false);
});

test('scan handoff check reports scan errors and empty room configuration', async () => {
  const scanError = await buildScanHandoffReport(baseConfig, {
    limit: 100,
    fetch: async () => new Response(JSON.stringify({ message: 'room timed out' }), { status: 504 }),
    env: {},
  });
  assert.equal(scanError.ok, false);
  assert.equal(scanError.totals.scanErrors, 1);
  assert.equal(scanHandoffFailureMessage(scanError), 'scan handoff input check recorded 1 scan_error result(s)');

  const noRooms = await buildScanHandoffReport({
    ...baseConfig,
    match: { ...baseConfig.match, roomIds: [] },
  }, { env: {} });
  assert.equal(noRooms.ok, true);
  assert.equal(scanHandoffReportPassed(noRooms), false);
  assert.equal(scanHandoffFailureMessage(noRooms), 'scan handoff input check has no configured rooms');
});

test('scan handoff check CLI exits nonzero without printing secrets when input is not ready', async () => {
  const dir = await makeTempDir('bridge-scan-handoff-cli-');
  const configPath = join(dir, 'config.json');
  await writeFile(configPath, JSON.stringify({
    misskey: {
      baseUrl: 'http://127.0.0.1:1',
      token: 'misskey-secret-token',
    },
    match: {
      roomIds: [],
    },
    output: {
      path: join(dir, 'out.txt'),
    },
    validation: {
      baseUrl: 'https://api.example/v1',
      testKey: 'validation-secret-key',
    },
    metapi: {
      baseUrl: 'http://127.0.0.1:4000',
      token: 'metapi-secret-token',
    },
    verification: {
      scanHandoffProbeKey: 'sk-brv-safe',
    },
  }), 'utf8');

  try {
    const result = await execNode(['scripts/scan-handoff-check.mjs', configPath]);

    assert.equal(result.code, 1);
    assert.match(result.stdout, /"readyForStrictScan": false/);
    assert.match(result.stdout, /"code": "no_configured_rooms"/);
    assert.match(result.stderr, /no configured rooms/);
    assert.match(result.stderr, /next action: configure at least one match\.roomIds entry/);
    assert.doesNotMatch(result.stdout, /misskey-secret-token|metapi-secret-token|validation-secret-key|sk-brv-safe/);
    assert.doesNotMatch(result.stderr, /misskey-secret-token|metapi-secret-token|validation-secret-key|sk-brv-safe/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('scan handoff check CLI wait mode times out without weakening readiness or printing secrets', async () => {
  const dir = await makeTempDir('bridge-scan-handoff-wait-');
  const configPath = join(dir, 'config.json');
  await writeFile(configPath, JSON.stringify({
    misskey: {
      baseUrl: 'http://127.0.0.1:1',
      token: 'misskey-secret-token',
    },
    match: {
      roomIds: [],
    },
    output: {
      path: join(dir, 'out.txt'),
    },
    validation: {
      baseUrl: 'https://api.example/v1',
      testKey: 'validation-secret-key',
    },
    metapi: {
      baseUrl: 'http://127.0.0.1:4000',
      token: 'metapi-secret-token',
    },
    verification: {
      scanHandoffProbeKey: 'sk-brv-safe',
    },
  }), 'utf8');

  try {
    const result = await execNode([
      'scripts/scan-handoff-check.mjs',
      '--wait',
      configPath,
      '100',
      '1',
      '1',
    ]);
    const report = JSON.parse(result.stdout);

    assert.equal(result.code, 1);
    assert.equal(report.readyForStrictScan, false);
    assert.equal(report.failure.code, 'no_configured_rooms');
    assert.equal(report.wait.enabled, true);
    assert.ok(report.wait.attempts >= 1);
    assert.equal(report.wait.timeoutMs, 1);
    assert.equal(report.wait.pollIntervalMs, 1);
    assert.equal(report.wait.timedOut, true);
    assert.equal(report.wait.finalReadyForStrictScan, false);
    assert.equal(report.wait.lastFailureCode, 'no_configured_rooms');
    assert.match(report.wait.lastFailureMessage, /no configured rooms/);
    assert.match(report.wait.lastNextAction, /match\.roomIds/);
    assert.match(result.stderr, /next action: configure at least one match\.roomIds entry/);
    assert.doesNotMatch(result.stdout, /misskey-secret-token|metapi-secret-token|validation-secret-key|sk-brv-safe/);
    assert.doesNotMatch(result.stderr, /misskey-secret-token|metapi-secret-token|validation-secret-key|sk-brv-safe/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('scan handoff check CLI removes disabled TLS verification from its environment', async () => {
  const dir = await makeTempDir('bridge-scan-handoff-tls-');
  const configPath = join(dir, 'config.json');
  await writeFile(configPath, JSON.stringify({
    misskey: {
      baseUrl: 'http://127.0.0.1:1',
      token: 'misskey-secret-token',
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
      token: 'metapi-secret-token',
    },
  }), 'utf8');

  try {
    const result = await execNode(['scripts/scan-handoff-check.mjs', configPath], {
      env: {
        NODE_TLS_REJECT_UNAUTHORIZED: '0',
      },
    });
    const report = JSON.parse(result.stdout);

    assert.equal(result.code, 1);
    assert.equal(report.environment.tlsVerificationDisabledEnvRemoved, true);
    assert.doesNotMatch(result.stderr, /NODE_TLS_REJECT_UNAUTHORIZED/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
