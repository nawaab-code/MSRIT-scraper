/**
 * Recognises the portal's "Login not allowed" page.
 *
 * When the portal does not accept a browser it answers with a tiny page (a few
 * hundred bytes) titled "Login not allowed": "This portal cannot be used from
 * third-party apps. Please open it in Chrome or Safari." plus a "Back to
 * login" link. The same text comes back as an HTTP 403 when the login page
 * itself is refused. The page has no auth form and no dashboard chrome, so
 * without a check for it the failure would look like an unrecognised layout.
 */
const { PortalNetworkBlockedError, PortalIdentityBlockedError } = require('./errors');

const BLOCK_TITLE = /^\s*login not allowed\s*$/i;
const BLOCK_TEXT = /portal cannot be used from third-party apps/i;

/** True when a page's title or visible text is the portal's identity-block page. */
function isIdentityBlockPage({ title = '', text = '' } = {}) {
  return BLOCK_TITLE.test(String(title)) || BLOCK_TEXT.test(String(text));
}

/** Reads the current page and says whether it is the block page. Never throws. */
async function readIdentityBlock(page) {
  const snapshot = await page.evaluate(() => ({
    title: document.title || '',
    text: document.body ? document.body.innerText : '',
  })).catch(() => null);
  return snapshot ? isIdentityBlockPage(snapshot) : false;
}

/** True when the portal explicitly refuses the network, in its title or body. */
function isNetworkBlockPage({ title = '', text = '' } = {}) {
  return /access from this network is blocked|switch off VPN/i.test(`${title} ${text}`);
}

async function throwIfNetworkBlocked(page, log, step) {
  const snapshot = await page.evaluate(() => ({
    title: document.title || '',
    text: document.body ? document.body.innerText : '',
  })).catch(() => null);
  if (!snapshot || !isNetworkBlockPage(snapshot)) return;
  log('ERROR', `Portal network block at ${step}: the portal refuses this network (VPN or proxy page).`);
  throw new PortalNetworkBlockedError(new Error(`portal network block at ${step}`));
}

/** Checks both block pages at each login checkpoint and throws the matching error. */
async function throwIfIdentityBlocked(page, log, step) {
  await throwIfNetworkBlocked(page, log, step);
  if (!(await readIdentityBlock(page))) return;
  log('ERROR', `Portal browser-identity block at ${step}: the portal returned its "Login not allowed" page ("This portal cannot be used from third-party apps"). This is not a credentials problem: the portal is refusing this browser.`);
  throw new PortalIdentityBlockedError(new Error(`portal identity block at ${step}`));
}

module.exports = { isNetworkBlockPage, throwIfNetworkBlocked, isIdentityBlockPage, readIdentityBlock, throwIfIdentityBlocked };
