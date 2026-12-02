/**
 * Errors thrown by the portal readers.
 *
 * Every class carries a stable string `code`, so callers can branch on
 * `err.code` without parsing messages or relying on `instanceof` across
 * package copies. Messages are short, neutral descriptions for logs; any text
 * shown to a person is the caller's to write.
 *
 * Besides `code`, errors expose two booleans a caller can use for retry
 * decisions: `retryable` (trying again later may work) and `rateLimited`
 * (the portal looks like it is turning this connection away, so back off).
 */

/** Stable error codes. */
const ERROR_CODES = Object.freeze({
  AUTH_FAILED: 'auth_failed',
  PORTAL_CHANGED: 'portal_changed',
  PORTAL_UNREACHABLE: 'portal_unreachable',
  PORTAL_IDENTITY_BLOCKED: 'portal_identity_blocked',
  PORTAL_NETWORK_BLOCKED: 'portal_network_blocked',
  SECURITY_CODE_NO_PROVIDER: 'security_code_no_provider',
  SECURITY_CODE_ABSTAINED: 'security_code_abstained',
  SECURITY_CODE_TIMEOUT: 'security_code_timeout',
  SECURITY_CODE_TOO_MANY_WRONG: 'security_code_too_many_wrong',
  CHROME_NOT_INSTALLED: 'chrome_not_installed',
  RATE_LIMITED: 'rate_limited',
});

/** The portal itself rejected the USN, date of birth or second factor. Retrying with the same details will not help. */
class PortalAuthError extends Error {
  constructor(message) {
    super(message);
    this.name = 'PortalAuthError';
    this.code = ERROR_CODES.AUTH_FAILED;
    this.retryable = false;
    this.rateLimited = false;
  }
}

/** The portal returned a page shape the reader does not recognise, so its layout has probably changed. */
class PortalCompatibilityError extends Error {
  constructor(message) {
    super(message);
    this.name = 'PortalCompatibilityError';
    this.code = ERROR_CODES.PORTAL_CHANGED;
    this.retryable = false;
    this.rateLimited = false;
  }
}

/** The portal could not be reached (connection refused, reset, timed out or not resolved). */
const PORTAL_UNREACHABLE_MESSAGE = 'The portal could not be reached.';

// Connection-level failures: the portal (or the route to it) refused, reset,
// timed out or did not resolve. Browser errors carry `net::ERR_*` in the
// message; Node socket errors carry a `code`. A generic `fetch failed` from
// some unrelated client has neither, so it is never mistaken for the portal.
const UNREACHABLE_BROWSER_ERROR = /net::ERR_(?:CONNECTION_(?:REFUSED|RESET|TIMED_OUT|CLOSED)|TIMED_OUT|ADDRESS_UNREACHABLE|NAME_NOT_RESOLVED|INTERNET_DISCONNECTED|PROXY_CONNECTION_FAILED|TUNNEL_CONNECTION_FAILED|SOCKS_CONNECTION_(?:FAILED|HOST_UNREACHABLE))/;
const UNREACHABLE_SOCKET_CODES = new Set(['ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'EHOSTUNREACH', 'ENETUNREACH', 'ENOTFOUND']);

/**
 * The portal could not be reached at all. `rateLimited` is set on purpose: a
 * refused connection is often the portal's firewall turning this address
 * away, so callers should back off instead of retrying straight away. The
 * original error is kept as `cause`.
 */
class PortalUnreachableError extends Error {
  constructor(cause) {
    super(PORTAL_UNREACHABLE_MESSAGE);
    this.name = 'PortalUnreachableError';
    this.code = ERROR_CODES.PORTAL_UNREACHABLE;
    this.retryable = true;
    this.rateLimited = true;
    this.cause = cause;
  }
}

/**
 * The portal answered with its "Login not allowed" page: it has decided the
 * browser is a third-party app. Nothing is wrong with the credentials, so this
 * is a PortalUnreachableError (the portal is turning the client away) and
 * `kind` tells it apart in logs.
 */
class PortalIdentityBlockedError extends PortalUnreachableError {
  constructor(cause) {
    super(cause);
    this.name = 'PortalIdentityBlockedError';
    this.code = ERROR_CODES.PORTAL_IDENTITY_BLOCKED;
    this.kind = 'portal_identity_blocked';
  }
}

/** The portal refuses this network (its VPN / proxy / relay page). */
class PortalNetworkBlockedError extends PortalUnreachableError {
  constructor(cause) {
    super(cause);
    this.name = 'PortalNetworkBlockedError';
    this.code = ERROR_CODES.PORTAL_NETWORK_BLOCKED;
    this.kind = 'portal_network_blocked';
  }
}

/** Why a login that needed a security code could not get one. */
const SECURITY_CODE_REASONS = Object.freeze({
  no_provider: 'The portal asked for a security code and no onSecurityCode function was given.',
  abstained: 'The provider did not supply a security code.',
  timeout: 'No security code was supplied in time.',
  too_many_wrong: 'The portal rejected the security code too many times.',
});

/**
 * The login needed a security code and could not get one. `code` is
 * `security_code_` plus one of the keys in SECURITY_CODE_REASONS. An
 * `onSecurityCode` function may throw this with `timeout` when an answer is late.
 */
class PortalSecurityCodeError extends Error {
  constructor(reason) {
    if (!Object.hasOwn(SECURITY_CODE_REASONS, reason)) throw new TypeError(`Unknown security code failure reason: ${reason}`);
    super(SECURITY_CODE_REASONS[reason]);
    this.name = 'PortalSecurityCodeError';
    this.reason = reason;
    this.code = `security_code_${reason}`;
    this.retryable = false;
    this.rateLimited = false;
  }
}

/** Google Chrome could not be started: it is not installed where Playwright looks for it. */
class ChromeNotInstalledError extends Error {
  constructor(cause) {
    super('Google Chrome is not installed (or could not be started). The portal only accepts a real Chrome browser.');
    this.name = 'ChromeNotInstalledError';
    this.code = ERROR_CODES.CHROME_NOT_INSTALLED;
    this.retryable = false;
    this.rateLimited = false;
    this.cause = cause;
  }
}

/** The portal answered with a rate-limit status, or a page saying requests are coming too fast. */
class RateLimitedError extends Error {
  constructor(message = 'The portal is limiting the request rate.') {
    super(message);
    this.name = 'RateLimitedError';
    this.code = ERROR_CODES.RATE_LIMITED;
    this.retryable = true;
    this.rateLimited = true;
  }
}

/** Returns a PortalUnreachableError for a connection-level failure, otherwise the error unchanged. */
function asPortalError(err) {
  if (err instanceof PortalUnreachableError) return err;
  const unreachable = err && (UNREACHABLE_BROWSER_ERROR.test(String(err.message)) || UNREACHABLE_SOCKET_CODES.has(err.code));
  return unreachable ? new PortalUnreachableError(err) : err;
}

module.exports = {
  ERROR_CODES,
  PortalAuthError,
  PortalCompatibilityError,
  PortalUnreachableError,
  PortalIdentityBlockedError,
  PortalNetworkBlockedError,
  PortalSecurityCodeError,
  ChromeNotInstalledError,
  RateLimitedError,
  SECURITY_CODE_REASONS,
  PORTAL_UNREACHABLE_MESSAGE,
  asPortalError,
};
