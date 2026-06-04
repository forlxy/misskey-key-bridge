import { assertHttpsOrLoopbackUrl } from './safeUrl.js';
import { createTimeoutSignal, mergeSignals } from './timeout.js';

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
  const timeout = createTimeoutSignal(metapi.timeoutMs || 15000, 'Meta API import');
  try {
    const response = await fetchImpl(new URL('/api/downstream-keys/import', baseUrl), {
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
      throw new Error(body.message || `Meta API import failed with HTTP ${response.status}`);
    }
    return body;
  } finally {
    timeout.clear();
  }
}
