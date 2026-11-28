const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  portalLaunchOptions,
  portalContextOptions,
  portalUserAgent,
  launchPortalBrowser,
  PORTAL_LAUNCH_ARGS,
} = require('../src/browserIdentity');
const { ChromeNotInstalledError } = require('../src/errors');

// Every portal browser launches with the no-automation-flag setting, so that
// `navigator.webdriver` reads false, and presents a plain Chrome User-Agent.
// These guard against a future launch site silently dropping either one.
test('portal launch options run real Chrome, headless, without the automation flag', () => {
  const opts = portalLaunchOptions({});
  assert.equal(opts.headless, true);
  assert.equal(opts.channel, 'chrome', 'portal login must use the real Google Chrome binary ');
  assert.ok(opts.args.includes('--headless=new'));
  assert.ok(opts.args.includes('--disable-blink-features=AutomationControlled'));
  assert.equal(opts.proxy, undefined, 'no proxy unless configured');
  assert.ok(PORTAL_LAUNCH_ARGS.includes('--disable-blink-features=AutomationControlled'));
});

test('portal launch options carry a proxy when one is given', () => {
  const opts = portalLaunchOptions({ proxy: { server: 'socks5://127.0.0.1:40000' } });
  assert.deepEqual(opts.proxy, { server: 'socks5://127.0.0.1:40000' });
  assert.ok(opts.args.includes('--disable-blink-features=AutomationControlled'));
});

test('a window can be asked for: headless false drops the headless flag but keeps Chrome', () => {
  const opts = portalLaunchOptions({ headless: false });
  assert.equal(opts.headless, false);
  assert.equal(opts.channel, 'chrome');
  assert.ok(!opts.args.includes('--headless=new'));
  assert.ok(opts.args.includes('--disable-blink-features=AutomationControlled'));
});

test('a missing Chrome install becomes ChromeNotInstalledError, other launch errors pass through', async () => {
  const missing = { launch: async () => { throw new Error("browserType.launch: Chromium distribution 'chrome' is not found at /opt/google/chrome/chrome\nRun \"npx playwright install chrome\""); } };
  await assert.rejects(launchPortalBrowser(missing), (err) => err instanceof ChromeNotInstalledError && err.code === 'chrome_not_installed');
  const other = new Error('Target page, context or browser has been closed');
  await assert.rejects(launchPortalBrowser({ launch: async () => { throw other; } }), (err) => err === other);
  const seen = [];
  await launchPortalBrowser({ launch: async (o) => { seen.push(o); return {}; } }, { proxy: { server: 'http://p:1' } });
  assert.equal(seen[0].channel, 'chrome');
  assert.deepEqual(seen[0].proxy, { server: 'http://p:1' });
});

test('portal user agent is a plain desktop Chrome, not HeadlessChrome', () => {
  const ua = portalUserAgent({ version: () => '149.0.7300.0' }, 'linux');
  assert.match(ua, /^Mozilla\/5\.0 \(X11; Linux x86_64\)/);
  assert.match(ua, /Chrome\/149\.0\.0\.0 Safari\/537\.36$/);
  assert.doesNotMatch(ua, /Headless/i);
});

test('the user agent names the operating system the browser runs on', () => {
  const browser = { version: () => '149.0.7300.0' };
  assert.match(portalUserAgent(browser, 'darwin'), /^Mozilla\/5\.0 \(Macintosh; Intel Mac OS X 10_15_7\)/);
  assert.match(portalUserAgent(browser, 'win32'), /^Mozilla\/5\.0 \(Windows NT 10\.0; Win64; x64\)/);
  assert.match(portalUserAgent(browser, 'freebsd'), /X11; Linux x86_64/, 'unknown platforms fall back to Linux');
});

test('portal user agent falls back to a version when the browser cannot report one', () => {
  const throwing = portalUserAgent({ version: () => { throw new Error('closed'); } });
  assert.match(throwing, /Chrome\/\d+\.0\.0\.0 Safari\/537\.36$/);
  assert.doesNotMatch(throwing, /Headless/i);
  // A missing browser handle must not crash the context factory.
  assert.doesNotThrow(() => portalUserAgent(undefined));
});

test('portal context options ignore TLS quirks and set the plain UA', () => {
  const opts = portalContextOptions({ version: () => '149.0.7300.0' }, 'linux');
  assert.equal(opts.ignoreHTTPSErrors, true);
  assert.match(opts.userAgent, /Chrome\/149\.0\.0\.0/);
});

// --- User-Agent Client Hints -----------------------------------------------
// The portal's login submit answers "Login not allowed" when `sec-ch-ua` names
// HeadlessChrome, which Playwright's `userAgent` option leaves untouched.

const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { chromium } = require('playwright-core');
const {
  preparePortalContext,
  portalClientHintHeaders,
  plainChromeBrands,
  formatSecChUa,
} = require('../src/browserIdentity');

const HEADLESS_BRANDS = [
  { brand: 'HeadlessChrome', version: '149' },
  { brand: 'Chromium', version: '149' },
  { brand: 'Not)A;Brand', version: '24' },
];

test('plainChromeBrands renames HeadlessChrome and keeps the rest in order', () => {
  assert.deepEqual(plainChromeBrands(HEADLESS_BRANDS), [
    { brand: 'Google Chrome', version: '149' },
    { brand: 'Chromium', version: '149' },
    { brand: 'Not)A;Brand', version: '24' },
  ]);
  assert.deepEqual(plainChromeBrands(undefined), []);
});

test('client-hint headers use Chrome structured-header form and never say Headless', () => {
  const h = portalClientHintHeaders(HEADLESS_BRANDS, 'Linux');
  assert.equal(h['sec-ch-ua'], '"Google Chrome";v="149", "Chromium";v="149", "Not)A;Brand";v="24"');
  assert.equal(h['sec-ch-ua-mobile'], '?0');
  assert.equal(h['sec-ch-ua-platform'], '"Linux"');
  assert.doesNotMatch(JSON.stringify(h), /Headless/i);
  assert.equal(formatSecChUa([{ brand: 'A', version: '1' }]), '"A";v="1"');
});

test('every portal browser context goes through preparePortalContext', () => {
  const root = path.join(__dirname, '..');
  const sites = ['src/playwrightSession.js'];
  for (const rel of sites) {
    const src = fs.readFileSync(path.join(root, rel), 'utf8');
    const contexts = src.match(/\.newContext\(/g) || [];
    const prepared = src.match(/await preparePortalContext\(/g) || [];
    assert.ok(contexts.length > 0, `${rel} should create a context`);
    assert.equal(prepared.length, contexts.length, `${rel}: every newContext needs preparePortalContext`);
  }
});

// The real-browser checks of every identity surface live in src/identityCheck.js;
// this test runs it on a shared browser server and also pins the exact headers.
const { checkPortalIdentity } = require('../src/identityCheck');

test('a real portal browser (browser server path) shows no HeadlessChrome anywhere', async () => {
  const seen = [];
  const server = http.createServer((req, res) => {
    seen.push({ url: req.url, method: req.method, ua: req.headers['user-agent'], ch: req.headers['sec-ch-ua'], platform: req.headers['sec-ch-ua-platform'] });
    res.setHeader('content-type', 'text/html');
    res.end(req.url === '/'
      ? '<a id="pop" href="/popup" target="msritAcademic">open</a><form method="post" action="/login"><button id="go">go</button></form>'
      : 'ok');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const browserServer = await chromium.launchServer(portalLaunchOptions({}));
  const browser = await chromium.connect(browserServer.wsEndpoint());
  try {
    const context = await browser.newContext(portalContextOptions(browser));
    await preparePortalContext(context, browser);
    const page = await context.newPage();
    await page.goto(`${base}/`);
    const [popup] = await Promise.all([context.waitForEvent('page'), page.click('#pop')]);
    await popup.waitForLoadState();
    await Promise.all([page.waitForURL(`${base}/login`), page.click('#go')]);

    const major = browser.version().split('.')[0];
    for (const path of ['/', '/popup', '/login']) {
      const req = seen.find((r) => r.url === path);
      assert.ok(req, `no request seen for ${path}`);
      assert.doesNotMatch(req.ua, /Headless/i, `${path} user-agent`);
      assert.ok(req.ch, `${path} must carry sec-ch-ua`);
      assert.doesNotMatch(req.ch, /Headless/i, `${path} sec-ch-ua`);
      assert.match(req.ch, new RegExp(`"Google Chrome";v="${major}"`), `${path} sec-ch-ua names Chrome at the UA's version`);
      assert.match(req.ua, new RegExp(`Chrome/${major}\\.`), `${path} UA and client hints agree on the version`);
    }
    assert.equal(seen.find((r) => r.url === '/login').method, 'POST');

    // Same browser, same context recipe: the shared self-check agrees. The first
    // context is closed first; the check opens its own popup and form submit.
    await context.close();
    const verdict = await checkPortalIdentity({ browser });
    assert.deepEqual(verdict, { ok: true, leaks: [] });
  } finally {
    await browser.close().catch(() => {});
    await browserServer.close().catch(() => {});
    server.close();
  }
});
