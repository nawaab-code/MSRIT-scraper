/**
 * The portal's "Login not allowed" browser-identity block must be its own
 * failure (`portal_identity_blocked`), treated as the portal turning the
 * browser away, never as an unrecognised layout and never as wrong
 * credentials. Fixtures are hand-built, with no student data.
 */
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { launchChrome, FAST_TIMINGS } = require('./helpers/browser');
const { isNetworkBlockPage, isIdentityBlockPage, readIdentityBlock, throwIfIdentityBlocked } = require('../src/identityBlock');
const { PortalNetworkBlockedError, PortalIdentityBlockedError, PortalUnreachableError, PortalAuthError, PortalCompatibilityError, PORTAL_UNREACHABLE_MESSAGE, asPortalError } = require('../src/errors');
const fixtures = require('./fixtures/portalPages');

let browser;
let page;
before(async () => { browser = await launchChrome(); page = await browser.newPage(); });
after(async () => { await browser?.close().catch(() => {}); });

test('the block page is recognised by its title or its text', () => {
  assert.equal(isIdentityBlockPage({ title: 'Login not allowed' }), true);
  assert.equal(isIdentityBlockPage({ text: 'This portal cannot be used from third-party apps. Please open it in Chrome or Safari.' }), true);
  assert.equal(isIdentityBlockPage({ title: '403 Forbidden', text: 'This portal cannot be used from third-party apps.' }), true);
});

test('ordinary portal pages are not mistaken for it', async () => {
  assert.equal(isIdentityBlockPage({ title: 'Parents Portal', text: 'Login with your USN' }), false);
  assert.equal(isIdentityBlockPage({}), false);
  for (const html of [fixtures.dashboard, fixtures.dashboardNoCourses, fixtures.loginForm, fixtures.secondFactorForm, fixtures.unrecognizedPage]) {
    await page.setContent(html);
    assert.equal(await readIdentityBlock(page), false);
  }
});

test('the block page fixture is read from a real page', async () => {
  await page.setContent(fixtures.identityBlockPage);
  assert.equal(await readIdentityBlock(page), true);
});

test('a closed page is never reported as blocked and never throws', async () => {
  const other = await browser.newPage();
  await other.close();
  assert.equal(await readIdentityBlock(other), false);
});

test('throwIfIdentityBlocked logs one ERROR naming the step, then throws the identity-block error', async () => {
  await page.setContent(fixtures.identityBlockPage);
  const lines = [];
  await assert.rejects(throwIfIdentityBlocked(page, (level, msg) => lines.push([level, msg]), 'the login submit'), (err) => {
    assert.ok(err instanceof PortalIdentityBlockedError);
    assert.equal(err.kind, 'portal_identity_blocked');
    return true;
  });
  assert.equal(lines.length, 1);
  assert.equal(lines[0][0], 'ERROR');
  assert.match(lines[0][1], /Portal browser-identity block at the login submit/);
  assert.doesNotMatch(lines[0][1], /docs\/|runbook/i, 'no pointer to documents this repository does not have');
  assert.doesNotMatch(lines[0][1], /dashboard|layout may have changed/i);
});

test('throwIfIdentityBlocked leaves every other page alone', async () => {
  const lines = [];
  for (const html of [fixtures.loginForm, fixtures.unrecognizedPage, fixtures.dashboard]) {
    await page.setContent(html);
    await throwIfIdentityBlocked(page, (...a) => lines.push(a), 'the login page');
  }
  assert.deepEqual(lines, []);
});

test('it counts as the portal turning the browser away: unreachable-shaped, not an auth or layout error', () => {
  const err = new PortalIdentityBlockedError(new Error('x'));
  assert.ok(err instanceof PortalUnreachableError);
  assert.ok(!(err instanceof PortalAuthError));
  assert.ok(!(err instanceof PortalCompatibilityError));
  assert.equal(err.rateLimited, true);
  assert.equal(err.message, PORTAL_UNREACHABLE_MESSAGE);
  assert.equal(err.code, 'portal_identity_blocked');
  assert.equal(asPortalError(err), err);
});

// Every login step must raise it. These drive the real login() against a real
// browser page whose portal requests are answered
// from fixtures; no network is touched.
const BASE_URL = 'https://parents.msrit.edu/**';

/** Answers each portal request with the next of `responses` (the last repeats). */
async function servePortal(responses) {
  let i = 0;
  await page.route(BASE_URL, (route) => {
    const { status = 200, body } = responses[Math.min(i++, responses.length - 1)];
    return route.fulfill({ status, contentType: 'text/html', body });
  });
}
const verificationForm = fixtures.secondFactorForm;

const scenarios = {
  'a 403 block served as the login page (nothing to fill)': { responses: [{ status: 403, body: fixtures.identityBlockPage }], where: /the login page/ },
  'a block after the first submit (verification step never appears)': { responses: [{ body: fixtures.loginForm }, { body: fixtures.identityBlockPage }], where: /the login submit/ },
  'a block after the verification submit': { responses: [{ body: fixtures.loginForm }, { body: verificationForm }, { body: fixtures.identityBlockPage }], where: /the verification submit/ },
};

function pipelineSession() {
  const { PlaywrightPortalSession } = require('../src/playwrightSession');
  const logs = [];
  const s = new PlaywrightPortalSession({ usn: '1XX00XX000', dob: { dd: '01', mm: '01', yyyy: '2000' }, secondFactor: { type: 'father_mobile', value: '1234' }, log: (level, msg) => logs.push([level, msg]), timings: FAST_TIMINGS });
  s.page = page;
  s.captureDiagnosticSnapshot = async (label) => { logs.push(['SNAPSHOT', label]); };
  return { login: () => s.login(), logs };
}

for (const [name, { responses, where }] of Object.entries(scenarios)) {
  test(`login: ${name} fails as identity-blocked`, async () => {
    const { login, logs } = pipelineSession();
    await servePortal(responses);
    const started = Date.now();
    await assert.rejects(login(), PortalIdentityBlockedError);
    assert.ok(Date.now() - started < 10_000, 'must not wait out a locator or dashboard timeout');
    assert.ok(logs.some(([l, m]) => l === 'ERROR' && where.test(m) ), 'one ERROR line names the step');
    assert.ok(!logs.some(([l]) => l === 'SNAPSHOT'), 'no layout or second-factor snapshot for a platform block');
    await page.unroute(BASE_URL);
  });
}

test('an unrecognised page after login is still dashboard_unrecognized, so real layout changes stay visible', async () => {
  const { login, logs } = pipelineSession();
  await servePortal([{ body: fixtures.loginForm }, { body: verificationForm }, { body: fixtures.unrecognizedPage }]);
  await assert.rejects(login(), PortalCompatibilityError);
  assert.ok(logs.some(([l, m]) => l === 'SNAPSHOT' && m === 'dashboard_unrecognized'));
  await page.unroute(BASE_URL);
});


test('network block recogniser matches title/body case-insensitively and rejects identity and login pages', () => {
  assert.equal(isNetworkBlockPage({ text: 'Access from this network is blocked for security. Please switch off VPN or Private Relay' }), true);
  assert.equal(isNetworkBlockPage({ title: 'ACCESS FROM THIS NETWORK IS BLOCKED' }), true);
  assert.equal(isNetworkBlockPage({ text: 'Please SWITCH OFF vpn' }), true);
  assert.equal(isNetworkBlockPage({ title: 'Login not allowed', text: 'This portal cannot be used from third-party apps.' }), false);
  assert.equal(isNetworkBlockPage({ title: 'Parents Portal', text: 'Login with your USN' }), false);
  assert.equal(isNetworkBlockPage({}), false);
});

for (const [name, makeLogin] of [['session', pipelineSession]]) {
  for (const [scenario, responses] of [
    ['login page', [{ status: 403, body: '<title>Forbidden</title><p>Access from this network is blocked for security. Please switch off VPN or Private Relay</p>' }]],
    ['login submit', [{ body: fixtures.loginForm }, { status: 403, body: '<p>Please switch off VPN</p>' }]],
    ['verification submit', [{ body: fixtures.loginForm }, { body: verificationForm }, { status: 403, body: '<title>Access from this network is blocked</title>' }]],
  ]) {
    test(`${name} session raises network outage at ${scenario} without waiting for form timeout`, async () => {
      const { login, logs } = makeLogin();
      await servePortal(responses);
      try {
        const started = Date.now();
        await assert.rejects(login(), err => {
          assert.ok(err instanceof PortalNetworkBlockedError);
          assert.ok(err instanceof PortalUnreachableError);
          assert.equal(err.kind, 'portal_network_blocked');
          assert.equal(err.rateLimited, true);
          assert.equal(err.message, PORTAL_UNREACHABLE_MESSAGE);
          return true;
        });
        assert.ok(Date.now() - started < 10000);
        const errors = logs.filter(([level]) => level === 'ERROR');
        assert.equal(errors.length, 1);
        assert.match(errors[0][1], /Portal network block at /);
        assert.doesNotMatch(errors[0][1], /docs\/|runbook/i);
      } finally { await page.unroute(BASE_URL); }
    });
  }
}
