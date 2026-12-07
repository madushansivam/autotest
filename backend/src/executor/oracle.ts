/**
 * executor/oracle.ts — Independent oracle signals for test execution.
 *
 * These signals are captured alongside the LLM's own pass/fail verdict,
 * stored separately in test_results, and displayed in the dashboard.
 * They do NOT override the LLM's verdict — they supplement it with
 * objective, deterministic observations.
 *
 * Signals:
 *   1. HTTP status capture: any 4xx/5xx responses observed during a test
 *   2. Console error capture: uncaught JS errors from the browser
 *   3. Screenshot diff: perceptual hash distance vs. previous run screenshot
 *
 * Screenshot diffing uses a difference hash (dHash) algorithm implemented
 * with the sharp image processing library. dHash is a simple, fast
 * perceptual hash that is resilient to minor layout shifts but sensitive
 * to structural visual changes.
 */

import sharp from 'sharp';
import https from 'https';
import http from 'http';
import type { ClientRequest, IncomingMessage } from 'http';
import { validateTargetUrl } from '../lib/ssrf-guard';
import { config } from '../config';
import type { OracleSignals, HttpStatusFlag } from './types';

const DIFF_THRESHOLD = 10; // Hamming distance: 0–64. >10 = flagged as changed.
const MAX_SCREENSHOT_BYTES = 10 * 1024 * 1024;
const DOWNLOAD_TIMEOUT_MS = 5_000;
const MAX_REDIRECTS = 3;

// ── dHash (difference hash) implementation ─────────────────────────────────

/**
 * Computes a 64-bit difference hash of an image buffer.
 * Resizes to 9×8, converts to greyscale, then compares adjacent pixels
 * in each row. Result is a 64-character binary string.
 */
async function computeDHash(imageBuffer: Buffer): Promise<string> {
  const { data } = await sharp(imageBuffer)
    .resize(9, 8, { fit: 'fill' })
    .greyscale()
    .raw()
    .toBuffer({ resolveWithObject: true });

  let hash = '';
  for (let row = 0; row < 8; row++) {
    for (let col = 0; col < 8; col++) {
      const idx = row * 9 + col;
      hash += data[idx] > data[idx + 1] ? '1' : '0';
    }
  }
  return hash;
}

function hammingDistance(a: string, b: string): number {
  let dist = 0;
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    if (a[i] !== b[i]) dist++;
  }
  return dist;
}

type HttpGet = (url: string, callback: (res: IncomingMessage) => void) => ClientRequest;

interface DownloadDependencies {
  httpGet?: HttpGet;
  httpsGet?: HttpGet;
  validateUrl?: typeof validateTargetUrl;
}

/** Downloads an image from a validated URL into a bounded Buffer. */
export async function downloadImage(
  initialUrl: string,
  dependencies: DownloadDependencies = {}
): Promise<Buffer> {
  const httpGet = dependencies.httpGet ?? http.get.bind(http) as HttpGet;
  const httpsGet = dependencies.httpsGet ?? https.get.bind(https) as HttpGet;
  const validateUrl = dependencies.validateUrl ?? validateTargetUrl;
  let url = initialUrl;

  for (let redirectCount = 0; redirectCount <= MAX_REDIRECTS; redirectCount++) {
    await validateUrl(url, config.INTERNAL_DOMAIN_BLOCKLIST);
    const parsed = new URL(url);
    const get = parsed.protocol === 'https:' ? httpsGet : httpGet;

    const response = await new Promise<IncomingMessage>((resolve, reject) => {
      const request = get(url, resolve);
      request.setTimeout(DOWNLOAD_TIMEOUT_MS, () => {
        request.destroy(new Error(`Screenshot download timed out after ${DOWNLOAD_TIMEOUT_MS}ms`));
      });
      request.on('error', reject);
    });

    const status = response.statusCode ?? 0;
    if ([301, 302, 303, 307, 308].includes(status)) {
      const location = response.headers.location;
      if (!location) throw new Error(`Screenshot download redirect ${status} has no Location header`);
      if (redirectCount === MAX_REDIRECTS) throw new Error('Screenshot download exceeded redirect limit');
      url = new URL(location, url).toString();
      response.resume();
      continue;
    }

    if (status < 200 || status >= 300) {
      response.resume();
      throw new Error(`Screenshot download failed with HTTP status ${status}`);
    }

    const declaredLength = Number(response.headers['content-length'] ?? 0);
    if (declaredLength > MAX_SCREENSHOT_BYTES) {
      response.resume();
      throw new Error(`Screenshot exceeds ${MAX_SCREENSHOT_BYTES}-byte size limit`);
    }

    return await new Promise<Buffer>((resolve, reject) => {
      const chunks: Buffer[] = [];
      let totalBytes = 0;
      const timeout = setTimeout(() => {
        response.destroy(new Error(`Screenshot download timed out after ${DOWNLOAD_TIMEOUT_MS}ms`));
        reject(new Error(`Screenshot download timed out after ${DOWNLOAD_TIMEOUT_MS}ms`));
      }, DOWNLOAD_TIMEOUT_MS);

      response.on('data', (chunk: Buffer) => {
        totalBytes += chunk.length;
        if (totalBytes > MAX_SCREENSHOT_BYTES) {
          clearTimeout(timeout);
          response.destroy(new Error(`Screenshot exceeds ${MAX_SCREENSHOT_BYTES}-byte size limit`));
          return;
        }
        chunks.push(chunk);
      });
      response.on('end', () => {
        clearTimeout(timeout);
        resolve(Buffer.concat(chunks));
      });
      response.on('error', (error) => {
        clearTimeout(timeout);
        reject(error);
      });
    });
  }

  throw new Error('Screenshot download exceeded redirect limit');
}

/**
 * Computes the perceptual hash diff score between the current screenshot
 * and the previous run's screenshot for the same application.
 *
 * @param currentScreenshotPath  Local filesystem path to the new screenshot
 * @param previousScreenshotUrl  Supabase Storage URL of the previous screenshot
 * @returns diff score (0–64) and whether it exceeds the threshold
 */
export async function computeScreenshotDiff(
  currentScreenshotPath: string,
  previousScreenshotUrl: string | null
): Promise<{ diffScore: number | null; diffFlagged: boolean }> {
  if (!previousScreenshotUrl) {
    return { diffScore: null, diffFlagged: false };
  }

  try {
    const fs = await import('fs');
    const currentBuffer = fs.readFileSync(currentScreenshotPath);
    const previousBuffer = await downloadImage(previousScreenshotUrl);

    const currentHash = await computeDHash(currentBuffer);
    const previousHash = await computeDHash(previousBuffer);

    const diffScore = hammingDistance(currentHash, previousHash);
    return { diffScore, diffFlagged: diffScore > DIFF_THRESHOLD };
  } catch (err) {
    // Diff failure is non-fatal — return null scores and log the error
    console.warn('[oracle] Screenshot diff failed:', err instanceof Error ? err.message : err);
    return { diffScore: null, diffFlagged: false };
  }
}

/**
 * Builds an OracleSignals object from raw captured data.
 * Called at the end of each test execution.
 */
export function buildOracleSignals(
  httpStatusFlags: HttpStatusFlag[],
  consoleErrors: string[],
  diffScore: number | null,
  diffFlagged: boolean
): OracleSignals {
  return {
    httpStatusFlags: httpStatusFlags.filter((f) => f.status >= 400),
    consoleErrors: consoleErrors.filter((e) => e.trim().length > 0),
    diffScore,
    diffFlagged,
  };
}
