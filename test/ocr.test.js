const { test } = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { createServer } = require('node:http');
const { createOcrClient, DEFAULT_OCR_ENDPOINT } = require('msrit-scraper/ocr');

const IMAGE = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==';
const REQUEST = { image: IMAGE, mime: 'image/png' };
const CODE = 'A0B23';

async function endpoint(t, respond) {
  const server = createServer(respond);
  const listening = once(server, 'listening');
  server.listen(0, '127.0.0.1');
  await listening;
  t.after(() => new Promise((resolve) => {
    server.close(resolve);
    server.closeAllConnections();
  }));
  return `http://127.0.0.1:${server.address().port}/v1/ocr`;
}

function sendJson(response, value, status = 200) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify(value));
}

function genericFailure(error) {
  assert.equal(error.message, 'OCR request failed.');
  assert.equal(error.cause, undefined);
  return true;
}

test('both package entry points export the client and loopback default', () => {
  const main = require('msrit-scraper');
  assert.equal(main.createOcrClient, createOcrClient);
  assert.equal(main.DEFAULT_OCR_ENDPOINT, DEFAULT_OCR_ENDPOINT);
  assert.equal(DEFAULT_OCR_ENDPOINT, 'http://127.0.0.1:8765/v1/ocr');
});

test('sends only image and MIME in a JSON POST and allows explicit headers', async (t) => {
  let received;
  const url = await endpoint(t, async (req, res) => {
    const body = [];
    for await (const chunk of req) body.push(chunk);
    received = { method: req.method, url: req.url, body: Buffer.concat(body).toString(), headers: req.headers };
    sendJson(res, { code: CODE });
  });
  const headers = { Authorization: 'Bearer synthetic', 'Content-Type': 'text/plain' };
  const client = createOcrClient({ endpoint: url, headers });
  assert.equal(await client({ ...REQUEST, attempt: 2, usn: 'synthetic', log() {} }), CODE);
  assert.equal(received.method, 'POST');
  assert.equal(received.url, '/v1/ocr');
  assert.deepEqual(JSON.parse(received.body), REQUEST);
  assert.equal(received.headers['content-type'], 'application/json');
  assert.equal(received.headers.authorization, 'Bearer synthetic');
});

test('null means abstention', async (t) => {
  const url = await endpoint(t, (_req, res) => sendJson(res, { code: null }));
  assert.equal(await createOcrClient({ endpoint: url })(REQUEST), null);
});

test('rejects untrusted or malformed endpoints without exposing the supplied URL', () => {
  for (const url of [
    undefined,
    new URL(DEFAULT_OCR_ENDPOINT),
    '/v1/ocr',
    'http://example.invalid/v1/ocr',
    'http://localhost.example.invalid/v1/ocr',
    'http://localhost./v1/ocr',
    'https://user:private@example.invalid/v1/ocr',
    'https://@example.invalid/v1/ocr',
    'https://example.invalid/v1/ocr?token=private',
    'https://example.invalid/v1/ocr?',
    'https://example.invalid/v1/ocr#',
    'https://exam\tple.invalid/v1/ocr',
    'https:/example.invalid/v1/ocr',
    'https:\\\\example.invalid/v1/ocr',
  ]) {
    assert.throws(() => createOcrClient({ endpoint: url }), {
      name: 'TypeError',
      message: 'Invalid OCR endpoint.',
    });
  }
  for (const url of [DEFAULT_OCR_ENDPOINT, 'http://localhost/v1/ocr', 'http://[::1]/v1/ocr', 'https://example.invalid/ocr']) {
    assert.equal(typeof createOcrClient({ endpoint: url }), 'function');
  }
  for (const timeoutMs of [0, 1.5, Infinity, 2_147_483_648]) {
    assert.throws(() => createOcrClient({ endpoint: DEFAULT_OCR_ENDPOINT, timeoutMs }), {
      name: 'TypeError',
      message: 'Invalid OCR timeout.',
    });
  }
});

test('rejects bogus or unbounded input before posting', async (t) => {
  let requests = 0;
  const url = await endpoint(t, (_req, res) => {
    requests++;
    sendJson(res, { code: CODE });
  });
  const client = createOcrClient({ endpoint: url });
  for (const input of [
    { ...REQUEST, image: 'AAAA'.repeat(90_000) },
    { ...REQUEST, image: 'A!??' },
    { ...REQUEST, mime: 'image/gif' },
  ]) {
    await assert.rejects(client(input), genericFailure);
  }
  assert.equal(requests, 0);
});

test('sanitizes HTTP, transport and malformed JSON failures', async (t) => {
  for (const respond of [
    (_req, res) => sendJson(res, { error: IMAGE, code: CODE }, 503),
    (_req, res) => sendJson(res, { code: CODE }, 201),
    (_req, res) => sendJson(res, { code: 12345 }),
    (_req, res) => sendJson(res, { code: 'a0b23' }),
    (_req, res) => sendJson(res, { code: 'A0B23\n' }),
    (_req, res) => sendJson(res, { error: IMAGE }),
    (_req, res) => res.writeHead(200, { 'Content-Type': 'text/plain' }).end(JSON.stringify({ code: CODE })),
    (_req, res) => res.writeHead(200, { 'Content-Type': 'application/json' }).end(IMAGE),
    (req) => req.socket.destroy(),
  ]) {
    const url = await endpoint(t, respond);
    await assert.rejects(createOcrClient({ endpoint: url })(REQUEST), genericFailure);
  }
});

test('never follows an HTTP redirect', async (t) => {
  let requests = 0;
  const url = await endpoint(t, (req, res) => {
    requests++;
    if (req.url === '/v1/ocr') {
      res.writeHead(307, { Location: '/other' }).end();
    } else {
      sendJson(res, { code: CODE });
    }
  });
  await assert.rejects(createOcrClient({ endpoint: url })(REQUEST), genericFailure);
  assert.equal(requests, 1);
});

test('rejects a chunked response over 4 KiB even with a valid code', async (t) => {
  const url = await endpoint(t, (_req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.write(`{"code":"${CODE}","extra":"`);
    res.end(`${'x'.repeat(4 * 1024)}"}`);
  });
  await assert.rejects(createOcrClient({ endpoint: url })(REQUEST), genericFailure);
});

test('the deadline covers both waiting for headers and reading a stalled response', async (t) => {
  for (const respond of [
    () => {},
    (_req, res) => res.writeHead(200, { 'Content-Type': 'application/json' }).write('{"code":'),
  ]) {
    const url = await endpoint(t, respond);
    await assert.rejects(createOcrClient({ endpoint: url, timeoutMs: 100 })(REQUEST), genericFailure);
  }
});

test('cancellation before and during a request propagates the original abort reason', { timeout: 5000 }, async (t) => {
  let requests = 0;
  const started = Promise.withResolvers();
  const cancelled = new Error('synthetic caller cancellation');
  const url = await endpoint(t, (_req, res) => {
    requests++;
    res.writeHead(200, { 'Content-Type': 'application/json' }).write('{"code":');
    started.resolve();
  });
  const client = createOcrClient({ endpoint: url });
  await assert.rejects(client({ ...REQUEST, signal: AbortSignal.abort(cancelled) }), (err) => err === cancelled);
  assert.equal(requests, 0);
  const controller = new AbortController();
  const result = assert.rejects(client({ ...REQUEST, signal: controller.signal }), (err) => err === cancelled);
  await started.promise;
  controller.abort(cancelled);
  await result;
  assert.equal(requests, 1);
});
