/**
 * Coverage for the login-success check: a logged-in dashboard is recognised
 * whether or not the student has any courses registered, and the login and
 * second-factor forms are never mistaken for it.
 *
 * The key case is `dashboardNoCourses`: a logged-in dashboard with zero
 * `task=attendencelist` links on it must count as logged in.
 *
 * Run with: node --test test/
 */
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { launchChrome } = require('./helpers/browser');
const { waitForDashboard, readDashboardState } = require('../src/dashboardReady');
const fixtures = require('./fixtures/portalPages');

let browser;
let page;

before(async () => {
  browser = await launchChrome();
  page = await browser.newPage();
});

after(async () => {
  await browser?.close().catch(() => {});
});

test('a dashboard with courses is recognized', async () => {
  await page.setContent(fixtures.dashboard);
  const state = await waitForDashboard(page, { timeout: 2_000 });
  assert.equal(state.ok, true);
  assert.equal(state.onAuthForm, false);
  assert.ok(state.signals.includes('fee_link'));
  assert.ok(state.signals.includes('usn_header'));
});

test('a dashboard with every course removed is still recognized as logged in', async () => {
  await page.setContent(fixtures.dashboardNoCourses);
  // The precondition that broke the old check: not one course link exists.
  assert.equal(await page.locator('a[href*="task=attendencelist"]').count(), 0);

  const state = await waitForDashboard(page, { timeout: 2_000 });
  assert.equal(state.ok, true, 'an empty course list must not read as a failed login');
  assert.equal(state.onAuthForm, false);
  assert.deepEqual(state.signals, ['fee_link', 'usn_header', 'theme_switch']);
});

test('the USN/DOB login form is reported as a rejected login, not a layout change', async () => {
  await page.setContent(fixtures.loginForm);
  const state = await waitForDashboard(page, { timeout: 1_000 });
  assert.equal(state.ok, false);
  assert.equal(state.onAuthForm, true);
});

test('the second-factor form is reported as a rejected login even though it renders dashboard chrome', async () => {
  await page.setContent(fixtures.secondFactorForm);
  const state = await readDashboardState(page);
  // It carries a USN and the theme switcher — a signals-only check would
  // wrongly call this a successful login.
  assert.ok(state.signals.length > 0);
  assert.equal(state.onAuthForm, true);

  const waited = await waitForDashboard(page, { timeout: 1_000 });
  assert.equal(waited.ok, false);
  assert.equal(waited.onAuthForm, true);
});

test('an unrecognized page is a layout problem, not a credential problem', async () => {
  await page.setContent(fixtures.unrecognizedPage);
  const state = await waitForDashboard(page, { timeout: 1_000 });
  assert.equal(state.ok, false);
  assert.equal(state.onAuthForm, false, 'nothing here should be blamed on the credentials');
  assert.deepEqual(state.signals, []);
});

test('waitForDashboard settles once the dashboard replaces the auth form', async () => {
  await page.setContent(fixtures.loginForm);
  const pending = waitForDashboard(page, { timeout: 5_000, pollMs: 100 });
  await page.setContent(fixtures.dashboardNoCourses);
  assert.equal((await pending).ok, true);
});
