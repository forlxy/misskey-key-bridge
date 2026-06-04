import { assertHttpsOrLoopbackUrl } from './safeUrl.js';
import { createTimeoutSignal, mergeSignals } from './timeout.js';

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, Math.max(0, Number(ms || 0))));
}

function formatErrorMessage(error) {
  const message = error?.message || String(error);
  const cause = error?.cause;
  if (!cause) return message;
  const causeParts = [
    cause.code,
    cause.address && cause.port ? `${cause.address}:${cause.port}` : undefined,
  ].filter(Boolean);
  if (cause.message && !causeParts.some((part) => cause.message.includes(part))) {
    causeParts.push(cause.message);
  }
  return causeParts.length > 0 ? `${message} (${causeParts.join(' ')})` : message;
}

function shouldRetryImport(error, responseStatus) {
  if (error) return true;
  return [408, 429, 500, 502, 503, 504].includes(responseStatus);
}

export async function importDownstreamKey(key, metapi, fetchImpl = globalThis.fetch) {
  if (!key) throw new Error('key is required');
  if (!metapi?.baseUrl) throw new Error('metapi.baseUrl is required');
  if (!metapi?.token) throw new Error('metapi.token is required');
  const baseUrl = assertHttpsOrLoopbackUrl(metapi.baseUrl, 'metapi.baseUrl');
  const payload = { key };
  if (Object.hasOwn(metapi, 'name')) payload.name = metapi.name;
  if (Object.hasOwn(metapi, 'description')) payload.description = metapi.description;
  if (Object.hasOwn(metapi, 'groupName')) payload.groupName = metapi.groupName;
  if (Object.hasOwn(metapi, 'tags')) payload.tags = metapi.tags;
  if (Array.isArray(metapi.supportedModels) && metapi.supportedModels.length > 0) {
    payload.supportedModels = metapi.supportedModels;
  }
  if (metapi.enabled === false) {
    payload.enabled = false;
  }
  const importUrl = new URL('/api/downstream-keys/import', baseUrl);
  const attempts = Math.max(1, Math.trunc(Number(metapi.importRetries || 0)) + 1);
  const retryMs = Math.max(0, Math.trunc(Number(metapi.importRetryMs ?? 500)));
  let lastError;

  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    const timeout = createTimeoutSignal(metapi.timeoutMs || 15000, 'Meta API import');
    try {
      const response = await fetchImpl(importUrl, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${metapi.token}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify(payload),
        signal: mergeSignals(metapi.signal, timeout.signal),
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok || body.success === false) {
        const message = body.message || `Meta API import failed with HTTP ${response.status}`;
        lastError = new Error(message);
        lastError.metaApiHttp = true;
        if (attempt < attempts && shouldRetryImport(null, response.status)) {
          await sleep(retryMs);
          continue;
        }
        throw lastError;
      }
      return body;
    } catch (error) {
      lastError = error;
      if (error?.metaApiHttp) throw error;
      if (attempt < attempts && shouldRetryImport(error)) {
        await sleep(retryMs);
        continue;
      }
      throw new Error(`Meta API import request failed: ${formatErrorMessage(error)}`);
    } finally {
      timeout.clear();
    }
  }

  throw new Error(`Meta API import request failed: ${formatErrorMessage(lastError)}`);
}
