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
  const failureTtlMs = normalizeTtl(config.metapi?.preflightFailureCacheMs, Math.min(5000, ttlMs));
  let cached = null;
  let inFlight = null;
  const stats = {
    checks: 0,
    cacheHits: 0,
    inFlightHits: 0,
  };

  async function metapiPreflight() {
    const currentTime = now();
    if (cached && cached.expiresAt > currentTime) {
      stats.cacheHits += 1;
      return { ...cached.report, cached: true, cacheTtlMs: cached.ttlMs };
    }

    if (inFlight) {
      stats.inFlightHits += 1;
      const report = await inFlight;
      return { ...report, cached: false, coalesced: true, cacheTtlMs: resolveCacheTtl(report) };
    }

    stats.checks += 1;
    inFlight = probe(config, deps.fetch)
      .then((report) => {
        const cacheTtlMs = resolveCacheTtl(report);
        if (cacheTtlMs > 0) {
          cached = {
            expiresAt: now() + cacheTtlMs,
            report,
            ttlMs: cacheTtlMs,
          };
        } else {
          cached = null;
        }
        return report;
      })
      .finally(() => {
        inFlight = null;
      });

    const report = await inFlight;
    return { ...report, cached: false, coalesced: false, cacheTtlMs: resolveCacheTtl(report) };
  }

  function resolveCacheTtl(report) {
    return report?.ok ? ttlMs : failureTtlMs;
  }

  metapiPreflight.stats = () => ({
    ...stats,
    cached: Boolean(cached),
    inFlight: Boolean(inFlight),
    cacheTtlMs: ttlMs,
    failureCacheTtlMs: failureTtlMs,
  });

  return metapiPreflight;
}
