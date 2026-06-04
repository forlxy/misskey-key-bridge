import { probeMetapi } from './realProbe.js';

function normalizeTtl(value, fallback) {
  const parsed = Number(value ?? fallback);
  if (!Number.isFinite(parsed) || parsed < 0) return fallback;
  return Math.trunc(parsed);
}

export function createMetapiPreflight(config, deps = {}) {
  const probe = deps.probeMetapi || probeMetapi;
  const now = deps.now || Date.now;
  const ttlMs = normalizeTtl(config.metapi?.preflightCacheMs, 30000);
  let cached = null;

  return async function metapiPreflight() {
    const currentTime = now();
    if (cached && ttlMs > 0 && currentTime - cached.checkedAt < ttlMs) {
      return { ...cached.report, cached: true, cacheTtlMs: ttlMs };
    }

    const report = await probe(config, deps.fetch);
    cached = { checkedAt: now(), report };
    return { ...report, cached: false, cacheTtlMs: ttlMs };
  };
}
