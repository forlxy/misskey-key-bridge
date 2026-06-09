import { updateCodexAuthKey } from './codexAuth.js';
import { maskKey } from './keyExtractor.js';
import { validateOpenAiCompatibleKey } from './keyValidator.js';
import { importDownstreamKey } from './metapiClient.js';
import { probeMetapi } from './realProbe.js';
import { resolveValidationCredential } from './codexValidationConfig.js';

function summarizeImportResult(result) {
  return {
    success: result?.success !== false,
    action: result?.action,
    id: result?.item?.id || result?.id,
    message: result?.message,
  };
}

function summarizeValidationResult(validation) {
  return {
    ok: true,
    status: validation.status,
    ...(validation.durationMs !== undefined ? { durationMs: validation.durationMs } : {}),
    ...(validation.attempts !== undefined ? { attempts: validation.attempts } : {}),
    ...(validation.requestId ? { requestId: validation.requestId } : {}),
    ...(validation.clientRequestId ? { clientRequestId: validation.clientRequestId } : {}),
    ...(validation.responseId ? { responseId: validation.responseId } : {}),
    ...(validation.retryReports ? { retryReports: validation.retryReports } : {}),
    ...(validation.reusedFromProbe ? { reusedFromProbe: true } : {}),
  };
}

async function measureStep(timings, name, now, action) {
  const startedAt = now();
  try {
    return await action();
  } finally {
    timings[name] = Math.max(0, now() - startedAt);
  }
}

export async function importConfiguredTestKey(config, deps = {}) {
  const now = deps.now || Date.now;
  const startedAt = now();
  const timings = {};
  const finish = (report) => ({
    ...report,
    durationMs: Math.max(0, now() - startedAt),
    timings,
  });
  const credential = await (deps.resolveValidationCredential || resolveValidationCredential)(config, deps);
  if (!credential.ok) {
    return finish({
      ok: false,
      status: 'missing_key',
      message: credential.message || 'OPENAI_API_KEY, validation.testKey, or Codex auth.json is required for import-test',
    });
  }
  const key = credential.key;
  const validationOptions = credential.validation || config.validation;

  const validateKey = deps.validateKey || validateOpenAiCompatibleKey;
  const importKey = deps.importKey || importDownstreamKey;
  const updateAuth = deps.updateCodexAuthKey || updateCodexAuthKey;
  const metapiPreflight = deps.probeMetapi || probeMetapi;
  if (config.metapi?.preflightBeforeImport !== false) {
    const metapi = await measureStep(timings, 'metapiPreflightMs', now, () => metapiPreflight(config, deps.fetch));
    if (!metapi.ok) {
      return finish({
        ok: false,
        status: 'metapi_unavailable',
        keyMasked: maskKey(key),
        credentialSource: credential.source,
        metapi,
      });
    }
  }

  const validation = await measureStep(timings, 'validationMs', now, () => validateKey(key, validationOptions, deps.fetch));
  if (!validation.ok) {
    return finish({
      ok: false,
      status: 'invalid_key',
      keyMasked: maskKey(key),
      credentialSource: credential.source,
      validation,
    });
  }

  let imported;
  try {
    imported = await measureStep(timings, 'importMs', now, () => importKey(key, config.metapi, deps.fetch));
  } catch (error) {
    return finish({
      ok: false,
      status: 'import_failed',
      keyMasked: maskKey(key),
      credentialSource: credential.source,
      validation: summarizeValidationResult(validation),
      message: error?.message || String(error),
    });
  }

  let codexAuth;
  try {
    codexAuth = await measureStep(timings, 'codexAuthMs', now, () => (
      config.codexAuth && config.codexAuth.enabled !== false
        ? updateAuth(key, config.codexAuth)
        : { skipped: true }
    ));
  } catch (error) {
    return finish({
      ok: false,
      status: 'codex_auth_failed',
      keyMasked: maskKey(key),
      credentialSource: credential.source,
      validation: summarizeValidationResult(validation),
      imported: summarizeImportResult(imported),
      message: error?.message || String(error),
    });
  }
  return finish({
    ok: true,
    status: 'imported',
    keyMasked: maskKey(key),
    credentialSource: credential.source,
    validation: summarizeValidationResult(validation),
    imported: summarizeImportResult(imported),
    codexAuth,
  });
}
