export function parseAllowedOrigins(raw: string): string[] {
  const values = raw
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean);

  return [...new Set(values.map((value) => {
    if (value === '*') {
      throw new Error('CORS_ALLOWED_ORIGINS must not contain a wildcard when credentials are enabled');
    }

    let parsed: URL;
    try {
      parsed = new URL(value);
    } catch {
      throw new Error(`CORS_ALLOWED_ORIGINS contains an invalid URL: ${value}`);
    }

    if (!['http:', 'https:'].includes(parsed.protocol) || parsed.origin === 'null') {
      throw new Error(`CORS_ALLOWED_ORIGINS must contain only http/https origins: ${value}`);
    }

    if (parsed.username || parsed.password || parsed.pathname !== '/' || parsed.search || parsed.hash) {
      throw new Error(`CORS_ALLOWED_ORIGINS must contain origins without paths or credentials: ${value}`);
    }

    return parsed.origin;
  }))];
}

export function isOriginAllowed(origin: string | undefined, allowedOrigins: readonly string[]): boolean {
  // Requests without an Origin header (for example curl and server-to-server calls)
  // do not participate in browser CORS and may proceed.
  return !origin || allowedOrigins.includes(origin);
}
