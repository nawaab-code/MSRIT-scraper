/**
 * Dashboard-ready detection.
 *
 * A course link (`a[href*="task=attendencelist"]`) is not used as proof of a
 * successful login: it is the one piece of the dashboard that is missing when
 * the college has cleared course registration between semesters, and a login
 * with no courses would then look the same as a rejected one.
 *
 * Anchor on portal chrome instead — three signals that are present whether
 * or not the student has any courses registered:
 *
 *   1. `fee_link`    — the FEE nav link (`task=studFee`), which the FEE/profile
 *                      scrape already depends on being there.
 *   2. `usn_header`  — the USN rendered in the dashboard header band.
 *   3. `theme_switch`— the portal's "Switch Theme" control.
 *
 * Any one of them is enough. What makes that safe is the negative check
 * that runs alongside: the login and second-factor forms have distinctive
 * controls (`#dd`, `#id-type-select`, the digit boxes), and while any of
 * those are on the page we are by definition NOT on the dashboard — which
 * is also how a genuinely rejected credential is told apart from a
 * portal whose layout is not recognised.
 */

const DASHBOARD_READY_TIMEOUT_MS = 30_000;
const DASHBOARD_POLL_MS = 500;

/**
 * Runs in the browser. Returns the dashboard signals present on the current
 * page and whether we're still sitting on one of the auth forms.
 */
function probeDashboardState() {
  const onAuthForm = Boolean(
    document.querySelector('#id-type-select') ||
    document.querySelector('input.digit-input') ||
    document.querySelector('#dd'),
  );

  const text = document.body ? document.body.innerText : '';
  const signals = [];
  if (document.querySelector('a[href*="task=studFee"]')) signals.push('fee_link');
  if (/\b\d[A-Z]{2}\d{2}[A-Z]+\d+\b/.test(text)) signals.push('usn_header');
  if (/switch\s*theme/i.test(text)) signals.push('theme_switch');

  return { onAuthForm, signals };
}

/** One-shot read of the current page's dashboard state. Never throws. */
async function readDashboardState(page) {
  return page.evaluate(probeDashboardState).catch(() => ({ onAuthForm: false, signals: [] }));
}

/**
 * Polls until the page looks like the dashboard, or the timeout expires.
 * Resolves either way — `ok` says which, and `onAuthForm` tells a caller
 * handling `ok: false` whether the portal actually rejected the
 * credentials (still on the verification form) or served something we
 * don't recognize (a layout change worth a diagnostic snapshot).
 *
 * @returns {Promise<{ok: boolean, onAuthForm: boolean, signals: string[]}>}
 */
async function waitForDashboard(page, { timeout = DASHBOARD_READY_TIMEOUT_MS, pollMs = DASHBOARD_POLL_MS } = {}) {
  const deadline = Date.now() + timeout;
  for (;;) {
    const state = await readDashboardState(page);
    if (!state.onAuthForm && state.signals.length > 0) return { ok: true, ...state };
    if (Date.now() >= deadline) return { ok: false, ...state };
    await page.waitForTimeout(pollMs);
  }
}

module.exports = {
  DASHBOARD_READY_TIMEOUT_MS,
  probeDashboardState,
  readDashboardState,
  waitForDashboard,
};
