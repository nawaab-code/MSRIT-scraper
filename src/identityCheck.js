/**
 * Self-check for the portal browser's identity.
 *
 * Checks that the browser presents itself consistently: the User-Agent, the
 * sec-ch-ua client hints, `navigator.userAgentData` and `navigator.webdriver`
 * should all describe an ordinary Chrome window. A Playwright or Chrome
 * upgrade can change one of them silently, and this check reports which
 * surface differs before a real login is attempted.
 *
 * `checkPortalIdentity` takes a browser (a launch, or a `chromium.connect`),
 * builds a context exactly the way portal sessions do (`portalContextOptions`
 * + `preparePortalContext`), loads a page from a local 127.0.0.1 server (never
 * the portal) and inspects every identity surface the portal is known to read.
 */
const http = require('node:http');
const {
  portalContextOptions,
  preparePortalContext,
} = require('./browserIdentity');

const HEADLESS = /Headless/i;
const CHROME_BRAND = 'Google Chrome';

// Mirrors the portal login form's own probe: what it writes to its `cs_env` field.
// Runs in the page, so it must stay self-contained.
function portalCsEnvProbe() {
  const s = [];
  const u = navigator.userAgent || '';
  try { if (typeof window.flutter_inappwebview !== 'undefined') s.push('fiw'); } catch (e) { s.push('err'); }
  if (/; wv\)/.test(u)) s.push('wv');
  if (/HeadlessChrome/.test(u)) s.push('hc');
  if (navigator.webdriver) s.push('wd');
  try {
    const b = (navigator.userAgentData && navigator.userAgentData.brands) || [];
    for (let i = 0; i < b.length; i++) if (/WebView/i.test(b[i].brand)) s.push('wvb');
  } catch (e) { /* ignore */ }
  return s.length ? s.join(',') : 'ok';
}

// Every identity surface a script can read, in one round trip. Self-contained
// for the same reason.
async function readPageIdentity() {
  const out = {
    userAgent: navigator.userAgent,
    webdriver: navigator.webdriver,
    brands: null,
    json: null,
    fullVersionList: null,
  };
  const d = navigator.userAgentData;
  if (d) {
    out.brands = d.brands.map((b) => ({ brand: b.brand, version: b.version }));
    try { out.json = JSON.stringify(d); } catch (e) { /* ignore */ }
    try {
      const high = await d.getHighEntropyValues(['fullVersionList']);
      out.fullVersionList = (high.fullVersionList || []).map((b) => ({ brand: b.brand, version: b.version }));
    } catch (e) { /* leave null: reported below */ }
  }
  return out;
}

const brandText = (list) => list.map((b) => `${b.brand}/${b.version}`).join(', ');
const chromeMajorOfUa = (ua) => (/Chrome\/(\d+)\./.exec(String(ua || '')) || [])[1] || null;
const chromeMajorOfSecChUa = (header) => (/"Google Chrome";v="(\d+)"/.exec(String(header || '')) || [])[1] || null;

/** Leaks in one request's headers, as the local server saw them. */
function headerLeaks(req) {
  const leaks = [];
  const where = `${req.method} ${req.url}`;
  const ua = req.headers['user-agent'];
  const ch = req.headers['sec-ch-ua'];
  const platform = req.headers['sec-ch-ua-platform'];
  if (!ua || HEADLESS.test(ua)) leaks.push({ surface: 'User-Agent header', value: `${ua || '(missing)'} (${where})` });
  if (!ch) {
    leaks.push({ surface: 'sec-ch-ua header', value: `(missing) (${where})` });
  } else if (HEADLESS.test(ch) || !ch.includes(`"${CHROME_BRAND}"`)) {
    leaks.push({ surface: 'sec-ch-ua header', value: `${ch} (${where})` });
  } else {
    const hint = chromeMajorOfSecChUa(ch);
    const uaMajor = chromeMajorOfUa(ua);
    if (hint && uaMajor && hint !== uaMajor) {
      leaks.push({ surface: 'UA/client-hint version mismatch', value: `User-Agent says Chrome ${uaMajor}, sec-ch-ua says ${CHROME_BRAND} ${hint} (${where})` });
    }
  }
  if (!platform || HEADLESS.test(platform)) leaks.push({ surface: 'sec-ch-ua-platform header', value: `${platform || '(missing)'} (${where})` });
  return leaks;
}

/** Leaks in what page scripts can read. */
function scriptLeaks(js, csEnv) {
  const leaks = [];
  if (HEADLESS.test(js.userAgent || '')) leaks.push({ surface: 'navigator.userAgent', value: js.userAgent });
  if (js.webdriver) leaks.push({ surface: 'navigator.webdriver', value: String(js.webdriver) });
  if (!js.brands) {
    leaks.push({ surface: 'navigator.userAgentData.brands', value: '(navigator.userAgentData is missing)' });
  } else if (js.brands.some((b) => HEADLESS.test(b.brand)) || !js.brands.some((b) => b.brand === CHROME_BRAND)) {
    leaks.push({ surface: 'navigator.userAgentData.brands', value: brandText(js.brands) });
  }
  if (js.json && HEADLESS.test(js.json)) leaks.push({ surface: 'navigator.userAgentData.toJSON()', value: js.json });
  if (!js.fullVersionList) {
    leaks.push({ surface: 'getHighEntropyValues(fullVersionList)', value: '(could not be read)' });
  } else if (js.fullVersionList.some((b) => HEADLESS.test(b.brand))) {
    leaks.push({ surface: 'getHighEntropyValues(fullVersionList)', value: brandText(js.fullVersionList) });
  }
  const uaMajor = chromeMajorOfUa(js.userAgent);
  const chrome = (js.brands || []).find((b) => b.brand === CHROME_BRAND);
  if (chrome && uaMajor && String(chrome.version) !== uaMajor) {
    leaks.push({ surface: 'UA/brand version mismatch', value: `navigator.userAgent says Chrome ${uaMajor}, ${CHROME_BRAND} brand is ${chrome.version}` });
  }
  if (csEnv !== 'ok') leaks.push({ surface: 'cs_env probe', value: String(csEnv) });
  return leaks;
}

const PAGE = '<a id="pop" href="/popup" target="msritAcademic">open</a><form method="post" action="/login"><button id="go">go</button></form>';

/**
 * Check one browser's identity against a local page.
 *
 * @param {object} opts
 * @param {import('playwright').Browser} opts.browser A launched or connected portal browser.
 * @param {(context, browser) => Promise<unknown>} [opts.prepareContext] Context setup; defaults to the real
 *   `preparePortalContext`. Only tests override it, to prove a leaky context is caught.
 * @returns {Promise<{ ok: boolean, leaks: Array<{ surface: string, value: string }> }>}
 *   Rejects when the check itself could not run (the browser or local server failed): that says
 *   nothing about the identity, so callers decide what to do with it.
 */
async function checkPortalIdentity({ browser, prepareContext = preparePortalContext }) {
  const seen = [];
  const server = http.createServer((req, res) => {
    seen.push({ url: req.url, method: req.method, headers: req.headers });
    res.setHeader('content-type', 'text/html');
    res.end(req.url === '/' ? PAGE : 'ok');
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  let context;
  try {
    // The page is on loopback, which Chromium sends to a configured proxy
    // (the check page does not exist there). Bypass the proxy for this context
    // only; identity surfaces do not depend on it.
    context = await browser.newContext({
      ...portalContextOptions(browser),
      proxy: { server: 'per-context', bypass: '127.0.0.1' },
    });
    await prepareContext(context, browser);
    const page = await context.newPage();
    await page.goto(`${base}/`);
    const js = await page.evaluate(readPageIdentity);
    const [popup] = await Promise.all([context.waitForEvent('page'), page.click('#pop')]);
    await popup.waitForLoadState();
    const csEnv = await popup.evaluate(portalCsEnvProbe);
    // The login submit is where the portal enforced the client-hint check.
    await Promise.all([page.waitForURL(`${base}/login`), page.click('#go')]);

    const leaks = [];
    for (const path of ['/', '/popup', '/login']) {
      const req = seen.find((r) => r.url === path);
      if (!req) throw new Error(`identity check page ${path} was never requested`);
      leaks.push(...headerLeaks(req));
    }
    leaks.push(...scriptLeaks(js, csEnv));
    return { ok: leaks.length === 0, leaks };
  } finally {
    await context?.close().catch(() => {});
    await new Promise((resolve) => server.close(resolve));
  }
}

module.exports = {
  checkPortalIdentity,
  portalCsEnvProbe,
};
