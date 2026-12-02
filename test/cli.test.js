const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { exitCodeForResult, EXIT } = require('../src/cli/exitCodes');
const { createLineReader, parseCredentials, writeCodeImage } = require('../src/cli/input');
const { Readable } = require('node:stream');
const fs = require('node:fs');

const BIN = path.join(__dirname, '..', 'bin', 'msrit-scrape.js');
const run = (args, input) => spawnSync(process.execPath, [BIN, ...args], { input, encoding: 'utf8' });

test('exit codes follow the first error in the result', () => {
  const result = (...codes) => ({ errors: codes.map((code) => ({ stage: 'login', code, message: 'x' })) });
  assert.equal(exitCodeForResult(result()), EXIT.OK);
  assert.equal(exitCodeForResult(result('auth_failed')), 3);
  assert.equal(exitCodeForResult(result('security_code_timeout')), 4);
  assert.equal(exitCodeForResult(result('security_code_no_provider')), 4);
  assert.equal(exitCodeForResult(result('portal_unreachable')), 5);
  assert.equal(exitCodeForResult(result('portal_identity_blocked')), 5);
  assert.equal(exitCodeForResult(result('rate_limited')), 5);
  assert.equal(exitCodeForResult(result('chrome_not_installed')), 6);
  assert.equal(exitCodeForResult(result('portal_changed')), 1);
  assert.equal(exitCodeForResult(result('unknown', 'auth_failed')), 1, 'the first error decides');
});

test('--help prints the usage and exits 0', () => {
  const out = run(['--help']);
  assert.equal(out.status, 0);
  assert.match(out.stdout, /Usage: msrit-scrape/);
  assert.match(out.stdout, /never taken from arguments|never from arguments|never taken/i);
});

test('credentials are never accepted as arguments', () => {
  for (const args of [['--credentials', '{"usn":"x"}'], ['--usn', '1MS00XX000'], ['--password', 'secret']]) {
    const out = run(args, '');
    assert.equal(out.status, 2, args.join(' '));
    assert.doesNotMatch(out.stderr, /secret/);
  }
});

test('unknown stages and malformed stdin are usage errors that never echo the input', () => {
  assert.equal(run(['--stages', 'nope'], '{}').status, 2);
  const bad = run([], 'not json with a SECRET');
  assert.equal(bad.status, 2);
  assert.doesNotMatch(bad.stderr + bad.stdout, /SECRET/);
  const badFields = run([], JSON.stringify({ usn: 'x', dob: {}, secondFactor: { type: 'abc_id', value: 'SECRET' } }));
  assert.equal(badFields.status, 2);
  assert.doesNotMatch(badFields.stderr + badFields.stdout, /SECRET/);
  assert.equal(badFields.stdout, '', 'stdout stays empty when nothing was read');
});

test('doctor reports whether Chrome looks like ordinary Chrome to the portal', () => {
  const out = run(['doctor']);
  assert.equal(out.status, 0, out.stderr);
  const report = JSON.parse(out.stdout);
  assert.equal(report.ok, true);
  assert.deepEqual(report.leaks, []);
  assert.match(report.browser_version, /^\d+\./);
});

test('the line reader hands out stdin lines in order, then null', async () => {
  const lines = createLineReader(Readable.from(['first\nsecond\n', 'third']));
  assert.equal(await lines.next(), 'first');
  assert.equal(await lines.next(), 'second');
  assert.equal(await lines.rest(), 'third');
  assert.equal(await lines.next(), null);
});

test('credentials JSON that does not parse is refused without repeating it', () => {
  assert.throws(() => parseCredentials('{"usn": SECRET'), (err) => err instanceof TypeError && !/SECRET/.test(err.message));
  assert.deepEqual(parseCredentials('{"a":1}'), { a: 1 });
});

test('the security code image goes to a private temporary file that is removed afterwards', () => {
  const { file, remove } = writeCodeImage(Buffer.from('fixture').toString('base64'), 'image/png');
  try {
    assert.match(path.basename(file), /^security-code\.png$/);
    assert.equal(fs.readFileSync(file, 'utf8'), 'fixture');
    if (process.platform !== 'win32') assert.equal(fs.statSync(file).mode & 0o077, 0, 'only the owner can read it');
  } finally {
    remove();
  }
  assert.equal(fs.existsSync(file), false);
});
