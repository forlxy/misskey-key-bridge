import { resolveValidationCredential } from './codexValidationConfig.js';
import { extractKey } from './keyExtractor.js';
import { compileRegex, messageMatches } from './matcher.js';
import { normalizeMisskeyEvent } from './message.js';
import { fetchRoomTimeline, timelineMessageToEvent } from './misskeyChatHistory.js';
import { assertHttpsOrLoopbackUrl } from './safeUrl.js';
import { createTimeoutSignal, mergeSignals } from './timeout.js';

const MAX_HISTORY_LIMIT = 100;

function list(value) {
  return Array.isArray(value) ? value.filter((item) => typeof item === 'string' && item.trim()) : [];
}

function matchesAnyRule(value, rules) {
  const normalized = String(value || '').trim().toLowerCase();
  if (!normalized) return false;
  return list(rules).some((rule) => rule.trim().toLowerCase() === normalized);
}

function senderRuleCounts(rules = {}) {
  return {
    senderIds: list(rules.senderIds).length,
    usernames: list(rules.usernames).length,
    acct: list(rules.acct).length,
  };
}

function hasSenderRules(rules = {}) {
  const counts = senderRuleCounts(rules);
  return counts.senderIds > 0 || counts.usernames > 0 || counts.acct > 0;
}

function normalizeLimit(value, fallback = 100) {
  const parsed = Number(value ?? fallback);
  const requested = Number.isFinite(parsed) ? Math.max(1, Math.trunc(parsed)) : fallback;
  const effective = Math.min(MAX_HISTORY_LIMIT, requested);
  return {
    requested,
    effective,
    capped: requested !== effective,
    max: MAX_HISTORY_LIMIT,
  };
}

function normalizeConcurrency(value, fallback = 4) {
  const parsed = Number(value ?? fallback);
  if (!Number.isFinite(parsed)) return Math.max(1, Math.trunc(Number(fallback)));
  return Math.max(1, Math.trunc(parsed));
}

async function mapWithConcurrency(items, concurrency, mapper) {
  const results = new Array(items.length);
  let nextIndex = 0;

  async function worker() {
    while (nextIndex < items.length) {
      const index = nextIndex;
      nextIndex += 1;
      results[index] = await mapper(items[index], index);
    }
  }

  const workers = Array.from(
    { length: Math.min(concurrency, items.length) },
    () => worker(),
  );
  await Promise.all(workers);
  return results;
}

function senderMatches(message, rules = {}) {
  return !hasSenderRules(rules)
    || matchesAnyRule(message.sender?.id, rules.senderIds)
    || matchesAnyRule(message.sender?.username, rules.usernames)
    || matchesAnyRule(message.sender?.acct, rules.acct);
}

function identityMatchesSenderRules(identity, rules = {}) {
  const username = typeof identity?.username === 'string' ? identity.username : '';
  const host = typeof identity?.host === 'string' ? identity.host : '';
  const acct = host ? `${username}@${host}` : username;
  return !hasSenderRules(rules)
    || matchesAnyRule(identity?.id, rules.senderIds)
    || matchesAnyRule(username, rules.usernames)
    || matchesAnyRule(acct, rules.acct);
}

function contentMatches(content, rules = {}, contentRegex = compileRegex(rules.contentRegex)) {
  const text = String(content || '');
  if (rules.prefix && !text.startsWith(String(rules.prefix))) return false;
  if (contentRegex) {
    contentRegex.lastIndex = 0;
    if (!contentRegex.test(text)) return false;
  }
  return true;
}

async function resolveValidationKey(config, options) {
  const credential = await (options.resolveValidationCredential || resolveValidationCredential)(config, options);
  return credential?.ok ? credential.key : '';
}

async function readJson(response) {
  try {
    return await response.json();
  } catch {
    return {};
  }
}

async function buildSenderRulesReport(config, rules, roomIds, options = {}) {
  const counts = senderRuleCounts(rules);
  const configured = counts.senderIds > 0 || counts.usernames > 0 || counts.acct > 0;
  const report = {
    configured,
    counts,
    currentToken: {
      checked: false,
      ok: !configured,
      matches: configured ? null : true,
    },
  };
  if (!configured || roomIds.length < 1) return report;

  const timeout = createTimeoutSignal(
    options.timeoutMs || config.misskey?.probeTimeoutMs || 15000,
    'Misskey identity check',
  );
  try {
    const baseUrl = assertHttpsOrLoopbackUrl(config.misskey.baseUrl, 'misskey.baseUrl');
    const response = await (options.fetch || globalThis.fetch)(new URL('/api/i', baseUrl), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ i: config.misskey.token }),
      signal: mergeSignals(options.signal, timeout.signal),
    });
    const identity = await readJson(response);
    report.currentToken = {
      checked: true,
      ok: response.ok,
      status: response.status,
      matches: response.ok ? identityMatchesSenderRules(identity, rules) : false,
    };
  } catch (error) {
    report.currentToken = {
      checked: true,
      ok: false,
      matches: false,
      errorType: error?.name || 'Error',
    };
  } finally {
    timeout.clear();
  }
  return report;
}

function createTotals(roomIds, limitInfo, eventTypeAllowed, probe, probeMatchesExtractRegex, probeEqualsValidationKey) {
  return {
    roomsConfigured: roomIds.length,
    roomsChecked: 0,
    scanErrors: 0,
    requestedPerRoom: limitInfo.requested,
    effectiveLimitPerRoom: limitInfo.effective,
    maxLimitPerRoom: limitInfo.max,
    limitCapped: limitInfo.capped,
    fetched: 0,
    eventTypeAllowed,
    probeConfigured: Boolean(probe),
    probeMatchesExtractRegex,
    probeEqualsValidationKey,
    matchedByCurrentRules: 0,
    matchedKeyLikeMessages: 0,
    importedEligibleProbeByCurrentRules: 0,
    probeSeenInConfiguredRooms: 0,
    probeSeenButSenderBlocked: 0,
    allowedSenderMessages: 0,
    allowedSenderContentMatches: 0,
    allowedSenderKeyLikeMessages: 0,
  };
}

function buildFailure(report) {
  const totals = report?.totals || {};
  if (scanHandoffReportPassed(report)) return null;
  if (Number(totals.scanErrors || 0) > 0) {
    return {
      code: 'scan_error',
      message: `scan handoff input check recorded ${totals.scanErrors} scan_error result(s)`,
      nextAction: 'fix configured-room history access before running strict real verification',
    };
  }
  if (Number(totals.roomsConfigured || 0) < 1) {
    return {
      code: 'no_configured_rooms',
      message: 'scan handoff input check has no configured rooms',
      nextAction: 'configure at least one match.roomIds entry',
    };
  }
  if (Number(totals.fetched || 0) < 1) {
    return {
      code: 'no_messages',
      message: 'scan handoff input check read no configured-room messages',
      nextAction: 'confirm the configured token can read recent room history',
    };
  }
  if (totals.probeConfigured && !totals.probeMatchesExtractRegex) {
    return {
      code: 'probe_extract_mismatch',
      message: 'configured scan handoff probe does not match key.extractRegex',
      nextAction: 'set verification.scanHandoffProbeKey to a public marker matched by key.extractRegex',
    };
  }
  if (totals.probeConfigured && totals.probeEqualsValidationKey) {
    return {
      code: 'probe_equals_validation_credential',
      message: 'configured scan handoff probe must differ from the validation credential',
      nextAction: 'use a public marker that is not a real validation credential',
    };
  }
  if (
    totals.probeConfigured
    && Number(totals.probeSeenInConfiguredRooms || 0) < 1
    && Number(totals.allowedSenderMessages || 0) < 1
  ) {
    const currentToken = report?.senderRules?.currentToken || {};
    const nextAction = currentToken.checked && currentToken.ok && currentToken.matches === false
      ? 'have a sender matching configured sender rules post the public scan handoff probe; the current token user does not match sender rules'
      : 'have an allowed sender post the public scan handoff probe in a configured room';
    return {
      code: 'no_allowed_sender_messages',
      message: 'no allowed sender messages were found in configured-room history; an allowed sender must post the public scan handoff probe',
      nextAction,
      actions: [
        'confirm which account matches the configured sender rules; the current token user may only be able to read history',
        'post the public scan handoff probe from that allowed sender in a configured room with content that also satisfies current prefix/content regex rules',
        'use npm run verify:scan-handoff:wait while waiting for recent Misskey history to include the allowed-sender probe',
      ],
    };
  }
  if (totals.probeConfigured && Number(totals.probeSeenInConfiguredRooms || 0) < 1) {
    return {
      code: 'probe_not_observed',
      message: 'scan handoff probe was not observed in configured-room history',
      nextAction: 'post the public scan handoff probe in a configured room under the current content rules',
    };
  }
  if (totals.probeConfigured && Number(totals.importedEligibleProbeByCurrentRules || 0) < 1) {
    return {
      code: 'probe_rules_mismatch',
      message: 'scan handoff probe was observed but did not satisfy current sender/content/room rules',
      nextAction: 'post the public scan handoff probe from an allowed sender with content that satisfies current rules',
    };
  }
  if (!totals.probeConfigured) {
    return {
      code: 'no_probe_or_matched_key_like_message',
      message: 'no public scan handoff probe is configured and no current-rule matched key-like message was found in configured-room history',
      nextAction: 'configure verification.scanHandoffProbeKey with a non-secret marker, post it from an allowed sender in a configured room, then rerun the scan handoff check',
      actions: [
        'set verification.scanHandoffProbeKey to a non-secret public marker that matches key.extractRegex and differs from validation.testKey, OPENAI_API_KEY, and any Codex fallback credential',
        'post a configured-room message from an allowed sender whose content satisfies match.prefix and match.contentRegex and contains that marker',
        'use npm run verify:scan-handoff:wait while waiting for recent Misskey history to include the marker',
      ],
    };
  }
  return {
    code: 'no_matched_key_like_message',
    message: 'no current-rule matched key-like message was found in configured-room history',
    nextAction: 'provide a current-rule matched key-like message or public scan handoff probe',
  };
}

function finalizeReport(report) {
  const probeMode = report.totals.probeConfigured;
  const hasStrictInput = probeMode
    ? report.totals.probeMatchesExtractRegex
      && !report.totals.probeEqualsValidationKey
      && report.totals.importedEligibleProbeByCurrentRules > 0
    : report.totals.matchedKeyLikeMessages > 0;
  report.readyForStrictScan = report.ok && hasStrictInput;
  report.failure = buildFailure(report);
  return report;
}

export async function buildScanHandoffReport(config, options = {}) {
  const startedAt = Date.now();
  const roomIds = list(config.match?.roomIds);
  const limitInfo = normalizeLimit(options.limit, 100);
  const limit = limitInfo.effective;
  const eventType = options.eventType || config.misskey?.historyEventType || 'chatMessage';
  const allowedTypes = Array.isArray(config.misskey?.eventTypes) ? config.misskey.eventTypes : [];
  const eventTypeAllowed = allowedTypes.length === 0 || allowedTypes.includes(eventType);
  const probe = typeof config.verification?.scanHandoffProbeKey === 'string'
    ? config.verification.scanHandoffProbeKey.trim()
    : '';
  const probeMatchesExtractRegex = Boolean(probe && extractKey(probe, config.key?.extractRegex) === probe);
  const rules = config.match || {};
  const contentRegex = compileRegex(rules.contentRegex);
  const totals = createTotals(
    roomIds,
    limitInfo,
    eventTypeAllowed,
    probe,
    probeMatchesExtractRegex,
    false,
  );
  const validationKeyPromise = (async () => {
    const validationStartedAt = Date.now();
    const key = probe ? await resolveValidationKey(config, {
      ...options,
      env: options.env || process.env,
    }) : '';
    return {
      key,
      durationMs: Math.max(0, Date.now() - validationStartedAt),
    };
  })();
  const senderRulesPromise = (async () => {
    const senderStartedAt = Date.now();
    return {
      report: await buildSenderRulesReport(config, rules, roomIds, options),
      durationMs: Math.max(0, Date.now() - senderStartedAt),
    };
  })();

  async function scanRoom(roomId, index) {
    const roomStartedAt = Date.now();
    const room = {
      roomIndex: index + 1,
      fetched: 0,
      matchedByCurrentRules: 0,
      matchedKeyLikeMessages: 0,
      probeSeen: 0,
      probeSeenButSenderBlocked: 0,
      allowedSenderMessages: 0,
      allowedSenderContentMatches: 0,
      allowedSenderKeyLikeMessages: 0,
      error: false,
    };

    try {
      const messages = await fetchRoomTimeline(config.misskey, roomId, {
        limit,
        timeoutMs: options.timeoutMs,
        signal: options.signal,
      }, options.fetch || globalThis.fetch);
      room.fetched = messages.length;
      totals.roomsChecked += 1;
      totals.fetched += messages.length;

      for (const raw of messages) {
        const normalized = normalizeMisskeyEvent(
          timelineMessageToEvent(raw, eventType),
          config.message || {},
        );
        const senderOk = senderMatches(normalized, rules);
        const contentOk = contentMatches(normalized.content, rules, contentRegex);
        const extracted = extractKey(normalized.content, config.key?.extractRegex);
        const isProbe = Boolean(probe && extracted === probe);
        const fullMatch = eventTypeAllowed && messageMatches(normalized, rules);

        if (senderOk) {
          room.allowedSenderMessages += 1;
          totals.allowedSenderMessages += 1;
        }
        if (senderOk && contentOk) {
          room.allowedSenderContentMatches += 1;
          totals.allowedSenderContentMatches += 1;
        }
        if (senderOk && extracted) {
          room.allowedSenderKeyLikeMessages += 1;
          totals.allowedSenderKeyLikeMessages += 1;
        }
        if (fullMatch) {
          room.matchedByCurrentRules += 1;
          totals.matchedByCurrentRules += 1;
        }
        if (fullMatch && extracted) {
          room.matchedKeyLikeMessages += 1;
          totals.matchedKeyLikeMessages += 1;
        }
        if (isProbe) {
          room.probeSeen += 1;
          totals.probeSeenInConfiguredRooms += 1;
        }
        if (isProbe && !senderOk) {
          room.probeSeenButSenderBlocked += 1;
          totals.probeSeenButSenderBlocked += 1;
        }
        if (isProbe && fullMatch) {
          totals.importedEligibleProbeByCurrentRules += 1;
        }
      }
    } catch (error) {
      room.error = true;
      room.errorType = error?.name || 'Error';
      totals.scanErrors += 1;
    }

    room.durationMs = Math.max(0, Date.now() - roomStartedAt);
    return room;
  }

  const roomScanPromise = (async () => {
    const roomsStartedAt = Date.now();
    return {
      rooms: await mapWithConcurrency(
        roomIds,
        normalizeConcurrency(options.concurrency ?? config.misskey?.historyConcurrency, 4),
        scanRoom,
      ),
      durationMs: Math.max(0, Date.now() - roomsStartedAt),
    };
  })();

  const [validation, senderRules, roomScan] = await Promise.all([
    validationKeyPromise,
    senderRulesPromise,
    roomScanPromise,
  ]);
  totals.probeEqualsValidationKey = Boolean(probe && validation.key && probe === validation.key);

  return finalizeReport({
    ok: totals.scanErrors === 0,
    senderRules: senderRules.report,
    totals,
    rooms: roomScan.rooms,
    timings: {
      validationCredentialMs: validation.durationMs,
      senderRulesMs: senderRules.durationMs,
      roomScanMs: roomScan.durationMs,
    },
    durationMs: Math.max(0, Date.now() - startedAt),
  });
}

export function scanHandoffReportPassed(report) {
  return Boolean(report?.readyForStrictScan);
}

export function scanHandoffFailureMessage(report) {
  return report?.failure?.message || '';
}
