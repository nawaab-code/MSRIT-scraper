/** Browser launch for the tests: the real Google Chrome, like the library itself. */
const { chromium } = require('playwright-core');

/** Launches Chrome headless. Extra Playwright launch options override the defaults. */
function launchChrome(options = {}) {
  return chromium.launch({ headless: true, channel: 'chrome', ...options });
}

module.exports = { chromium, launchChrome };

/** Short login waits for tests that run a whole login against a fixture portal (the real defaults wait seconds). */
const FAST_TIMINGS = Object.freeze({ settleMs: 100, tokenTimeoutMs: 2_000, dashboardTimeoutMs: 5_000, actionTimeoutMs: 30_000 });

module.exports.FAST_TIMINGS = FAST_TIMINGS;
