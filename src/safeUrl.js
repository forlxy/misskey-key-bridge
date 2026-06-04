export function assertHttpsUrl(raw, fieldName) {
  const url = new URL(raw);
  if (url.protocol !== 'https:') {
    throw new Error(`${fieldName} must use HTTPS`);
  }
  return url;
}

export function assertHttpsOrLoopbackUrl(raw, fieldName) {
  const url = new URL(raw);
  const hostname = url.hostname.toLowerCase();
  const isLoopback = hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]';
  if (!isLoopback && url.protocol !== 'https:') {
    throw new Error(`${fieldName} must use HTTPS unless it is loopback`);
  }
  return url;
}
