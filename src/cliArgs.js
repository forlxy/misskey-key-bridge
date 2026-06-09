export function parseCliArgs(args) {
  const values = Array.isArray(args) ? args : [];
  const help = values.includes('--help') || values.includes('-h') || values.includes('help');
  const probe = values.includes('--probe');
  const scanOnce = values.includes('--scan-once');
  const importTestKey = values.includes('--import-test-key');
  const limitArgIndex = values.indexOf('--limit');
  const positionalArgs = values.filter((arg, index) => {
    if (['--help', '-h', 'help', '--probe', '--scan-once', '--import-test-key', '--limit'].includes(arg)) return false;
    if (limitArgIndex >= 0 && index === limitArgIndex + 1) return false;
    return true;
  });
  const numericPosition = positionalArgs.find((arg) => /^\d+$/.test(arg));
  const scanLimit = limitArgIndex >= 0 ? Number(values[limitArgIndex + 1]) : Number(numericPosition) || undefined;
  const configPath = positionalArgs.find((arg) => arg !== numericPosition);
  return { help, probe, scanOnce, importTestKey, scanLimit, configPath };
}

export const CLI_HELP = `Usage:
  npm start -- [config.json]
  npm run probe -- [config.json]
  npm run scan -- [config.json] [limit]
  npm run import-test -- [config.json]
  node src/index.js [--probe | --scan-once | --import-test-key] [--limit n] [config.json]

Options:
  --probe            Run a real probe and print the report.
  --scan-once        Scan configured rooms once, then exit.
  --import-test-key  Validate OPENAI_API_KEY, validation.testKey, or Codex auth.json, import it, then exit.
  --limit n          Limit messages scanned with --scan-once.
  -h, --help         Show this help text.`;
