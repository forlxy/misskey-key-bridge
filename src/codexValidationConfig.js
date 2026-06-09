import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

function stripInlineComment(line) {
  let quote = null;
  let escaped = false;
  for (let i = 0; i < line.length; i += 1) {
    const char = line[i];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (char === '\\' && quote === '"') {
      escaped = true;
      continue;
    }
    if ((char === '"' || char === "'") && (!quote || quote === char)) {
      quote = quote ? null : char;
      continue;
    }
    if (char === '#' && !quote) return line.slice(0, i).trim();
  }
  return line.trim();
}

function parseTomlValue(value) {
  const trimmed = value.trim();
  if ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith("'") && trimmed.endsWith("'"))) {
    const raw = trimmed.slice(1, -1);
    return trimmed.startsWith('"')
      ? raw.replace(/\\(["\\])/g, '$1')
      : raw;
  }
  if (trimmed === 'true') return true;
  if (trimmed === 'false') return false;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) ? parsed : trimmed;
}

function normalizeTomlName(name) {
  return String(name || '').trim().replace(/^['"]|['"]$/g, '');
}

export function parseCodexConfigToml(text) {
  const root = {};
  const modelProviders = {};
  let section = root;

  for (const rawLine of String(text || '').split(/\r?\n/g)) {
    const line = stripInlineComment(rawLine);
    if (!line) continue;

    const table = line.match(/^\[(.+)]$/);
    if (table) {
      const tableName = table[1].trim();
      const provider = tableName.match(/^model_providers\.([^.[\]]+)$/);
      if (provider) {
        const providerName = normalizeTomlName(provider[1]);
        modelProviders[providerName] = modelProviders[providerName] || {};
        section = modelProviders[providerName];
      } else {
        section = {};
      }
      continue;
    }

    const assignment = line.match(/^([A-Za-z0-9_-]+)\s*=\s*(.+)$/);
    if (!assignment) continue;
    section[assignment[1]] = parseTomlValue(assignment[2]);
  }

  return {
    model: typeof root.model === 'string' ? root.model : undefined,
    modelProvider: typeof root.model_provider === 'string' ? root.model_provider : undefined,
    modelProviders,
  };
}

export function resolveCodexHome(env = process.env, homedirImpl = homedir) {
  return resolve(env.CODEX_HOME || join(homedirImpl(), '.codex'));
}

function firstString(...values) {
  for (const value of values) {
    if (typeof value === 'string' && value.trim()) return value;
  }
  return undefined;
}

function readNestedAuthValue(auth, providerId, envKey) {
  return firstString(
    auth?.[envKey],
    auth?.OPENAI_API_KEY,
    auth?.api_key,
    auth?.apiKey,
    auth?.providers?.[providerId]?.[envKey],
    auth?.providers?.[providerId]?.api_key,
    auth?.providers?.[providerId]?.apiKey,
    auth?.model_providers?.[providerId]?.[envKey],
    auth?.model_providers?.[providerId]?.api_key,
    auth?.model_providers?.[providerId]?.apiKey,
  );
}

async function readOptionalFile(path, readFileImpl) {
  try {
    return await readFileImpl(path, 'utf8');
  } catch (error) {
    if (error?.code === 'ENOENT') return null;
    throw error;
  }
}

export async function loadCodexValidationCredential(options = {}) {
  const env = options.env || process.env;
  const readFileImpl = options.readFile || readFile;
  const codexHome = options.codexHome || resolveCodexHome(env, options.homedir);
  const configPath = join(codexHome, 'config.toml');
  const authPath = join(codexHome, 'auth.json');
  const configText = await readOptionalFile(configPath, readFileImpl);
  const authText = await readOptionalFile(authPath, readFileImpl);

  if (!configText || !authText) {
    return {
      ok: false,
      source: 'codex',
      message: 'Codex config.toml and auth.json are required for Codex validation fallback',
    };
  }

  const parsedConfig = parseCodexConfigToml(configText);
  const providerId = parsedConfig.modelProvider || 'openai';
  const provider = parsedConfig.modelProviders[providerId] || {};
  const baseUrl = firstString(provider.base_url, provider.baseUrl);
  const wireApi = firstString(provider.wire_api, provider.wireApi, 'responses');
  if (!baseUrl) {
    return {
      ok: false,
      source: 'codex',
      message: `Codex provider ${providerId} is missing base_url`,
    };
  }
  if (wireApi !== 'responses') {
    return {
      ok: false,
      source: 'codex',
      message: `Codex provider ${providerId} must use wire_api = "responses" for real validation`,
    };
  }

  let auth;
  try {
    auth = JSON.parse(authText);
  } catch {
    return {
      ok: false,
      source: 'codex',
      message: 'Codex auth.json is not valid JSON',
    };
  }

  const envKey = firstString(provider.env_key, provider.envKey, 'OPENAI_API_KEY');
  const key = readNestedAuthValue(auth, providerId, envKey);
  if (!key) {
    return {
      ok: false,
      source: 'codex',
      message: `Codex auth.json is missing ${envKey}`,
    };
  }

  return {
    ok: true,
    source: 'codex',
    provider: providerId,
    key,
    validation: {
      baseUrl,
      endpoint: 'responses',
      ...(parsedConfig.model ? { model: parsedConfig.model } : {}),
    },
  };
}

export async function resolveValidationCredential(config, options = {}) {
  const env = options.env || process.env;
  const validation = config.validation || {};
  if (validation.testKey) {
    return {
      ok: true,
      source: 'validation.testKey',
      key: validation.testKey,
      validation,
    };
  }
  if (env.OPENAI_API_KEY) {
    return {
      ok: true,
      source: 'OPENAI_API_KEY',
      key: env.OPENAI_API_KEY,
      validation,
    };
  }

  const codex = await (options.loadCodexValidationCredential || loadCodexValidationCredential)(options);
  if (!codex.ok) return codex;
  return {
    ...codex,
    validation: {
      ...validation,
      ...codex.validation,
      endpoint: 'responses',
    },
  };
}
