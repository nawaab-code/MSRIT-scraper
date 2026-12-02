/**
 * The portal's login security code: the library reads the image, hands it to
 * the caller's `onSecurityCode` function, and types the answer into the form.
 *
 * The portal is a fixture page that mimics the form (`#cs_cap_box`, input
 * `cs_cap`), served to a real Chrome page. The images are fixture bytes and
 * the answers are fixed strings.
 */
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { launchChrome, FAST_TIMINGS } = require('./helpers/browser');
const { PlaywrightPortalSession } = require('../src/playwrightSession');
const { PortalSecurityCodeError } = require('../src/errors');
const securityCode = require('../src/securityCode');
const fixtures = require('./fixtures/portalPages');

const ANSWER = 'AB12C';
const IMAGE_A = Buffer.from('fixture-security-code-image-A').toString('base64');
const IMAGE_B = Buffer.from('fixture-security-code-image-B').toString('base64');
const BASE_URL = 'https://parents.msrit.edu/**';
const USN = '1XX00XX000';

function loginPage({ withCode = true, image = IMAGE_A, imgSrc, usnValue = USN } = {}) {
  const src = imgSrc || `data:image/jpeg;base64,${image}`;
  return `<!doctype html><html><body>
<form method="post" action="index.php">
<input type="text" name="username" placeholder="USN" value="${usnValue}">
<select id="dd" name="dd"><option value="">--</option><option>01</option></select>
<select id="mm" name="mm"><option value="">--</option><option>01</option></select>
<select id="yyyy" name="yyyy"><option value="">--</option><option>2000</option></select>
${withCode ? `<div id="cs_cap_box"><img alt="Security code" width="160" height="56" src="${src}"><a id="cs_cap_new" href="#">New code</a>
<input id="cs_cap" name="cs_cap" maxlength="5" type="text"></div>` : ''}
<button type="submit">Login</button>
</form></body></html>`;
}

const secondFactorStep = `<!doctype html><html><body><button>Switch Theme</button>
<form method="post" action="index.php"><input type="hidden" name="step" value="2">
<select id="id-type-select"><option value="1">Father Mobile</option><option value="2">Mother Mobile</option><option value="3">ABC ID</option></select>
<input class="digit-input"><input class="digit-input"><input class="digit-input"><input class="digit-input">
<button id="btn-submit" type="submit">Submit</button></form></body></html>`;

let browser;
let page;
before(async () => { browser = await launchChrome(); });
after(async () => { await browser?.close().catch(() => {}); });
// The relay the test has made, if any: session() hands it to the sessions it builds, the way a stage run does.
let currentRelay = null;
beforeEach(async () => { await page?.close().catch(() => {}); page = await browser.newPage(); currentRelay = null; });

/**
 * A fixture portal. `codes` is the answer it accepts; `images` is the image it shows
 * on each fresh login form (the last repeats). Returns what it saw.
 */
async function servePortal({ withCode = true, accepted = ANSWER, images = [IMAGE_A, IMAGE_B], clearUsnAfterReject = true, imgSrc } = {}) {
  const seen = { posts: [], gets: 0, shown: 0 };
  await page.route(BASE_URL, async (route) => {
    const request = route.request();
    const respond = (body) => route.fulfill({ status: 200, contentType: 'text/html', body });
    if (request.method() === 'GET') {
      seen.gets++;
      seen.shown++;
      return respond(loginPage({ withCode, image: images[0], imgSrc }));
    }
    const form = new URLSearchParams(request.postData() || '');
    seen.posts.push(Object.fromEntries(form));
    if (form.get('step') === '2') return respond(fixtures.dashboard);
    if (!withCode) return respond(secondFactorStep);
    if (form.get('cs_cap') === accepted) return respond(secondFactorStep);
    // A wrong code: the portal re-renders the form with a new image, and with the USN cleared.
    seen.shown++;
    return respond(loginPage({ withCode: true, image: images[Math.min(seen.shown - 1, images.length - 1)], usnValue: clearUsnAfterReject ? '' : USN }));
  });
  return seen;
}


/**
 * A security code provider. `codes` are the answers in order (the last repeats).
 * Records every request it gets and every outcome it is told about.
 */
function provider(...codes) {
  const state = { requests: [], outcomes: [] };
  state.onSecurityCode = async (request) => {
    state.requests.push({ image: request.image, mime: request.mime, attempt: request.attempt, maxAttempts: request.maxAttempts, signal: request.signal });
    return codes[Math.min(request.attempt - 1, codes.length - 1)];
  };
  state.onSecurityCodeOutcome = async ({ attempt, outcome }) => { state.outcomes.push({ attempt, outcome }); };
  return state;
}

function session(options = {}) {
  const logs = [];
  const s = new PlaywrightPortalSession({
    usn: USN, dob: { dd: '01', mm: '01', yyyy: '2000' }, secondFactor: { type: 'father_mobile', value: '1234' },
    log: (level, msg) => logs.push([level, msg]), timings: FAST_TIMINGS, ...options,
  });
  s.page = page;
  s.captureDiagnosticSnapshot = options.keepSnapshot ? PlaywrightPortalSession.prototype.captureDiagnosticSnapshot : async () => {};
  return { login: () => s.login(), logs, session: s, snapshot: (label) => PlaywrightPortalSession.prototype.captureDiagnosticSnapshot.call(s, label) };
}

test('no code box: the login is unchanged and the provider is never called', async () => {
  const seen = await servePortal({ withCode: false });
  const p = provider(ANSWER);
  await session(p).login();
  assert.equal(seen.posts.length, 2, 'credentials, then the second factor');
  assert.equal(seen.posts[0].cs_cap, undefined);
  assert.deepEqual(p.requests, []);
  assert.deepEqual(p.outcomes, []);
});

test('no code box and no provider: still the unchanged login', async () => {
  await servePortal({ withCode: false });
  await session().login();
});

test('accepted first try: the image goes out, the answer is typed, the outcome is accepted', async () => {
  const seen = await servePortal();
  const p = provider(ANSWER);
  const { login, logs } = session(p);
  await login();

  assert.equal(p.requests.length, 1);
  assert.deepEqual({ ...p.requests[0], signal: undefined }, { image: IMAGE_A, mime: 'image/jpeg', attempt: 1, maxAttempts: 3, signal: undefined });
  assert.equal(seen.posts[0].cs_cap, ANSWER, 'the submitted code went into #cs_cap');
  assert.equal(seen.posts[0].username, USN);
  assert.deepEqual(p.outcomes, [{ attempt: 1, outcome: 'accepted' }]);
  const all = JSON.stringify(logs);
  assert.ok(!all.includes(ANSWER) && !all.includes(IMAGE_A), 'neither the code nor the image is logged');
});

test('a code image that is not a data URL is sent as an element screenshot', async () => {
  await page.route('https://parents.msrit.edu/captcha.png', (route) => route.fulfill({ status: 200, contentType: 'image/png', body: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==', 'base64') }));
  await servePortal({ imgSrc: 'https://parents.msrit.edu/captcha.png' });
  const p = provider(ANSWER);
  await session(p).login();
  assert.equal(p.requests[0].mime, 'image/png');
  assert.ok(Buffer.from(p.requests[0].image, 'base64').subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47])), 'a PNG screenshot');
  assert.deepEqual(p.outcomes.map((o) => o.outcome), ['accepted']);
});

test('rejected then accepted: a new image, USN and DOB refilled, the second request is attempt 2', async () => {
  const seen = await servePortal();
  const p = provider('WRONG', ANSWER);
  await session(p).login();

  assert.equal(p.requests.length, 2);
  assert.equal(p.requests[0].image, IMAGE_A);
  assert.equal(p.requests[1].image, IMAGE_B, 'the new image after a wrong code');
  assert.deepEqual(p.requests.map((r) => r.attempt), [1, 2]);
  assert.deepEqual(p.outcomes, [{ attempt: 1, outcome: 'rejected' }, { attempt: 2, outcome: 'accepted' }]);
  assert.equal(seen.posts[0].cs_cap, 'WRONG');
  assert.equal(seen.posts[1].cs_cap, ANSWER);
  assert.equal(seen.posts[1].username, USN, 'the portal cleared the USN; it was filled again');
  assert.equal(seen.posts[1].dd, '01');
  assert.equal(seen.posts[1].yyyy, '2000');
});

test('too many wrong: fails after the last attempt, never retryable, never "wrong USN/DOB"', async () => {
  const seen = await servePortal({ accepted: 'NEVER' });
  const p = provider('WRONG');
  await assert.rejects(session({ ...p, securityCode: { maxAttempts: 2 } }).login(), (err) => {
    assert.ok(err instanceof PortalSecurityCodeError);
    assert.equal(err.reason, 'too_many_wrong');
    assert.equal(err.code, 'security_code_too_many_wrong');
    assert.equal(err.retryable, false);
    assert.equal(err.rateLimited, false);
    assert.ok(!/USN|DOB/.test(err.message));
    return true;
  });
  assert.equal(p.requests.length, 2);
  assert.deepEqual(p.outcomes.map((o) => o.outcome), ['rejected', 'rejected']);
  assert.equal(seen.posts.length, 2, 'no submit past the last attempt');
});

test('three attempts by default', () => {
  assert.equal(securityCode.DEFAULT_MAX_ATTEMPTS, 3);
});

test('a provider that gives up ends the login with its own error and nothing is submitted', async () => {
  const seen = await servePortal();
  const p = provider(ANSWER);
  p.onSecurityCode = async () => { throw new PortalSecurityCodeError('timeout'); };
  await assert.rejects(session(p).login(), (err) => err instanceof PortalSecurityCodeError && err.reason === 'timeout');
  assert.equal(seen.posts.length, 0, 'nothing was submitted to the portal');
  assert.deepEqual(p.outcomes, [{ attempt: 1, outcome: 'abandoned' }]);
});

test('a provider may abstain without typing or submitting a code', async () => {
  const seen = await servePortal();
  const p = provider(null);
  await assert.rejects(session(p).login(), {
    name: 'PortalSecurityCodeError',
    reason: 'abstained',
    code: 'security_code_abstained',
  });
  assert.equal(seen.posts.length, 0);
  assert.equal(await page.locator('#cs_cap').inputValue(), '');
  assert.deepEqual(p.outcomes, [{ attempt: 1, outcome: 'abandoned' }]);
});

test('an abort while an uncooperative provider is waiting prevents the code from being typed', async () => {
  const seen = await servePortal();
  const controller = new AbortController();
  const cancelled = new Error('synthetic caller cancellation');
  const p = provider(ANSWER);
  p.onSecurityCode = async () => {
    controller.abort(cancelled);
    return ANSWER;
  };
  await assert.rejects(session({ ...p, signal: controller.signal }).login(), (error) => error === cancelled);
  assert.equal(seen.posts.length, 0);
  assert.equal(await page.locator('#cs_cap').inputValue(), '');
  assert.deepEqual(p.outcomes, [{ attempt: 1, outcome: 'abandoned' }]);
});

test('any other error from the provider ends the login unchanged', async () => {
  await servePortal();
  const p = provider(ANSWER);
  const failure = new Error('the person closed the window');
  p.onSecurityCode = async () => { throw failure; };
  await assert.rejects(session(p).login(), (err) => err === failure);
});

test('a code box and no provider fails with no_provider and submits nothing', async () => {
  const seen = await servePortal();
  await assert.rejects(session().login(), (err) => err instanceof PortalSecurityCodeError && err.reason === 'no_provider' && err.code === 'security_code_no_provider');
  assert.equal(seen.posts.length, 0);
});

test('a failing outcome report does not break the login', async () => {
  await servePortal();
  const p = provider(ANSWER);
  p.onSecurityCodeOutcome = async () => { throw new Error('report failed'); };
  const { login, logs } = session(p);
  await login();
  assert.ok(logs.some(([level, msg]) => level === 'WARN' && /report failed/.test(msg)));
});

test('an aborted signal stops the login before asking for a code, and reaches the provider', async () => {
  await servePortal();
  const controller = new AbortController();
  const p = provider(ANSWER);
  await session({ ...p, signal: controller.signal }).login();
  assert.equal(p.requests[0].signal, controller.signal);

  await servePortal();
  const aborted = new AbortController();
  aborted.abort();
  const q = provider(ANSWER);
  await assert.rejects(session({ ...q, signal: aborted.signal }).login(), (err) => err.name === 'AbortError');
  assert.deepEqual(q.requests, []);
});

test('a code box that renders late is still seen', async () => {
  await page.route(BASE_URL, (route) => route.fulfill({ status: 200, contentType: 'text/html', body: loginPage({ withCode: false }).replace('</body>', `<script>setTimeout(() => { document.querySelector('form').insertAdjacentHTML('afterbegin', '<div id="cs_cap_box"><img src="data:image/jpeg;base64,${IMAGE_A}"><input id="cs_cap" name="cs_cap"></div>'); }, 400);</script></body>`) }));
  // The Login button is visible at once; the box shows 400 ms later. A plain button-only wait would miss it.
  await page.goto('https://parents.msrit.edu/newparents/index.php');
  assert.equal(await securityCode.hasSecurityCodeBox(page), false, 'a plain form answers at once');
  await page.waitForSelector('#cs_cap_box');
  assert.equal(await securityCode.hasSecurityCodeBox(page), true);
});

test('failure snapshots are written only into the diagnostics directory, and keep no image', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'msrit-diag-test-'));
  const png = () => fs.readdirSync(dir).filter((f) => f.endsWith('.png'));
  const html = () => fs.readdirSync(dir).filter((f) => f.endsWith('.html'));
  try {
    await servePortal();
    await page.goto('https://parents.msrit.edu/newparents/index.php');
    await session({ diagnosticsDir: dir, keepSnapshot: true }).snapshot('code_box');
    assert.equal(png().length, 0, 'no screenshot while the code box is up');
    assert.equal(html().length, 1);
    assert.ok(!fs.readFileSync(path.join(dir, html()[0]), 'utf8').includes(IMAGE_A), 'the image is not in the saved HTML');

    // After a code was entered, even a page without the box gets no screenshot.
    await page.route(BASE_URL, (route) => route.fulfill({ status: 200, contentType: 'text/html', body: '<html><body>after</body></html>' }));
    await page.goto('https://parents.msrit.edu/newparents/index.php?x');
    const entered = session({ diagnosticsDir: dir, keepSnapshot: true });
    entered.session.securityCodeRelayed = true;
    await entered.snapshot('entered');
    assert.equal(png().length, 0);

    // Otherwise the screenshot is kept.
    await session({ diagnosticsDir: dir, keepSnapshot: true }).snapshot('plain');
    assert.equal(png().length, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('without a diagnostics directory nothing is written', async () => {
  const before = fs.readdirSync(process.cwd());
  await servePortal();
  await page.goto('https://parents.msrit.edu/newparents/index.php');
  await session({ keepSnapshot: true }).snapshot('nowhere');
  assert.deepEqual(fs.readdirSync(process.cwd()), before);
});

test('a missing security code during recovery to the dashboard fails the session', async () => {
  const context = await browser.newContext();
  const a = await context.newPage();
  await context.route(BASE_URL, (route) => route.fulfill({ status: 200, contentType: 'text/html', body: loginPage() }));
  try {
    // No provider: re-authenticating meets the code box and cannot answer it.
    const s = new PlaywrightPortalSession({ usn: USN, dob: { dd: '01', mm: '01', yyyy: '2000' }, secondFactor: { type: 'father_mobile', value: '1234' }, log: () => {} });
    s.page = a;
    await assert.rejects(s.recoverToDashboard(), (err) => err instanceof PortalSecurityCodeError && err.reason === 'no_provider');
  } finally {
    await context.close();
  }
});

test('a login that ends after the code went in but before the portal answered is abandoned', async () => {
  await servePortal();
  const p = provider(ANSWER);
  const crash = new Error('browser closed');
  await page.goto('https://parents.msrit.edu/newparents/index.php');
  await assert.rejects(
    securityCode.loginWithSecurityCode({
      page, log: () => {}, fillLoginForm: async () => {}, submitLoginForm: async () => { throw crash; },
      onSecurityCode: p.onSecurityCode, onSecurityCodeOutcome: p.onSecurityCodeOutcome, maxAttempts: 3,
    }),
    crash,
  );
  assert.deepEqual(p.outcomes, [{ attempt: 1, outcome: 'abandoned' }]);
});
