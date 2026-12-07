import { isOriginAllowed, parseAllowedOrigins } from '../src/lib/cors';

describe('CORS origin configuration', () => {
  test('parses and deduplicates comma-separated origins', () => {
    expect(parseAllowedOrigins(' https://app.example,https://app.example,http://localhost:5173/ ')).toEqual([
      'https://app.example',
      'http://localhost:5173',
    ]);
  });

  test('rejects wildcard origins when credentials are enabled', () => {
    expect(() => parseAllowedOrigins('*')).toThrow(/wildcard/);
  });

  test('rejects non-origin paths and non-http schemes', () => {
    expect(() => parseAllowedOrigins('https://app.example/dashboard')).toThrow(/origins without paths/);
    expect(() => parseAllowedOrigins('file:///tmp/app')).toThrow(/http\/https/);
  });

  test('allows only configured browser origins and originless requests', () => {
    const allowed = parseAllowedOrigins('https://app.example');
    expect(isOriginAllowed('https://app.example', allowed)).toBe(true);
    expect(isOriginAllowed('https://evil.example', allowed)).toBe(false);
    expect(isOriginAllowed(undefined, allowed)).toBe(true);
  });
});
