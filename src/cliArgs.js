export function parseCliArgs(args) {
  const values = Array.isArray(args) ? args : [];
  const probe = values.includes('--probe');
  const scanOnce = values.includes('--scan-once');
  const limitArgIndex = values.indexOf('--limit');
  const positionalArgs = values.filter((arg, index) => {
    if (['--probe', '--scan-once', '--limit'].includes(arg)) return false;
    if (limitArgIndex >= 0 && index === limitArgIndex + 1) return false;
    return true;
  });
  const numericPosition = positionalArgs.find((arg) => /^\d+$/.test(arg));
  const scanLimit = limitArgIndex >= 0 ? Number(values[limitArgIndex + 1]) : Number(numericPosition) || undefined;
  const configPath = positionalArgs.find((arg) => arg !== numericPosition);
  return { probe, scanOnce, scanLimit, configPath };
}
