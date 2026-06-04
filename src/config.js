import { readFile } from 'node:fs/promises';

export async function loadConfig(path = process.env.BRIDGE_CONFIG || 'config.local.json') {
  const raw = await readFile(path, 'utf8');
  const parsed = JSON.parse(raw);
  return applyEnvOverrides(parsed);
}

export function applyEnvOverrides(config) {
  const next = structuredClone(config);
  if (process.env.MISSKEY_BASE_URL) next.misskey.baseUrl = process.env.MISSKEY_BASE_URL;
  if (process.env.MISSKEY_TOKEN) next.misskey.token = process.env.MISSKEY_TOKEN;
  if (process.env.METAPI_BASE_URL) next.metapi.baseUrl = process.env.METAPI_BASE_URL;
  if (process.env.METAPI_TOKEN) next.metapi.token = process.env.METAPI_TOKEN;
  if (process.env.VALIDATION_BASE_URL) next.validation.baseUrl = process.env.VALIDATION_BASE_URL;
  if (process.env.VALIDATION_MODEL) next.validation.model = process.env.VALIDATION_MODEL;
  if (process.env.VALIDATION_ENDPOINT) next.validation.endpoint = process.env.VALIDATION_ENDPOINT;
  if (process.env.CODEX_AUTH_PATH) next.codexAuth = { ...(next.codexAuth || {}), path: process.env.CODEX_AUTH_PATH };
  return next;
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
}
