import { EventEmitter } from 'events';
import { downloadImage } from '../src/executor/oracle';

type FakeResponse = EventEmitter & {
  statusCode: number;
  headers: Record<string, string>;
  resume: jest.Mock;
  destroy: jest.Mock;
};

type FakeRequest = EventEmitter & {
  setTimeout: jest.Mock;
  destroy: jest.Mock;
};

function response(statusCode: number, headers: Record<string, string> = {}): FakeResponse {
  const value = new EventEmitter() as FakeResponse;
  value.statusCode = statusCode;
  value.headers = headers;
  value.resume = jest.fn();
  value.destroy = jest.fn((error?: Error) => {
    if (error) value.emit('error', error);
  });
  return value;
}

function request(): FakeRequest {
  const value = new EventEmitter() as FakeRequest;
  value.setTimeout = jest.fn();
  value.destroy = jest.fn((error?: Error) => {
    if (error) value.emit('error', error);
  });
  return value;
}

function getterFor(getResponse: FakeResponse): { get: jest.Mock; req: FakeRequest } {
  const req = request();
  const get = jest.fn((_url: string, callback: (res: FakeResponse) => void) => {
    callback(getResponse);
    return req;
  });
  return { get, req };
}

describe('downloadImage', () => {
  const validateUrl = jest.fn().mockResolvedValue(undefined);

  beforeEach(() => {
    jest.clearAllMocks();
  });

  test('validates the URL before making a request', async () => {
    const get = jest.fn();
    const blocked = new Error('blocked');
    validateUrl.mockRejectedValueOnce(blocked);

    await expect(downloadImage('http://127.0.0.1/secret', { httpGet: get, validateUrl })).rejects.toThrow('blocked');
    expect(get).not.toHaveBeenCalled();
  });

  test('rejects a response over the declared size limit', async () => {
    const { get } = getterFor(response(200, { 'content-length': String(11 * 1024 * 1024) }));
    validateUrl.mockResolvedValue(undefined);

    await expect(downloadImage('https://storage.example/screenshot.png', { httpsGet: get, validateUrl })).rejects.toThrow(/size limit/);
  });

  test('applies a request timeout', async () => {
    jest.useFakeTimers();
    const fakeResponse = response(200);
    const { get } = getterFor(fakeResponse);
    validateUrl.mockResolvedValue(undefined);
    const pending = downloadImage('https://storage.example/screenshot.png', { httpsGet: get, validateUrl });
    await Promise.resolve();
    await Promise.resolve();
    jest.advanceTimersByTime(5_000);

    await expect(pending).rejects.toThrow(/timed out/);
    jest.useRealTimers();
  });

  test('validates redirects and enforces the redirect limit', async () => {
    validateUrl.mockResolvedValue(undefined);
    const requests: string[] = [];
    const get = jest.fn((url: string, callback: (res: FakeResponse) => void) => {
      requests.push(url);
      const req = request();
      callback(response(302, { location: `https://storage.example/redirect-${requests.length}` }));
      return req;
    });

    await expect(downloadImage('https://storage.example/start', { httpsGet: get as never, validateUrl })).rejects.toThrow(/redirect limit/);
    expect(get).toHaveBeenCalledTimes(4);
    expect(validateUrl).toHaveBeenCalledTimes(4);
  });
});
