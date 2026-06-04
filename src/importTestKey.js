import { updateCodexAuthKey } from './codexAuth.js';
import { maskKey } from './keyExtractor.js';
import { validateOpenAiCompatibleKey } from './keyValidator.js';
import { importDownstreamKey } from './metapiClient.js';
import { probeMetapi } from './realProbe.js';

function summarizeImportResult(result) {
  return {
    success: result?.success !== false,
    action: result?.action,
    id: result?.item?.id || result?.id,
    message: result?.message,
  };
}

export async function importConfiguredTestKey(config, deps = {}) {
  const key = config.validation?.testKey || process.env.OPENAI_API_KEY;
  if (!key) {
    return {
      ok: false,
      status: 'missing_key',
      message: 'OPENAI_API_KEY or validation.testKey is required for import-test',
    };
  }

  const validateKey = deps.validateKey || validateOpenAiCompatibleKey;
  const importKey = deps.importKey || importDownstreamKey;
  const updateAuth = deps.updateCodexAuthKey || updateCodexAuthKey;
  const metapiPreflight = deps.probeMetapi || probeMetapi;
  if (config.metapi?.preflightBeforeImport !== false) {
    const metapi = await metapiPreflight(config, deps.fetch);
    if (!metapi.ok) {
      return {
        ok: false,
        status: 'metapi_unavailable',
        keyMasked: maskKey(key),
        metapi,
      };
    }
  }

  const validation = await validateKey(key, config.validation, deps.fetch);
  if (!validation.ok) {
    return {
      ok: false,
      status: 'invalid_key',
      keyMasked: maskKey(key),
      validation,
    };
  }

  let imported;
  try {
    imported = await importKey(key, config.metapi, deps.fetch);
  } catch (error) {
    return {
      ok: false,
      status: 'import_failed',
      keyMasked: maskKey(key),
      validation: { ok: true, status: validation.status },
      message: error?.message || String(error),
    };
  }

  let codexAuth;
  try {
    codexAuth = config.codexAuth && config.codexAuth.enabled !== false
      ? await updateAuth(key, config.codexAuth)
      : { skipped: true };
  } catch (error) {
    return {
      ok: false,
      status: 'codex_auth_failed',
      keyMasked: maskKey(key),
      validation: { ok: true, status: validation.status },
      imported: summarizeImportResult(imported),
      message: error?.message || String(error),
    };
  }
  return {
    ok: true,
    status: 'imported',
    keyMasked: maskKey(key),
    validation: { ok: true, status: validation.status },
    imported: summarizeImportResult(imported),
    codexAuth,
  };
}
