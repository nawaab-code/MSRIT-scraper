/** Exit codes of `msrit-scrape`. */
const EXIT = Object.freeze({
  OK: 0,
  FAILED: 1,
  USAGE: 2,
  WRONG_CREDENTIALS: 3,
  NO_SECURITY_CODE: 4,
  PORTAL_UNREACHABLE: 5,
  CHROME_NOT_INSTALLED: 6,
});

/** The exit code for a result document: the first error decides, and any error at all is at least 1. */
function exitCodeForResult(result) {
  const first = (result.errors || [])[0];
  if (!first) return EXIT.OK;
  if (first.code === 'auth_failed') return EXIT.WRONG_CREDENTIALS;
  if (first.code.startsWith('security_code_')) return EXIT.NO_SECURITY_CODE;
  if (['portal_unreachable', 'portal_identity_blocked', 'portal_network_blocked', 'rate_limited'].includes(first.code)) return EXIT.PORTAL_UNREACHABLE;
  if (first.code === 'chrome_not_installed') return EXIT.CHROME_NOT_INSTALLED;
  return EXIT.FAILED;
}

module.exports = { EXIT, exitCodeForResult };
