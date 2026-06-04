export function extractKey(content, pattern = '(sk-[A-Za-z0-9_\\-]{6,})') {
  const regex = pattern instanceof RegExp ? pattern : new RegExp(pattern);
  const match = regex.exec(String(content || ''));
  return match?.[1] || match?.[0] || '';
}

export function maskKey(key) {
  if (!key) return '';
  if (key.length <= 8) return '****';
  return `${key.slice(0, 4)}****${key.slice(-4)}`;
}
