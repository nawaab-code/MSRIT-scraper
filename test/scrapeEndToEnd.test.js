/**
 * scrape() from credentials to result document, against a fixture portal that
 * is served to the library's own browser context. It exercises the whole public
 * path: createSession, the login with a security code and a second factor, the
 * stages, and the result validated against the schema. Nothing touches the
 * real portal.
 */
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const Ajv2020 = require('ajv/dist/2020');
const addFormats = require('ajv-formats');
const fs = require('node:fs');
const path = require('node:path');
const { launchChrome, FAST_TIMINGS } = require('./helpers/browser');
const { scrape } = require('../src/scrape');
const { createSession } = require('../src/session');
const fixtures = require('./fixtures/portalPages');

const ANSWER = 'AB12C';
const IMAGE = Buffer.from('fixture-security-code-image').toString('base64');
const BASE_URL = 'https://parents.msrit.edu/**';
const USN = '1MS00XX000';
const CREDENTIALS = { usn: USN, dob: { dd: '01', mm: '01', yyyy: '2000' }, secondFactor: { type: 'father_mobile', value: '1234' } };

const loginPage = `<!doctype html><html><body><form method="post" action="index.php">
<input type="text" name="username" placeholder="USN">
<select id="dd" name="dd"><option>01</option></select><select id="mm" name="mm"><option>01</option></select><select id="yyyy" name="yyyy"><option>2000</option></select>
<div id="cs_cap_box"><img alt="Security code" src="data:image/jpeg;base64,${IMAGE}"><input id="cs_cap" name="cs_cap" type="text"></div>
<button type="submit">Login</button></form></body></html>`;
const secondFactor = `<!doctype html><html><body><button>Switch Theme</button><form method="post" action="index.php"><input type="hidden" name="step" value="2">
<select id="id-type-select"><option value="1">Father Mobile</option></select>
<input class="digit-input"><input class="digit-input"><input class="digit-input"><input class="digit-input">
<button id="btn-submit" type="submit">Submit</button></form></body></html>`;

let browser;
const seen = { posts: [] };
before(async () => { browser = await launchChrome(); });
after(async () => { await browser?.close().catch(() => {}); });

/** The browser the library is given: every context it makes is served the fixture portal. */
function portalBrowser({ accepted = ANSWER, detailStatus = 200 } = {}) {
  return new Proxy(browser, {
    get(target, prop) {
      if (prop === 'close') return async () => { throw new Error('the library must not close a browser it was given'); };
      if (prop !== 'newContext') return typeof target[prop] === 'function' ? target[prop].bind(target) : target[prop];
      return async (options) => {
        const context = await target.newContext(options);
        await context.route(BASE_URL, (route) => {
          const request = route.request();
          const url = new URL(request.url());
          const respond = (body, status = 200) => route.fulfill({ status, contentType: 'text/html', body });
          if (request.method() === 'POST') {
            const form = Object.fromEntries(new URLSearchParams(request.postData() || ''));
            seen.posts.push(form);
            if (form.step === '2') return respond(fixtures.dashboard);
            return respond(form.cs_cap === accepted ? secondFactor : loginPage);
          }
          const task = url.searchParams.get('task');
          if (task === 'attendencelist') return detailStatus === 200 ? respond(fixtures.attendanceDetail) : respond('', detailStatus);
          if (task === 'ciedetails') return respond(fixtures.cieDetail);
          if (task === 'studFee') return respond(fixtures.feeProfile);
          return respond(loginPage);
        });
        return context;
      };
    },
  });
}

const schemaDir = path.join(__dirname, '..', 'schema');
function validateResult(document) {
  const ajv = new Ajv2020({ strict: true, allErrors: true });
  addFormats(ajv);
  const schemas = fs.readdirSync(schemaDir).filter((n) => n.endsWith('.schema.json')).map((n) => JSON.parse(fs.readFileSync(path.join(schemaDir, n), 'utf8')));
  schemas.forEach((s) => ajv.addSchema(s));
  const validate = ajv.getSchema(schemas.find((s) => s.title === 'Scrape result').$id);
  assert.equal(validate(document), true, ajv.errorsText(validate.errors));
}

test('credentials in, schema-shaped result out, with the security code answered by the caller', async () => {
  seen.posts.length = 0;
  const requests = [];
  const stages = [];
  const result = await scrape({
    credentials: CREDENTIALS,
    browser: portalBrowser(),
    timings: FAST_TIMINGS,
    stages: ['dashboard', 'fee_profile', 'academics'],
    onSecurityCode: async (request) => { requests.push(request); return ANSWER; },
    onStage: (stage) => stages.push(stage),
  });

  assert.deepEqual(result.errors, []);
  assert.equal(result.schema_version, 1);
  assert.equal(result.student.usn, USN);
  assert.equal(result.courses.length, 2);
  assert.equal(result.fee_profile.email, 'student@example.com');
  assert.equal(result.academics.courses.length, 2);
  assert.equal(result.academics.courses[0].attendance.records.length, 3);
  assert.deepEqual(stages, ['login', 'dashboard', 'fee_profile', 'academics']);
  validateResult(result);

  assert.equal(requests.length, 1);
  assert.equal(requests[0].image, IMAGE);
  assert.equal(requests[0].mime, 'image/jpeg');
  // The code and the credentials went to the portal's form and nowhere else.
  assert.equal(seen.posts[0].cs_cap, ANSWER);
  assert.equal(seen.posts[0].username, USN);
  assert.ok(!JSON.stringify(result).includes(ANSWER), 'the code is not in the result');
  assert.ok(!JSON.stringify(result).includes('1234'), 'the second factor is not in the result');
});

test('a portal that keeps rejecting the code is a login error in the document, not an exception', async () => {
  const result = await scrape({
    credentials: CREDENTIALS,
    browser: portalBrowser({ accepted: 'NEVER' }),
    timings: FAST_TIMINGS,
    stages: ['dashboard'],
    securityCode: { maxAttempts: 2 },
    onSecurityCode: async () => 'WRONG',
  });
  assert.deepEqual(result.errors.map((e) => [e.stage, e.code]), [['login', 'security_code_too_many_wrong']]);
  assert.equal(result.student, undefined);
  validateResult(result);
});

test('without onSecurityCode the login fails with no_provider and sends nothing to the portal', async () => {
  seen.posts.length = 0;
  const result = await scrape({ credentials: CREDENTIALS, browser: portalBrowser(), timings: FAST_TIMINGS, stages: ['dashboard'] });
  assert.deepEqual(result.errors.map((e) => e.code), ['security_code_no_provider']);
  assert.deepEqual(seen.posts, []);
});

test('a session built on a browser it was given leaves that browser running', async () => {
  const session = await createSession({ credentials: CREDENTIALS, browser: portalBrowser(), timings: FAST_TIMINGS, onSecurityCode: async () => ANSWER });
  const dashboard = await session.readDashboard();
  assert.equal(dashboard.courses.length, 2);
  await session.close(); // the proxy's close() would throw if the library closed the browser
  await session.close(); // and closing twice is harmless
  assert.equal(browser.isConnected(), true);
});

test('an aborted signal closes the session', async () => {
  const controller = new AbortController();
  const session = await createSession({ credentials: CREDENTIALS, browser: portalBrowser(), timings: FAST_TIMINGS, signal: controller.signal });
  controller.abort();
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.equal(session.closed, true);
});
