export function readPath(input, path) {
  if (!path) return undefined;
  const parts = String(path).split('.').filter(Boolean);
  let current = input;
  for (const part of parts) {
    if (current == null || typeof current !== 'object') return undefined;
    current = current[part];
  }
  return current;
}

export function readFirstString(input, paths) {
  for (const path of paths || []) {
    const value = readPath(input, path);
    if (typeof value === 'string' && value.trim()) return value;
  }
  return '';
}

export function readFirstObject(input, paths) {
  for (const path of paths || []) {
    const value = readPath(input, path);
    if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  }
  return null;
}
