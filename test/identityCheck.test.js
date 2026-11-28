const { test } = require('node:test');
const assert = require('node:assert/strict');
const { chromium, launchChrome } = require('./helpers/browser');
const { portalLaunchOptions } = require('../src/browserIdentity');
const { checkPortalIdentity } = require('../src/identityCheck');

const surfaces = (leaks) => [...new Set(leaks.map((l) => l.surface))];

// --- a real browser --------------------------------------------------------

test('the normal portal config passes on a connected browser and on a dedicated launch', async () => {
  const pool = await chromium.launchServer(portalLaunchOptions({}));
  const connected = await chromium.connect(pool.wsEndpoint());
  const dedicated = await chromium.launch(portalLaunchOptions({}));
  try {
    assert.deepEqual(await checkPortalIdentity({ browser: connected }), { ok: true, leaks: [] });
    assert.deepEqual(await checkPortalIdentity({ browser: dedicated }), { ok: true, leaks: [] });
  } finally {
    await connected.close().catch(() => {});
    await pool.close().catch(() => {});
    await dedicated.close().catch(() => {});
  }
});

test('the normal config still passes when a proxy is configured (loopback bypasses it)', async () => {
  const browser = await chromium.launch(portalLaunchOptions({ proxy: { server: 'socks5://127.0.0.1:9' } }));
  try {
    assert.deepEqual(await checkPortalIdentity({ browser }), { ok: true, leaks: [] });
  } finally {
    await browser.close().catch(() => {});
  }
});

test('a context that reports HeadlessChrome leaks sec-ch-ua and the userAgentData brands', async () => {
  // Headless Chromium builds name themselves HeadlessChrome in sec-ch-ua and
  // userAgentData. Real Chrome does not always, so this stands in for such a
  // build: a context set up without preparePortalContext that reports it. The
  // automation flag is kept so the test isolates the sec-ch-ua / brands leak.
  const browser = await launchChrome({ args: ['--disable-blink-features=AutomationControlled'] });
  const leakyContext = async (context) => {
    await context.setExtraHTTPHeaders({ 'sec-ch-ua': '"HeadlessChrome";v="149", "Chromium";v="149", "Not)A;Brand";v="24"' });
    await context.addInitScript(() => {
      const brands = [{ brand: 'HeadlessChrome', version: '149' }, { brand: 'Chromium', version: '149' }];
      Object.defineProperty(NavigatorUAData.prototype, 'brands', { get: () => brands });
      NavigatorUAData.prototype.getHighEntropyValues = async () => ({ brands, fullVersionList: brands });
    });
  };
  try {
    const result = await checkPortalIdentity({ browser, prepareContext: leakyContext });
    assert.equal(result.ok, false);
    const names = surfaces(result.leaks);
    assert.ok(names.includes('sec-ch-ua header'), names.join(', '));
    assert.ok(names.includes('navigator.userAgentData.brands'), names.join(', '));
    assert.ok(names.includes('getHighEntropyValues(fullVersionList)'), names.join(', '));
    // Each leak carries the offending value, and the UA itself is still plain Chrome.
    assert.ok(result.leaks.find((l) => l.surface === 'sec-ch-ua header').value.includes('HeadlessChrome'));
    assert.ok(!names.includes('User-Agent header'));
    assert.ok(!names.includes('navigator.webdriver'));
    assert.ok(!names.includes('cs_env probe'));
  } finally {
    await browser.close().catch(() => {});
  }
});

test('a browser launched without the automation flag leaks webdriver and cs_env', async () => {
  const browser = await launchChrome();
  try {
    const result = await checkPortalIdentity({ browser });
    assert.equal(result.ok, false);
    const names = surfaces(result.leaks);
    assert.ok(names.includes('navigator.webdriver'), names.join(', '));
    assert.ok(names.includes('cs_env probe'), names.join(', '));
    assert.equal(result.leaks.find((l) => l.surface === 'cs_env probe').value, 'wd');
  } finally {
    await browser.close().catch(() => {});
  }
});

test('the check only talks to a local server and cleans up its context', async () => {
  const browser = await chromium.launch(portalLaunchOptions({}));
  try {
    const urls = [];
    const origNewContext = browser.newContext.bind(browser);
    browser.newContext = async (opts) => {
      const context = await origNewContext(opts);
      context.on('request', (r) => urls.push(r.url()));
      return context;
    };
    await checkPortalIdentity({ browser });
    assert.ok(urls.length >= 3);
    for (const u of urls) assert.match(u, /^http:\/\/127\.0\.0\.1:\d+\//, u);
    assert.equal(browser.contexts().length, 0);
  } finally {
    await browser.close().catch(() => {});
  }
});
