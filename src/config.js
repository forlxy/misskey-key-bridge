import { readFile } from 'node:fs/promises';
import { assertHttpsOrLoopbackUrl, assertHttpsUrl } from './safeUrl.js';

export async function loadConfig(path = process.env.BRIDGE_CONFIG || 'config.local.json') {
  const raw = await readFile(path, 'utf8');
  const parsed = JSON.parse(raw);
  return applyEnvOverrides(parsed);
}

function ensureSection(config, key) {
  config[key] = config[key] && typeof config[key] === 'object' ? config[key] : {};
  return config[key];
}

export function applyEnvOverrides(config) {
  const next = structuredClone(config || {});
  if (process.env.MISSKEY_BASE_URL) ensureSection(next, 'misskey').baseUrl = process.env.MISSKEY_BASE_URL;
  if (process.env.MISSKEY_TOKEN) ensureSection(next, 'misskey').token = process.env.MISSKEY_TOKEN;
  if (process.env.METAPI_BASE_URL) ensureSection(next, 'metapi').baseUrl = process.env.METAPI_BASE_URL;
  if (process.env.METAPI_TOKEN) ensureSection(next, 'metapi').token = process.env.METAPI_TOKEN;
  if (process.env.METAPI_PROBE_TIMEOUT_MS) ensureSection(next, 'metapi').probeTimeoutMs = Number(process.env.METAPI_PROBE_TIMEOUT_MS);
  if (process.env.METAPI_PROBE_RETRIES) ensureSection(next, 'metapi').probeRetries = Number(process.env.METAPI_PROBE_RETRIES);
  if (process.env.METAPI_PROBE_RETRY_MS) ensureSection(next, 'metapi').probeRetryMs = Number(process.env.METAPI_PROBE_RETRY_MS);
  if (process.env.VALIDATION_BASE_URL) ensureSection(next, 'validation').baseUrl = process.env.VALIDATION_BASE_URL;
  if (process.env.VALIDATION_MODEL) ensureSection(next, 'validation').model = process.env.VALIDATION_MODEL;
  if (process.env.VALIDATION_ENDPOINT) ensureSection(next, 'validation').endpoint = process.env.VALIDATION_ENDPOINT;
  if (process.env.VALIDATION_RETRIES) ensureSection(next, 'validation').retries = Number(process.env.VALIDATION_RETRIES);
  if (process.env.VALIDATION_RETRY_MS) ensureSection(next, 'validation').retryMs = Number(process.env.VALIDATION_RETRY_MS);
  if (process.env.CODEX_AUTH_PATH) next.codexAuth = { ...(next.codexAuth || {}), path: process.env.CODEX_AUTH_PATH };
  return next;
}

function validateRegex(pattern, field, errors) {
  if (!pattern) return;
  try {
    new RegExp(String(pattern));
  } catch (error) {
    errors.push(`${field} is invalid: ${error.message}`);
  }
}

function validateNonNegativeNumber(value, field, errors) {
  if (value === undefined || value === null) return;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0) {
    errors.push(`${field} must be a non-negative number`);
  }
}

export function assertConfig(config) {
  const missing = [];
  if (!config?.misskey?.baseUrl) missing.push('misskey.baseUrl');
  if (!config?.misskey?.token) missing.push('misskey.token');
  if (!config?.output?.path) missing.push('output.path');
  if (!config?.validation?.baseUrl) missing.push('validation.baseUrl');
  if (!config?.metapi?.baseUrl) missing.push('metapi.baseUrl');
  if (!config?.metapi?.token) missing.push('metapi.token');
  if (missing.length > 0) {
    throw new Error(`Missing config: ${missing.join(', ')}`);
  }

  const errors = [];
  try {
    assertHttpsOrLoopbackUrl(config.misskey.baseUrl, 'misskey.baseUrl');
  } catch (error) {
    errors.push(error.message);
  }
  try {
    assertHttpsUrl(config.validation.baseUrl, 'validation.baseUrl');
  } catch (error) {
    errors.push(error.message);
  }
  try {
    assertHttpsOrLoopbackUrl(config.metapi.baseUrl, 'metapi.baseUrl');
  } catch (error) {
    errors.push(error.message);
  }

  const validationEndpoint = config.validation.endpoint || 'responses';
  if (!['responses', 'chat_completions'].includes(validationEndpoint)) {
    errors.push('validation.endpoint must be responses or chat_completions');
  }
  if (config.output?.mode && !['overwrite', 'append'].includes(config.output.mode)) {
    errors.push('output.mode must be overwrite or append');
  }
  validateRegex(config.match?.contentRegex, 'match.contentRegex', errors);
  validateRegex(config.key?.extractRegex, 'key.extractRegex', errors);

  validateNonNegativeNumber(config.validation?.timeoutMs, 'validation.timeoutMs', errors);
  validateNonNegativeNumber(config.validation?.retries, 'validation.retries', errors);
  validateNonNegativeNumber(config.validation?.retryMs, 'validation.retryMs', errors);
  validateNonNegativeNumber(config.metapi?.timeoutMs, 'metapi.timeoutMs', errors);
  validateNonNegativeNumber(config.metapi?.probeRetries, 'metapi.probeRetries', errors);
  validateNonNegativeNumber(config.metapi?.probeRetryMs, 'metapi.probeRetryMs', errors);
  validateNonNegativeNumber(config.metapi?.importRetries, 'metapi.importRetries', errors);
  validateNonNegativeNumber(config.metapi?.importRetryMs, 'metapi.importRetryMs', errors);
  validateNonNegativeNumber(config.metapi?.preflightCacheMs, 'metapi.preflightCacheMs', errors);
  validateNonNegativeNumber(config.metapi?.preflightFailureCacheMs, 'metapi.preflightFailureCacheMs', errors);
  validateNonNegativeNumber(config.misskey?.reconnectMs, 'misskey.reconnectMs', errors);
  validateNonNegativeNumber(config.misskey?.reconnectMaxMs, 'misskey.reconnectMaxMs', errors);
  validateNonNegativeNumber(config.misskey?.reconnectFactor, 'misskey.reconnectFactor', errors);
  validateNonNegativeNumber(config.misskey?.reconnectJitterRatio, 'misskey.reconnectJitterRatio', errors);
  validateNonNegativeNumber(config.misskey?.connectTimeoutMs, 'misskey.connectTimeoutMs', errors);
  validateNonNegativeNumber(config.misskey?.pingIntervalMs, 'misskey.pingIntervalMs', errors);
  validateNonNegativeNumber(config.misskey?.historyLimit, 'misskey.historyLimit', errors);
  validateNonNegativeNumber(config.misskey?.historyProbeLimit, 'misskey.historyProbeLimit', errors);
  validateNonNegativeNumber(config.misskey?.historyTimeoutMs, 'misskey.historyTimeoutMs', errors);
  validateNonNegativeNumber(config.misskey?.probeConcurrency, 'misskey.probeConcurrency', errors);
  validateNonNegativeNumber(config.misskey?.probeTimeoutMs, 'misskey.probeTimeoutMs', errors);
  validateNonNegativeNumber(config.misskey?.streamProbeTimeoutMs, 'misskey.streamProbeTimeoutMs', errors);
  validateNonNegativeNumber(config.misskey?.historyConcurrency, 'misskey.historyConcurrency', errors);
  validateNonNegativeNumber(config.runtime?.eventQueue?.concurrency, 'runtime.eventQueue.concurrency', errors);
  validateNonNegativeNumber(config.runtime?.eventQueue?.maxQueued, 'runtime.eventQueue.maxQueued', errors);
  validateNonNegativeNumber(config.runtime?.eventQueue?.waitTimeoutMs, 'runtime.eventQueue.waitTimeoutMs', errors);

  if (errors.length > 0) {
    throw new Error(`Invalid config: ${errors.join('; ')}`);
  }
}
