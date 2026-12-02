const DEFAULT_OCR_ENDPOINT = 'http://127.0.0.1:8765/v1/ocr';
const DEFAULT_TIMEOUT_MS = 10_000;
const MAX_ENCODED_IMAGE_CHARS = 4 * Math.ceil(256 * 1024 / 3);
const MAX_RESPONSE_BYTES = 4 * 1024;
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);
const IMAGE_TYPES = new Set(['image/png', 'image/jpeg']);
const FAILURE_MESSAGE = 'OCR request failed.';

function ocrUrl(endpoint) {
  const authority = typeof endpoint === 'string' && /^https?:\/\/([^/?#]+)/i.exec(endpoint);
  if (!authority || /[\s\u0000-\u001f\u007f\\]/u.test(endpoint) || authority[1].includes('@')) {
    throw new TypeError('Invalid OCR endpoint.');
  }
  let url;
  try {
    url = new URL(endpoint);
  } catch {
    throw new TypeError('Invalid OCR endpoint.');
  }
  if (
    url.username || url.password || url.href.includes('?') || url.href.includes('#')
    || !(url.protocol === 'https:' || (url.protocol === 'http:' && LOOPBACK_HOSTS.has(url.hostname)))
  ) {
    throw new TypeError('Invalid OCR endpoint.');
  }
  return url;
}

async function readCode(response) {
  const contentType = response.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase();
  if (response.status !== 200 || contentType !== 'application/json' || !response.body) {
    throw new Error(FAILURE_MESSAGE);
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.byteLength;
    if (size > MAX_RESPONSE_BYTES) throw new Error(FAILURE_MESSAGE);
    chunks.push(chunk);
  }
  const body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks, size)));
  if (!body || typeof body !== 'object' || !Object.hasOwn(body, 'code')) {
    throw new Error(FAILURE_MESSAGE);
  }
  if (body.code === null || (typeof body.code === 'string' && /^[A-Z0-9]{5}$/.test(body.code))) {
    return body.code;
  }
  throw new Error(FAILURE_MESSAGE);
}

/**
 * Create an opt-in HTTP recognizer. Only the image and its MIME type are sent.
 * A null result is an abstention. Transport and protocol failures throw the
 * same sanitized error. Caller cancellation propagates its signal's reason.
 *
 * @param {{endpoint: string, timeoutMs?: number, headers?: HeadersInit}} options
 * @returns {(request: {image: string, mime: string, signal?: AbortSignal}) => Promise<string|null>}
 */
function createOcrClient({ endpoint, timeoutMs = DEFAULT_TIMEOUT_MS, headers } = {}) {
  const url = ocrUrl(endpoint);
  if (!Number.isInteger(timeoutMs) || timeoutMs <= 0 || timeoutMs > 2_147_483_647) {
    throw new TypeError('Invalid OCR timeout.');
  }
  let requestHeaders;
  try {
    requestHeaders = new Headers(headers);
    requestHeaders.set('content-type', 'application/json');
    requestHeaders.set('accept', 'application/json');
  } catch {
    throw new TypeError('Invalid OCR headers.');
  }

  return async ({ image, mime, signal } = {}) => {
    signal?.throwIfAborted();
    if (typeof image !== 'string' || !image.length || image.length > MAX_ENCODED_IMAGE_CHARS
      || image.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(image) || !IMAGE_TYPES.has(mime)) {
      throw new Error(FAILURE_MESSAGE);
    }

    const deadline = new AbortController();
    const requestSignal = signal ? AbortSignal.any([signal, deadline.signal]) : deadline.signal;
    const timeout = setTimeout(() => deadline.abort(), timeoutMs);
    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: requestHeaders,
        body: JSON.stringify({ image, mime }),
        redirect: 'error',
        signal: requestSignal,
      });
      const code = await readCode(response);
      requestSignal.throwIfAborted();
      return code;
    } catch {
      signal?.throwIfAborted();
      throw new Error(FAILURE_MESSAGE);
    } finally {
      clearTimeout(timeout);
      deadline.abort();
    }
  };
}

module.exports = { createOcrClient, DEFAULT_OCR_ENDPOINT };
