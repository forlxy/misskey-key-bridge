import { extractKey, maskKey } from './keyExtractor.js';
import { validateOpenAiCompatibleKey } from './keyValidator.js';
import { messageMatches } from './matcher.js';
import { normalizeMisskeyEvent } from './message.js';
import { importDownstreamKey } from './metapiClient.js';
import { saveMatchedContent } from './storage.js';
import { updateCodexAuthKey } from './codexAuth.js';

export async function handleMisskeyEvent(event, config, deps = {}) {
  const allowedTypes = config.misskey?.eventTypes || [];
  if (allowedTypes.length > 0 && !allowedTypes.includes(event?.type)) {
    return { status: 'ignored_event_type' };
  }

  const message = normalizeMisskeyEvent(event, config.message || {});
  if (!messageMatches(message, config.match || {})) {
    return { status: 'unmatched' };
  }

  await (deps.saveMatchedContent || saveMatchedContent)(message.content, config.output);
  const extractedKey = extractKey(message.content, config.key?.extractRegex);
  const key = deps.resolveExtractedKey
    ? await deps.resolveExtractedKey(extractedKey, { event, message, config })
    : extractedKey;
  if (!key) return { status: 'saved_no_key' };

  const runExternalUpdate = async () => {
    if (config.metapi?.preflightBeforeImport !== false && deps.metapiPreflight) {
      const metapi = await deps.metapiPreflight();
      if (!metapi.ok) {
        return {
          status: 'metapi_unavailable',
          metapi,
          keyMasked: maskKey(key),
        };
      }
    }

    const validation = await (deps.validateKey || validateOpenAiCompatibleKey)(
      key,
      config.validation,
      deps.fetch,
    );
    if (!validation.ok) {
      return { status: 'invalid_key', validation, keyMasked: maskKey(key) };
    }

    const imported = await (deps.importKey || importDownstreamKey)(key, config.metapi, deps.fetch);
    const codexAuth = config.codexAuth
      ? await (deps.updateCodexAuthKey || updateCodexAuthKey)(key, config.codexAuth)
      : { skipped: true };
    return {
      status: 'imported',
      keyMasked: maskKey(key),
      imported,
      codexAuth,
    };
  };

  if (deps.keyRegistry) {
    const processed = await deps.keyRegistry.process(key, runExternalUpdate);
    if (processed.duplicate) {
      return { ...processed.result, status: 'duplicate_key', keyMasked: maskKey(key) };
    }
    return processed.result;
  }

  return await runExternalUpdate();
}
