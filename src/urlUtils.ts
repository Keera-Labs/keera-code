export const DEFAULT_SERVER_URL = 'http://127.0.0.1:4545';

export function validateServerUrl(raw: string): URL {
  const trimmed = (raw || '').trim() || DEFAULT_SERVER_URL;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('Invalid Keera server URL. Use a valid http:// or https:// URL.');
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Keera server URL must use http:// or https://.');
  }

  return parsed;
}

export function isLoopbackHost(hostname: string): boolean {
  return hostname === '127.0.0.1' || hostname === 'localhost' || hostname === '::1';
}

export function buildWebSocketUrl(
  baseHttpUrl: string,
  pathname: string,
  query?: Record<string, string | number>,
): string {
  const parsed = validateServerUrl(baseHttpUrl);
  parsed.protocol = parsed.protocol === 'https:' ? 'wss:' : 'ws:';
  parsed.pathname = pathname.startsWith('/') ? pathname : `/${pathname}`;
  parsed.search = '';
  if (query) {
    for (const [key, value] of Object.entries(query)) {
      parsed.searchParams.set(key, String(value));
    }
  }
  return parsed.toString();
}
