const { test } = require('node:test');
const assert = require('node:assert/strict');
const { asPortalError, PortalUnreachableError, PortalAuthError, PORTAL_UNREACHABLE_MESSAGE } = require('../src/errors');

test('connection-level browser errors become a portal error that tells callers to back off', () => {
  for (const reason of ['ERR_CONNECTION_REFUSED', 'ERR_CONNECTION_RESET', 'ERR_CONNECTION_TIMED_OUT', 'ERR_NAME_NOT_RESOLVED', 'ERR_PROXY_CONNECTION_FAILED', 'ERR_SOCKS_CONNECTION_FAILED']) {
    const raw = new Error(`page.goto: net::${reason} at https://parents.msrit.edu/newparents/index.php`);
    const err = asPortalError(raw);
    assert.ok(err instanceof PortalUnreachableError, reason);
    assert.equal(err.message, PORTAL_UNREACHABLE_MESSAGE);
    assert.equal(err.rateLimited, true);
    assert.equal(err.cause, raw);
    assert.ok(!/net::|page\.goto/.test(err.message));
  }
});

test('socket error codes are treated the same way', () => {
  assert.ok(asPortalError(Object.assign(new Error('connect failed'), { code: 'ECONNREFUSED' })) instanceof PortalUnreachableError);
});

test('other failures pass through untouched', () => {
  const auth = new PortalAuthError('Login failed');
  const timeout = new Error('page.waitFor: Timeout 30000ms exceeded');
  const api = new TypeError('fetch failed');
  assert.equal(asPortalError(auth), auth);
  assert.equal(asPortalError(timeout), timeout);
  assert.equal(asPortalError(api), api);
  assert.equal(asPortalError(undefined), undefined);
});

test('an already classified error is not wrapped twice', () => {
  const err = asPortalError(new Error('net::ERR_CONNECTION_REFUSED'));
  assert.equal(asPortalError(err), err);
});

test('every error carries a stable code', () => {
  const {
    PortalCompatibilityError, PortalIdentityBlockedError, PortalNetworkBlockedError, PortalSecurityCodeError,
    ChromeNotInstalledError, RateLimitedError, ERROR_CODES,
  } = require('../src/errors');
  assert.equal(new PortalAuthError('x').code, 'auth_failed');
  assert.equal(new PortalCompatibilityError('x').code, 'portal_changed');
  assert.equal(new PortalUnreachableError(new Error('x')).code, 'portal_unreachable');
  assert.equal(new PortalIdentityBlockedError(new Error('x')).code, 'portal_identity_blocked');
  assert.equal(new PortalNetworkBlockedError(new Error('x')).code, 'portal_network_blocked');
  assert.equal(new PortalSecurityCodeError('timeout').code, 'security_code_timeout');
  assert.equal(new PortalSecurityCodeError('too_many_wrong').code, 'security_code_too_many_wrong');
  assert.equal(new PortalSecurityCodeError('no_provider').code, 'security_code_no_provider');
  assert.equal(new ChromeNotInstalledError(new Error('x')).code, 'chrome_not_installed');
  assert.equal(new RateLimitedError().code, 'rate_limited');
  for (const code of Object.values(ERROR_CODES)) assert.match(code, /^[a-z][a-z0-9_]*$/);
});

test('retry hints: only connection-level and rate-limit errors ask a caller to back off', () => {
  const { PortalCompatibilityError, PortalSecurityCodeError, ChromeNotInstalledError, RateLimitedError } = require('../src/errors');
  assert.equal(new PortalUnreachableError(new Error('x')).rateLimited, true);
  assert.equal(new RateLimitedError().rateLimited, true);
  for (const err of [new PortalAuthError('x'), new PortalCompatibilityError('x'), new PortalSecurityCodeError('timeout'), new ChromeNotInstalledError()]) {
    assert.equal(err.rateLimited, false, err.name);
    assert.equal(err.retryable, false, err.name);
  }
});

test('a security code error needs a known reason', () => {
  const { PortalSecurityCodeError } = require('../src/errors');
  assert.throws(() => new PortalSecurityCodeError('relay_disabled'), TypeError);
  assert.equal(new PortalSecurityCodeError('too_many_wrong').reason, 'too_many_wrong');
});
