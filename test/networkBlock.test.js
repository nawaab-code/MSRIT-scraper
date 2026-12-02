const { test } = require('node:test');
const assert = require('node:assert/strict');
const { isNetworkBlockPage, throwIfNetworkBlocked } = require('../src/identityBlock');
const { PortalNetworkBlockedError, PortalUnreachableError, PORTAL_UNREACHABLE_MESSAGE } = require('../src/errors');
const { PlaywrightPortalSession } = require('../src/playwrightSession');

const blocked = { title: '403 Forbidden', text: 'Access from this network is blocked for security. Please switch off VPN or Private Relay' };

test('network block recognises title/body case-insensitively, excluding identity block and login', () => {
  for (const snapshot of [blocked, { title: 'ACCESS FROM THIS NETWORK IS BLOCKED' }, { text: 'Please SWITCH OFF vpn' }]) {
    assert.equal(isNetworkBlockPage(snapshot), true);
  }
  for (const snapshot of [{}, { title: 'Login not allowed', text: 'This portal cannot be used from third-party apps.' }, { title: 'Parents Portal', text: 'Login with your USN' }]) {
    assert.equal(isNetworkBlockPage(snapshot), false);
  }
});

test('network guard logs one ERROR and raises the existing unreachable taxonomy', async () => {
  const lines = [];
  await assert.rejects(throwIfNetworkBlocked({ evaluate: async () => blocked }, (...line) => lines.push(line), 'the login page'), err => {
    assert.ok(err instanceof PortalNetworkBlockedError);
    assert.ok(err instanceof PortalUnreachableError);
    assert.equal(err.kind, 'portal_network_blocked');
    assert.equal(err.rateLimited, true);
    assert.equal(err.message, PORTAL_UNREACHABLE_MESSAGE);
    return true;
  });
  assert.equal(lines.length, 1);
  assert.equal(lines[0][0], 'ERROR');
  assert.match(lines[0][1], /Portal network block at the login page/);
  assert.doesNotMatch(lines[0][1], /docs\/|runbook/i);
});

test('session fails immediately after navigation before asking for a textbox on a network block', async () => {
  let navigated = false;
  const session = new PlaywrightPortalSession({ usn: 'FIXTURE', dob: { dd: '01', mm: '01', yyyy: '2000' }, secondFactor: { type: 'father_mobile', value: '1234' }, log: () => {} });
  session.page = {
    goto: async () => { navigated = true; },
    evaluate: async () => { assert.equal(navigated, true); return blocked; },
    getByRole: () => { assert.fail('must not wait for login fields'); },
  };
  await assert.rejects(session.login(), PortalNetworkBlockedError);
});
