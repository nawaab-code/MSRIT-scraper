/**
 * Browser identity for the Chrome that talks to the college portal.
 *
 * This library is for a student reading their own records with their own
 * credentials. It drives the student's installed Google Chrome, and sets up
 * each browser context so it presents itself the way that Chrome does when a
 * person uses it:
 *   1. User-Agent: a plain desktop Chrome string with the running browser's
 *      major version and operating system (`portalContextOptions`), instead of
 *      headless mode's `HeadlessChrome/<n>`.
 *   2. Client hints: `sec-ch-ua`, `sec-ch-ua-mobile` and `sec-ch-ua-platform`
 *      headers built from the browser's own brand list, with `HeadlessChrome`
 *      named `Google Chrome` as in a normal window (`preparePortalContext`).
 *   3. `navigator.userAgentData` reports the same brands as the headers, so
 *      the User-Agent, the headers and the script-visible values agree.
 *   4. No automation flag: the browser is launched with
 *      `--disable-blink-features=AutomationControlled`, so `navigator.webdriver`
 *      reads false like it does in a normal window (`PORTAL_LAUNCH_ARGS`).
 *   5. The browser is the real Google Chrome (`channel: 'chrome'`), not
 *      Playwright's bundled Chromium, and there is no fallback to Chromium. If
 *      Chrome is not installed, launching fails with `ChromeNotInstalledError`.
 * Every portal context should go through both `portalContextOptions` and
 * `preparePortalContext`; `checkPortalIdentity` verifies the result.
 */

const { ChromeNotInstalledError } = require('./errors');

// Launch flags shared by every portal browser. `--headless=new` runs Chrome's new
// headless mode (the full browser, not the old stripped-down one);
// `--disable-blink-features=AutomationControlled` leaves `navigator.webdriver`
// false, as in a normal window.
const PORTAL_LAUNCH_ARGS = ['--headless=new', '--disable-blink-features=AutomationControlled'];

/** Host-only description of a Playwright `proxy` option for logs. */
function describeProxy(proxy) {
  if (!proxy) return null;
  try {
    return new URL(proxy.server).host;
  } catch {
    return 'configured';
  }
}

/**
 * Launch options for a portal browser: the real Google Chrome binary
 * (`channel: 'chrome'`), headless unless `headless: false`, the shared args,
 * and a Playwright `proxy` option when given. Use for both `chromium.launch`
 * and `chromium.launchServer`. If Chrome is not installed, Playwright throws;
 * `launchPortalBrowser` turns that into `ChromeNotInstalledError`. There is
 * deliberately no fallback to bundled Chromium.
 */
function portalLaunchOptions({ proxy, headless = true } = {}) {
  const args = headless ? PORTAL_LAUNCH_ARGS : PORTAL_LAUNCH_ARGS.filter((a) => a !== '--headless=new');
  return { headless, channel: 'chrome', args, ...(proxy ? { proxy } : {}) };
}

/** Playwright's message when `channel: 'chrome'` finds no Chrome install. */
const CHROME_MISSING = /distribution 'chrome' is not found|Chromium distribution 'chrome'|chrome.*(?:is not installed|not found)|Executable doesn't exist.*chrome/i;

/**
 * Launches the real Google Chrome with the portal launch options.
 * `chromium` is Playwright's `chromium` object. A missing Chrome install is
 * reported as `ChromeNotInstalledError`; any other launch error is rethrown
 * unchanged.
 */
async function launchPortalBrowser(chromium, options = {}) {
  try {
    return await chromium.launch(portalLaunchOptions(options));
  } catch (err) {
    if (CHROME_MISSING.test(String(err && err.message))) throw new ChromeNotInstalledError(err);
    throw err;
  }
}

const UA_PLATFORM = {
  darwin: 'Macintosh; Intel Mac OS X 10_15_7',
  win32: 'Windows NT 10.0; Win64; x64',
  linux: 'X11; Linux x86_64',
};

/**
 * A plain desktop-Chrome User-Agent matching the running Chrome's major
 * version and the operating system it runs on, so it agrees with the
 * client-hint platform and the portal does not see `HeadlessChrome`. Pass the
 * launched (or connected) browser; falls back to a recent version if its
 * version string can't be read. `platform` is a Node `process.platform` value.
 */
function portalUserAgent(browser, platform = process.platform) {
  let major = '140';
  try {
    const m = String(browser.version()).split('.')[0];
    if (m) major = m;
  } catch {
    /* keep fallback */
  }
  return `Mozilla/5.0 (${UA_PLATFORM[platform] || UA_PLATFORM.linux}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.0.0 Safari/537.36`;
}

/**
 * Context options for a portal browser: ignore the portal's TLS quirks and
 * present the plain Chrome User-Agent. Pass the browser the context is made on.
 */
function portalContextOptions(browser, platform = process.platform) {
  return { ignoreHTTPSErrors: true, userAgent: portalUserAgent(browser, platform) };
}

// --- User-Agent Client Hints -----------------------------------------------

const CLIENT_HINT_PLATFORM = { darwin: 'macOS', win32: 'Windows', linux: 'Linux' };
const HEADLESS_BRAND = /HeadlessChrome/;
const CHROME_BRAND = 'Google Chrome';

/** The browser's brand list with `HeadlessChrome` renamed to `Google Chrome`. */
function plainChromeBrands(brands) {
  return (Array.isArray(brands) ? brands : []).map((b) =>
    HEADLESS_BRAND.test(String(b.brand)) ? { brand: CHROME_BRAND, version: String(b.version) } : { brand: String(b.brand), version: String(b.version) },
  );
}

/** Brands for a browser whose own list can't be read: Chrome + Chromium + a GREASE brand. */
function fallbackBrands(browser) {
  let major = '140';
  try {
    const m = String(browser.version()).split('.')[0];
    if (m) major = m;
  } catch {
    /* keep fallback */
  }
  return [
    { brand: CHROME_BRAND, version: major },
    { brand: 'Chromium', version: major },
    { brand: 'Not)A;Brand', version: '24' },
  ];
}

/** Structured-header form Chrome uses for `sec-ch-ua`: `"Brand";v="1", ...`. */
function formatSecChUa(brands) {
  return brands.map((b) => `"${b.brand}";v="${b.version}"`).join(', ');
}

/** The low-entropy client-hint headers Chrome sends on every request. */
function portalClientHintHeaders(brands, platform = 'Linux') {
  return {
    'sec-ch-ua': formatSecChUa(plainChromeBrands(brands)),
    'sec-ch-ua-mobile': '?0',
    'sec-ch-ua-platform': `"${platform}"`,
  };
}

// Runs in every page and frame of a portal context before the page's own
// scripts: renames HeadlessChrome in navigator.userAgentData (brands and the
// high-entropy brand lists) so script probes see what the headers say.
const PORTAL_UA_DATA_SCRIPT = `(() => {
  const proto = typeof NavigatorUAData !== 'undefined' && NavigatorUAData.prototype;
  if (!proto) return;
  const fix = (list) => Array.isArray(list)
    ? list.map((b) => (/HeadlessChrome/.test(b.brand) ? { brand: ${JSON.stringify(CHROME_BRAND)}, version: b.version } : b))
    : list;
  const desc = Object.getOwnPropertyDescriptor(proto, 'brands');
  if (desc && desc.get) {
    const get = desc.get;
    Object.defineProperty(proto, 'brands', { ...desc, get() { return fix(get.call(this)); } });
  }
  const high = proto.getHighEntropyValues;
  if (typeof high === 'function') {
    proto.getHighEntropyValues = function getHighEntropyValues(hints) {
      return high.call(this, hints).then((v) => {
        const out = { ...v };
        if (out.brands) out.brands = fix(out.brands);
        if (out.fullVersionList) out.fullVersionList = fix(out.fullVersionList);
        return out;
      });
    };
  }
  const toJSON = proto.toJSON;
  if (typeof toJSON === 'function') {
    proto.toJSON = function () { const o = toJSON.call(this); if (o && o.brands) o.brands = fix(o.brands); return o; };
  }
})();`;

/**
 * Finish a portal context: send plain-Chrome client-hint headers on every
 * request and make navigator.userAgentData agree. Call right after
 * `browser.newContext(portalContextOptions(browser))`, before opening the
 * page that talks to the portal. Reads the real brand list from a blank page
 * so the GREASE brand and versions match the running Chromium.
 */
async function preparePortalContext(context, browser) {
  let brands = null;
  let platform = CLIENT_HINT_PLATFORM[process.platform] || 'Linux';
  let probe = null;
  try {
    probe = await context.newPage();
    const data = await probe.evaluate(() => {
      const d = navigator.userAgentData;
      return d ? { brands: d.brands.map((b) => ({ brand: b.brand, version: b.version })), platform: d.platform } : null;
    });
    if (data && data.brands && data.brands.length) {
      brands = data.brands;
      if (data.platform) platform = data.platform;
    }
  } catch {
    /* fall back below */
  } finally {
    try {
      if (probe) await probe.close();
    } catch {
      /* a probe page that can't close must not fail the login */
    }
  }
  const headers = portalClientHintHeaders(brands || fallbackBrands(browser), platform);
  await context.setExtraHTTPHeaders(headers);
  await context.addInitScript(PORTAL_UA_DATA_SCRIPT);
  return headers;
}

module.exports = {
  launchPortalBrowser,
  preparePortalContext,
  portalClientHintHeaders,
  plainChromeBrands,
  formatSecChUa,
  PORTAL_UA_DATA_SCRIPT,
  describeProxy,
  portalLaunchOptions,
  portalContextOptions,
  portalUserAgent,
  PORTAL_LAUNCH_ARGS,
};
