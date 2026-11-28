/**
 * Playwright-driven session for the college portal: login (with the optional
 * security code and second factor), then reusable read methods, one browser
 * session exposing the pieces a stage needs (dashboard, fee profile,
 * attendance and CIE for a course, timetable, calendar, exam history, photo)
 * so several stages can share a single login. The optional Scrapling reader
 * reuses this authenticated session for academic details.
 */
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright-core');
const { PortalAuthError, PortalCompatibilityError, PortalSecurityCodeError, RateLimitedError } = require('./errors');
const { loginWithSecurityCode } = require('./securityCode');
const { throwIfIdentityBlocked } = require('./identityBlock');
const { describeProxy, launchPortalBrowser, portalContextOptions, preparePortalContext } = require('./browserIdentity');
const { installPortalPacing } = require('./pacing');
const { readDashboardState, waitForDashboard } = require('./dashboardReady');
const { weeksFromDayTables } = require('./timetableParse');
const { cleanCoeTitle, dateFromHeading, eventsFromMonths, yearIdFromHref } = require('./coeParse');
const { academicHistoryFromPage } = require('./examHistoryParse');
const { readAcademicPage } = require('./academicPage');
const { ScraplingReader } = require('./scraplingReader');
const { parseDashboardIdentity } = require('./dashboardIdentity');

const BASE = 'https://parents.msrit.edu/newparents';
/** Waits used while logging in (ms). `settleMs`: pause on a page with no reCAPTCHA field; `tokenTimeoutMs`: wait for the reCAPTCHA field to fill; `dashboardTimeoutMs`: wait for the dashboard after the last submit; `actionTimeoutMs`: Playwright's default action and navigation timeout. */
const DEFAULT_TIMINGS = Object.freeze({ settleMs: 4_000, tokenTimeoutMs: 20_000, dashboardTimeoutMs: 30_000, actionTimeoutMs: 120_000 });
/** A portal address fit for the logs: no query string (it can carry the signed `ksign`). */
function withoutQuery(url) {
  try { const u = new URL(url); return `${u.origin}${u.pathname}${u.search ? '?…' : ''}`; } catch { return '(unreadable address)'; }
}

// Maps the second factor type to the portal's <select id="id-type-select"> option value.
const SECOND_FACTOR_PORTAL_VALUE = {
  father_mobile: '1',
  mother_mobile: '2',
  abc_id: '3',
};

async function dismissModals(page) {
  await page.keyboard.press('Escape').catch(() => {});
  await page.evaluate(() => {
    document.querySelectorAll('.uk-modal.uk-open').forEach((m) => m.remove());
    document.documentElement.classList.remove('uk-modal-page');
    document.body.classList.remove('uk-modal-page');
  }).catch(() => {});
}

class PlaywrightPortalSession {
  /**
   * Everything the session needs arrives here; it reads nothing from the environment.
   *
   * @param {object} opts
   * @param {string} opts.usn
   * @param {{dd: string, mm: string, yyyy: string}} opts.dob
   * @param {{type: string, value: string}} opts.secondFactor
   * @param {Function} [opts.log]
   * @param {'navigation'|'auto'|'scrapling'} [opts.academicsMode]  how attendance and CIE pages are read: `navigation` clicks through in the one tab (default, no Python), `auto` reuses a second tab, `scrapling` reads over HTTP with the optional Python reader and falls back to `auto`
   * @param {{server: string, username?: string, password?: string}|null} [opts.proxy]  a Playwright `proxy` launch option
   * @param {boolean} [opts.headless]  run Chrome without a window (default true)
   * @param {import('playwright-core').Browser|null} [opts.browser]  an already-running browser to use; the session never closes it
   * @param {string|null} [opts.wsEndpoint]  connect to this running browser server instead of launching one
   * @param {{intervalMs?: number, jitterMs?: number, allResources?: boolean}|null} [opts.pacing]  request pacing; none by default
   * @param {{python?: string}} [opts.scrapling]  the optional Python reader
   * @param {string|null} [opts.diagnosticsDir]  where failure snapshots (page HTML, screenshot) go; none are written without it
   * @param {Function} [opts.onSecurityCode]  see ./securityCode.js
   * @param {Function} [opts.onSecurityCodeOutcome]  see ./securityCode.js
   * @param {{settleMs?: number, tokenTimeoutMs?: number, dashboardTimeoutMs?: number, actionTimeoutMs?: number}} [opts.timings]
   *   waits used during login, in milliseconds. The defaults suit the real portal; tests pass shorter ones.
   * @param {AbortSignal} [opts.signal]  aborting it stops waiting for a security code and closes the session
   * @param {{maxAttempts?: number}} [opts.securityCode]
   */
  constructor({
    usn, dob, secondFactor, log = () => {}, academicsMode = 'navigation',
    proxy = null, headless = true, browser = null, wsEndpoint = null, signal = null, timings = {}, pacing = null, scrapling = {}, diagnosticsDir = null,
    onSecurityCode, onSecurityCodeOutcome, securityCode = {},
  }) {
    this.usn = usn;
    this.dob = dob;
    this.secondFactor = secondFactor;
    this.log = log;
    this.proxy = proxy;
    this.headless = headless;
    this.wsEndpoint = wsEndpoint;
    this.pacing = pacing;
    this.scraplingOptions = scrapling;
    this.diagnosticsDir = diagnosticsDir;
    this.onSecurityCode = onSecurityCode;
    this.onSecurityCodeOutcome = onSecurityCodeOutcome;
    this.securityCode = securityCode;
    this.browser = browser;
    this.ownsBrowser = !browser;
    this.signal = signal;
    this.timings = { ...DEFAULT_TIMINGS, ...timings };
    this.context = null;
    this.page = null;
    // The Scrapling reader makes its own requests from Python, which bypass the
    // browser's proxy. With a proxy configured, stay on the browser.
    this.academicsMode = academicsMode === 'scrapling' && proxy ? 'auto' : academicsMode;
    this.academicsStats = { opened: 0, fallback: 0 };
    this.academicPage = null;
    this.scrapling = null;
    this.academicLinks = null;
    this.userAgent = null;
    this.academicTarget = `msritAcademic${crypto.randomBytes(8).toString('hex')}`;
  }

  /**
   * Starts Chrome (or connects to one that is already running).
   *
   * Every login needs a real browser, and starting a browser process is the
   * dominant cost of a session. If `wsEndpoint` points at a running
   * `chromium.launchServer()`, connect to it: a new browser *context* on a
   * running process is far cheaper than a new process. Falls back to a normal
   * launch if connecting fails for any reason. Launching fails with
   * `ChromeNotInstalledError` when Google Chrome is not installed.
   */
  async open() {
    const wsEndpoint = this.wsEndpoint;
    if (wsEndpoint && !this.browser) {
      try {
        this.browser = await chromium.connect(wsEndpoint);
        this.ownsBrowser = false;
      } catch (err) {
        this.log('WARN', `Failed to connect to the browser server (${err.message}); launching a dedicated browser instead`);
      }
    }
    if (!this.browser) {
      const proxyHost = describeProxy(this.proxy);
      if (proxyHost) this.log('INFO', `Routing portal traffic through proxy ${proxyHost}`);
      this.browser = await launchPortalBrowser(chromium, { proxy: this.proxy, headless: this.headless });
    }
    // Set when the portal answers 429/503, so callers can back off. It only
    // reacts to what the portal returns; nothing is probed.
    this.rateLimited = false;
    await this.openContext();
  }

  /**
   * Opens (or replaces) the browser context and page. `storageState` is a
   * saved logged-in session to start from; without one the context starts clean. Every context, resumed or not, goes through
   * preparePortalContext.
   */
  async openContext(storageState) {
    const previous = this.context;
    const options = portalContextOptions(this.browser);
    const context = await this.browser.newContext(storageState ? { ...options, storageState } : options);
    await preparePortalContext(context, this.browser);
    this.context = context;
    this.page = await context.newPage();
    context.setDefaultNavigationTimeout(this.timings.actionTimeoutMs);
    context.setDefaultTimeout(this.timings.actionTimeoutMs);
    this.requestStats = await installPortalPacing(context, { config: this.pacing || {} });
    if (this.requestStats.paced) this.log('INFO', `Pacing portal requests (at least ${this.pacing.intervalMs}ms apart)`);
    context.on('response', (response) => {
      try {
        const isPortal = response.url().startsWith(BASE) || new URL(response.url()).origin === new URL(this.page.url()).origin;
        if (isPortal && (response.status() === 429 || response.status() === 503)) {
          this.rateLimited = true;
        }
      } catch {
        // response.status()/url() can throw if the page navigated away mid-read — not worth failing the session over.
      }
    });
    if (previous) await previous.close().catch(() => {});
  }

  /**
   * Resume step for a saved logged-in session: start a context from
   * `storageState`, open the post-login page and look for the dashboard.
   * Returns waitForDashboard's result; the caller decides what a failure means.
   */
  async resumeSession(storageState) {
    await this.openContext(storageState);
    this.academicLinks = null;
    await this.page.goto(`${BASE}/index.php`, { waitUntil: 'domcontentloaded' });
    // The login form already on screen means the portal dropped the session:
    // say so now instead of sitting out the timeout.
    const state = await readDashboardState(this.page);
    if (state.onAuthForm) return { ok: false, ...state };
    return waitForDashboard(this.page, { timeout: 15_000 });
  }

  async captureDiagnosticSnapshot(label) {
    if (!this.diagnosticsDir) return;
    try {
      const logsDir = path.resolve(this.diagnosticsDir);
      if (!fs.existsSync(logsDir)) fs.mkdirSync(logsDir, { recursive: true, mode: 0o700 });
      const timestamp = Date.now();
      const diagnosticId = crypto.randomBytes(8).toString('hex');
      const baseName = `error_${diagnosticId}_${label}_${timestamp}`;
      if (this.page && !this.page.isClosed()) {
        // The security code image is never kept: once a code was entered, or while the
        // code box is on the page, save the HTML only, with the image's source removed.
        const codeBoxShown = await this.page.locator('#cs_cap_box').count().catch(() => 0);
        const imageFree = this.securityCodeRelayed || codeBoxShown > 0;
        if (imageFree) {
          await this.page.evaluate(() => document.querySelectorAll('#cs_cap_box img').forEach((img) => img.removeAttribute('src'))).catch(() => {});
        } else {
          await this.page.screenshot({ path: path.join(logsDir, `${baseName}.png`), fullPage: true }).catch(() => {});
        }
        const content = await this.page.content().catch(() => '');
        if (content) fs.writeFileSync(path.join(logsDir, `${baseName}.html`), content, 'utf-8');
        this.log('WARN', `Saved failure diagnostic snapshot to ${path.join(logsDir, baseName)}${imageFree ? '.html (no screenshot: the security code is never kept)' : '.png and .html'}`);
      }
    } catch (err) {
      this.log('WARN', `Failed to capture diagnostic snapshot: ${err.message}`);
    }
  }

  /**
   * Back to the dashboard on the live context, without typing an address: the
   * portal refuses a direct page.goto() (even the signed `index.php?ksign=...`)
   * and shows its login form again, which would ask for a new security code.
   * Three in-browser routes, none of which sends
   * credentials: the page is still the signed dashboard; the browser history
   * back to it (academics already returns from course pages with goBack); the
   * page's own HOME link. Returns the route taken, or null to log in again.
   */
  async returnToDashboard() {
    const page = this.page;
    const atDashboard = async ({ signed = true, timeout = 0 } = {}) => {
      if (signed && (!this.dashboardUrl || page.url() !== this.dashboardUrl)) return false;
      const state = await readDashboardState(page);
      return !state.onAuthForm && (await waitForDashboard(page, { timeout })).ok;
    };
    if (await atDashboard()) return 'already on the dashboard';
    if (await this.historyBackToDashboard() && await atDashboard({ timeout: 10_000 })) return 'went back in browser history';
    if (await this.clickHomeLink() && await atDashboard({ signed: false, timeout: 10_000 })) {
      this.dashboardUrl = page.url();
      return 'followed the HOME link';
    }
    return null;
  }

  /** A history jump to the latest signed dashboard entry (Chrome DevTools history). */
  async historyBackToDashboard() {
    if (!this.dashboardUrl) return false;
    let cdp;
    try {
      cdp = await this.page.context().newCDPSession(this.page);
      const { currentIndex, entries } = await cdp.send('Page.getNavigationHistory');
      for (let i = currentIndex - 1; i >= 0; i--) {
        if (entries[i].url !== this.dashboardUrl) continue;
        const target = this.dashboardUrl;
        await Promise.all([
          // A function, not a string: a string is a glob, and the signed address has a `?`.
          this.page.waitForURL(url => url.href === target, { waitUntil: 'domcontentloaded', timeout: 30_000 }),
          cdp.send('Page.navigateToHistoryEntry', { entryId: entries[i].id }),
        ]);
        return true;
      }
    } catch {
      // No history route: the HOME link or a fresh login follows.
    } finally {
      await cdp?.detach().catch(() => {});
    }
    return false;
  }

  /** A real in-page click on the portal's HOME link, the only navigation it accepts. */
  async clickHomeLink() {
    try {
      const found = await this.page.evaluate(function markHomeLink() {
        const home = Array.from(document.querySelectorAll('a[href]')).find(a =>
          /(^|\/)index\.php(\?|$)/.test(a.getAttribute('href')) && /^\s*home\s*$/i.test(a.textContent || ''));
        if (!home) return false;
        home.removeAttribute('target');
        home.setAttribute('data-msrit-home', '1');
        return true;
      });
      if (!found) return false;
      await Promise.all([
        this.page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 30_000 }),
        this.page.click('a[data-msrit-home="1"]'),
      ]);
      return true;
    } catch {
      return false;
    }
  }

  /** Lets several stages share this one login: later login() calls return to the dashboard instead of logging in again. */
  enableSharedLogin() {
    const realLogin = this.login.bind(this);
    let loggedIn = false;
    this.login = async () => {
      this.academicLinks = null;
      if (loggedIn) {
        const route = await this.returnToDashboard();
        if (route) {
          this.log('INFO', `Reused the open portal session (${route})`);
          return;
        }
        this.log('INFO', 'Could not get back to the dashboard in this browser; logging in again');
      }
      await realLogin();
      loggedIn = true;
    };
  }

  /** Throws PortalAuthError if the portal rejects USN/DOB/second-factor. */
  async login() {
    const page = this.page;
    this.academicLinks = null;
    this.log('INFO', `Navigating to portal login page: ${BASE}/index.php`);
    await page.goto(`${BASE}/index.php`);
    // The identity block can refuse the login page itself (403): fail as that, not after the USN box times out.
    await throwIfIdentityBlocked(page, this.log.bind(this), 'the login page');

    const fillLoginForm = async () => {
      // Type the USN with real key events (click + keyboard.type), like a
      // person typing, rather than an instant .fill(): the form's script
      // listens for key and pointer events. Clear first in case a
      // rejected-code retry carried a value.
      const usnField = page.getByRole('textbox', { name: 'USN' });
      await usnField.click();
      await usnField.fill('');
      await page.keyboard.type(this.usn, { delay: 40 });
      await page.locator('#dd').selectOption(this.dob.dd);
      await page.locator('#mm').selectOption(this.dob.mm);
      await page.locator('#yyyy').selectOption(this.dob.yyyy);
      await dismissModals(page);
    };
    // The login step (page 1) has an invisible reCAPTCHA that the page's own
    // script runs on load; its token lands asynchronously in the form's
    // response field. Submitting before the page has filled it makes the
    // portal answer with its "Login not allowed" page. A person spends seconds
    // on the form, so the token is ready by submit; a script is faster, so wait
    // for the field to fill. The library only waits for the page's own script
    // and does nothing to produce the token. The second-factor step (page 2)
    // has no reCAPTCHA field (only the grecaptcha global lingers from page 1
    // across the in-place re-render), so there is nothing to wait for there; a
    // short settle before submitting is enough.
    const CAPTCHA_TOKEN_SELECTOR = '#captcha-response, #g-recaptcha-response, textarea[name="g-recaptcha-response"]';
    const CAPTCHA_TOKEN_TIMEOUT_MS = this.timings.tokenTimeoutMs;
    const SECOND_FACTOR_SETTLE_MS = this.timings.settleMs;
    const waitForCaptchaToken = async (where) => {
      // Decide from an actual response FIELD on THIS page, not the grecaptcha
      // global (which persists to page 2 and would hang it for the full
      // timeout). 'absent' => no reCAPTCHA here (page 2); 'filled' => ready.
      const state = await page.evaluate((sel) => {
        const el = document.querySelector(sel);
        if (!el) return 'absent';
        return typeof el.value === 'string' && el.value.length > 0 ? 'filled' : 'empty';
      }, CAPTCHA_TOKEN_SELECTOR).catch(() => 'absent');
      if (state === 'filled') return;
      if (state === 'absent') {
        // No reCAPTCHA field on this page: give the portal a brief settle
        // rather than submitting instantly, then proceed.
        await page.waitForTimeout(SECOND_FACTOR_SETTLE_MS);
        return;
      }
      try {
        await page.waitForFunction((sel) => {
          const el = document.querySelector(sel);
          return !!(el && typeof el.value === 'string' && el.value.length > 0);
        }, CAPTCHA_TOKEN_SELECTOR, { timeout: CAPTCHA_TOKEN_TIMEOUT_MS });
      } catch {
        this.log('WARN', `reCAPTCHA token not populated before ${where}; submitting anyway`);
      }
    };
    const submitLoginForm = async () => {
      await waitForCaptchaToken('the login submit');
      this.log('INFO', 'Submitting portal credentials...');
      try {
        await page.getByRole('button', { name: 'Login' }).click({ timeout: 15_000 });
      } catch {
        await dismissModals(page);
        await page.getByRole('button', { name: 'Login' }).click({ timeout: 30_000 });
      }
      await page.waitForLoadState('domcontentloaded');
      await dismissModals(page);
    };
    await fillLoginForm();

    // The portal's security code: when the form asks for one, the caller's
    // onSecurityCode function supplies the answer and the form is submitted
    // here. With no code box, submit the form directly.
    const submittedWithCode = await loginWithSecurityCode({
      page, log: this.log.bind(this), fillLoginForm, submitLoginForm,
      onSecurityCode: this.onSecurityCode,
      onSecurityCodeOutcome: this.onSecurityCodeOutcome,
      maxAttempts: this.securityCode?.maxAttempts,
      signal: this.signal || undefined,
    });
    if (submittedWithCode) this.securityCodeRelayed = true;
    else await submitLoginForm();
    // The block page is already on screen here; do not sit out the verification step's timeout to find out.
    await throwIfIdentityBlocked(page, this.log.bind(this), 'the login submit');

    // The portal re-renders the same login form with username/DOB carried as
    // hidden fields, plus a "Select Verification Type" dropdown and 4
    // single-digit boxes joined into a hidden #enteredid field on submit.
    try {
      await page.locator('#id-type-select').waitFor({ timeout: 15_000 });
    } catch (err) {
      // If the portal does not accept the browser it answers the first submit with its block page, so the verification step never appears.
      await throwIfIdentityBlocked(page, this.log.bind(this), 'the login submit');
      await this.captureDiagnosticSnapshot('second_factor_missing');
      throw new PortalAuthError(`Login failed: verification-type step did not load — wrong USN/DOB or portal error.`);
    }
    await page.locator('#id-type-select').selectOption(SECOND_FACTOR_PORTAL_VALUE[this.secondFactor.type]);
    const digitBoxes = page.locator('input.digit-input');
    const digits = this.secondFactor.value.split('');
    for (let i = 0; i < digits.length; i++) {
      await digitBoxes.nth(i).fill(digits[i]);
    }
    await dismissModals(page);

    // The second-factor page has no reCAPTCHA field, so this is a short settle
    // (SECOND_FACTOR_SETTLE_MS) rather than a token wait: submitting the instant
    // the form renders draws the portal's "Login not allowed" page.
    await waitForCaptchaToken('the verification submit');
    this.log('INFO', 'Submitting second verification factor...');
    try {
      await page.locator('#btn-submit').click({ timeout: 15_000 });
    } catch {
      await dismissModals(page);
      await page.locator('#btn-submit').click({ timeout: 30_000 });
    }
    await page.waitForLoadState('domcontentloaded');
    await dismissModals(page);
    await throwIfIdentityBlocked(page, this.log.bind(this), 'the verification submit');

    // Proof-of-login is portal chrome, never a course link — see
    // ./dashboardReady.js. A student with no courses registered is logged
    // in just as much as one with ten.
    const dashboard = await waitForDashboard(page, { timeout: this.timings.dashboardTimeoutMs });
    if (!dashboard.ok) {
      if (dashboard.onAuthForm) {
        await this.captureDiagnosticSnapshot('login_rejected');
        throw new PortalAuthError('Login failed: the portal kept us on the verification form — wrong USN/DOB/second factor.');
      }
      await throwIfIdentityBlocked(page, this.log.bind(this), 'the verification submit');
      await this.captureDiagnosticSnapshot('dashboard_unrecognized');
      throw new PortalCompatibilityError('Logged in, but no recognizable dashboard markers were found — the portal layout may have changed.');
    }
    // The post-login address carries the portal's signed `ksign` parameter: keep
    // it to come back to the dashboard later, but never write it to the logs.
    this.dashboardUrl = page.url();
    this.log('INFO', `Login successful (${dashboard.signals.join(', ')}). Current page: ${withoutQuery(page.url())}`);
  }

  async getDashboard() {
    const page = this.page;
    this.log('INFO', 'Extracting student profile and course list from dashboard...');
    const data = await page.evaluate(() => {
      const results = [];
      document.querySelectorAll('table tr').forEach((row) => {
        const cells = Array.from(row.children).filter(cell => cell.localName === 'td').map(td => td.innerText.trim());
        const attLink = row.querySelector('a[href*="task=attendencelist"]')?.getAttribute('href');
        const cieLink = row.querySelector('a[href*="task=ciedetails"]')?.getAttribute('href');
        if (cells.length >= 5 && (attLink || cieLink)) {
          const parseParams = (link) => (link ? Object.fromEntries(new URLSearchParams(link.split('?')[1])) : {});
          const attParams = parseParams(attLink);
          const cieParams = parseParams(cieLink);
          const numOrNull = (v) => { const n = parseInt(v); return Number.isNaN(n) ? null : n; };
          const id = (key) => numOrNull(attParams[key] || cieParams[key]);
          results.push({
            code: cells[0],
            name: cells[1],
            attendance: numOrNull(cells[4]),
            attLink,
            cieLink,
            courseId: id('courseId'),
            secId: id('secId'),
            semId: id('semId'),
          });
        }
      });
      const infoText = document.body.innerText;

      return {
        courses: results,
        infoText, userAgent: navigator.userAgent,
      };
    });
    this.log('DEBUG', `Detected ${data.courses.length} course(s) on dashboard`);
    this.academicLinks = new Set(data.courses.flatMap(course => [course.attLink, course.cieLink]).filter(Boolean));
    this.userAgent = data.userAgent;
    return { courses: data.courses, ...parseDashboardIdentity(data.infoText, this.usn) };
  }

  /** After a failed course, re-anchor on the dashboard, re-logging in only if the session was actually lost. */
  async recoverToDashboard() {
    const page = this.page;
    this.log('DEBUG', 'Navigating back to main dashboard...');
    try {
      if (await this.returnToDashboard()) return;
      this.log('INFO', 'Session expired/lost during course navigation; re-authenticating...');
      await this.login();
    } catch (err) {
      // A missing security code ends the session with its own error; it is not a recoverable hiccup.
      if (err instanceof PortalSecurityCodeError) throw err;
      this.log('ERROR', `Recovery to dashboard failed: ${err.message}`);
    }
  }

  async getAttendanceDetail(link) {
    return (await this.readAcademicSection('attendance', link)).data;
  }

  /** Prepare the optional academic reader early; this sends no credentials or portal requests. */
  prepareAcademicReader() {
    if (this.academicsMode !== 'scrapling') return;
    this.scrapling ||= new ScraplingReader(this.scraplingOptions?.python);
    // read() awaits the same handshake and handles any failure through the
    // established browser fallback. Login failure still closes the process.
    this.scrapling.start().catch(() => {});
  }

  async getCIEDetail(link) {
    return (await this.readAcademicSection('cie', link)).data;
  }

  /** Both fast readers and navigation must prove the section's page shape. */
  async readAcademicSection(kind, link) {
    if (!this.academicLinks) await this.getDashboard();
    if (!this.academicLinks.has(link)) throw new PortalCompatibilityError('Academic link missing on dashboard');
    const result = await this.readAcademicDetail(kind, link);
    if (result !== undefined) return result;
    const page = this.page;
    let response = null;
    let navigated = true;
    try {
      [response] = await Promise.all([
        page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 30_000 }),
        page.evaluate(href => {
          const anchor = Array.from(document.querySelectorAll('a')).find(a => a.getAttribute('href') === href);
          if (!anchor) throw new Error('Academic link missing on dashboard');
          anchor.removeAttribute('target');
          anchor.click();
        }, link),
      ]);
    } catch (navErr) {
      // Real Google Chrome throws net::ERR_HTTP_RESPONSE_CODE_FAILURE on a
      // 4xx/5xx top-level navigation (bundled Chromium resolved with the
      // status instead). The portal's 429/503 arrives on the context 'response'
      // listener, which sets this.rateLimited — give it a tick to land, then
      // surface the rate limit. Any other navigation error still propagates.
      if (!this.rateLimited && /ERR_HTTP_RESPONSE_CODE_FAILURE/.test(String(navErr.message))) {
        await new Promise((r) => setTimeout(r, 50));
      }
      if (!this.rateLimited) throw navErr;
      navigated = false; // the navigation did not land, so there is nothing to go back from
    }
    try {
      if (this.rateLimited || [429, 503].includes(response?.status())) {
        this.rateLimited = true;
        throw new RateLimitedError('Portal temporarily rate limited academic requests');
      }
      await page.waitForSelector('table th, table tr td', { timeout: 30_000 });
      const detail = await page.evaluate(readAcademicPage, { kind });
      if (!detail.recognized) throw new PortalCompatibilityError('Unrecognized academic response');
      return detail;
    } finally {
      if (navigated) await page.goBack({ waitUntil: 'domcontentloaded' });
    }
  }

  /** One real anchor navigation per detail; keep the dashboard intact. */
  async readAcademicDetail(kind, href) {
    if (this.academicsMode === 'navigation') return undefined;
    if (this.academicsMode === 'scrapling') {
      const result = await this.readScraplingDetail(kind, href);
      if (result !== undefined) return result;
    }
    let popup;
    try {
      if (this.rateLimited) {
        throw new RateLimitedError('Portal temporarily rate limited academic requests');
      }
      const hasLink = this.academicLinks?.has(href);
      if (!hasLink) throw new PortalCompatibilityError('Academic link missing on dashboard');
      popup = this.academicPage && !this.academicPage.isClosed() ? this.academicPage : null;
      // A just-closed tab can keep its window name briefly, so a click aimed
      // at that name may navigate the dying tab instead of opening a popup.
      // Every new reusable tab therefore gets a name never used before.
      if (!popup) this.academicTarget = `msritAcademic${crypto.randomBytes(8).toString('hex')}`;
      const nextPage = popup
        ? popup.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 30_000 }).then(() => popup)
        : this.page.waitForEvent('popup', { timeout: 10_000 });
      [popup] = await Promise.all([
        nextPage,
        this.page.evaluate(({ href, targetName }) => {
          const anchor = Array.from(document.querySelectorAll('a')).find(a => a.getAttribute('href') === href);
          const target = anchor.getAttribute('target');
          anchor.target = targetName;
          anchor.click();
          if (target === null) anchor.removeAttribute('target'); else anchor.setAttribute('target', target);
        }, { href, targetName: this.academicTarget }),
      ]);
      this.academicPage = popup;
      await popup.waitForLoadState('domcontentloaded', { timeout: 30_000 });
      if (this.rateLimited) {
        throw new RateLimitedError('Portal temporarily rate limited academic requests');
      }
      const result = await popup.evaluate(readAcademicPage, { kind });
      if (!result.recognized) {
        this.academicsStats.fallback_reason = result.reason || 'unrecognized_page';
        throw new PortalCompatibilityError('Unrecognized academic response');
      }
      this.academicsStats.opened++;
      return { recognized: true, data: result.data };
    } catch (err) {
      if (err.rateLimited) throw err;
      // Real Google Chrome throws net::ERR_HTTP_RESPONSE_CODE_FAILURE when
      // the reused tab navigates to a 429/503. The context 'response' listener
      // records the rate limit; surface it instead of mistaking it for an
      // incompatible tab.
      if (!this.rateLimited && /ERR_HTTP_RESPONSE_CODE_FAILURE/.test(String(err.message))) {
        await new Promise((r) => setTimeout(r, 50));
      }
      if (this.rateLimited) {
        throw new RateLimitedError('Portal temporarily rate limited academic requests');
      }
      // Stop trying temporary tabs after one incompatible response.
      // The established click-through path remains the compatibility fallback.
      this.academicsMode = 'navigation';
      this.academicsStats.fallback++;
      this.academicsStats.fallback_reason ||= err.name;
      this.log('WARN', 'Academic tab unavailable; continuing with browser navigation');
      return undefined;
    } finally {
      if (this.academicsMode === 'navigation' || this.rateLimited) {
        await (popup || this.academicPage)?.close().catch(() => {});
        this.academicPage = null;
      }
    }
  }

  async readScraplingDetail(kind, href) {
    try {
      if (this.rateLimited) {
        throw new RateLimitedError('Portal temporarily rate limited academic requests');
      }
      const url = new URL(href, this.page.url());
      const task = kind === 'attendance' ? 'attendencelist' : 'ciedetails';
      const hasLink = this.academicLinks?.has(href);
      if (!hasLink || url.origin !== new URL(this.page.url()).origin || url.searchParams.get('task') !== task) {
        throw new PortalCompatibilityError('Academic link unavailable');
      }
      this.scrapling ||= new ScraplingReader(this.scraplingOptions?.python);
      const cookies = Object.fromEntries((await this.page.context().cookies(url.href)).map(c => [c.name, c.value]));
      const result = await this.scrapling.read({ url: url.href, cookies, referer: this.page.url(), ua: this.userAgent, kind });
      this.academicsStats.http_requests = (this.academicsStats.http_requests || 0) + (result.requests || 0);
      if ([429, 503].includes(result.status)) {
        this.rateLimited = true;
        throw new RateLimitedError('Portal temporarily rate limited academic requests');
      }
      if (result.status !== 200 || !result.recognized || result.data === undefined) throw new PortalCompatibilityError('Unrecognized academic response');
      this.academicsStats.http = (this.academicsStats.http || 0) + 1;
      return { recognized: true, data: result.data };
    } catch (err) {
      this.scrapling?.close(); this.scrapling = null;
      if (err.rateLimited) throw err;
      // Missing runtime, expired cookie or a JavaScript-only detail page: retry
      // the established browser path once, then stay there for this session.
      this.academicsMode = 'auto';
      this.academicsStats.http_fallback = (this.academicsStats.http_fallback || 0) + 1;
      this.log('WARN', 'Academic HTTP reader unavailable; continuing with browser');
      return undefined;
    }
  }

  async getFeeProfile() {
    const page = this.page;
    this.log('DEBUG', 'Navigating to fee details page...');
    const href = await page.evaluate(() => {
      const a = document.querySelector('a[href*="task=studFee"]');
      if (!a) return null;
      a.removeAttribute('target');
      return a.getAttribute('href');
    });
    if (!href) throw new Error('FEE link not found on the dashboard');

    // Together, so a refused navigation is this stage's error, not an unhandled
    // rejection that ends the whole process (and every stage after it).
    await Promise.all([
      page.waitForNavigation({ waitUntil: 'domcontentloaded' }),
      page.evaluate((h) => { document.querySelector(`a[href="${h}"]`)?.click(); }, href),
    ]);
    await page.waitForSelector('table tr td', { timeout: 30_000 }).catch(() => {});

    const profile = await page.evaluate(() => {
      const lines = document.body.innerText.split(/[\n\t]+/).map((l) => l.trim());
      const grab = (label) => {
        const re = new RegExp(`^${label}\\s*:\\s*(.+)$`, 'i');
        for (const line of lines) {
          const m = line.match(re);
          if (m) return m[1].trim();
        }
        return null;
      };
      return {
        email: grab('Email Id'),
        mobile: grab('MOBILE'),
        quota: grab('Quota'),
        categoryClaimed: grab('Category Claimed'),
        categoryAlloted: grab('Category Alloted'),
        courseFull: grab('Course'),
        batch: grab('BATCH'),
      };
    });

    // The profile is already read: failing to get back is the next stage's
    // problem (returnToDashboard), not a reason to lose these details.
    try {
      await Promise.all([page.waitForNavigation({ waitUntil: 'domcontentloaded' }), page.goBack()]);
    } catch (err) {
      this.log('WARN', `Could not go back from the fee page: ${err.message.split('\n')[0]}`);
    }

    if (Object.values(profile).every((v) => v === null)) {
      throw new Error('Student Basic Details not found — the FEE page layout may have changed.');
    }
    this.log('DEBUG', `Fee profile fields found: ${Object.entries(profile).filter(([, v]) => v !== null).map(([k]) => k).join(', ')}`);
    return profile;
  }

  /**
   * Every week of this section's timetable across the semester
   * of the semester. Returns
   * `[{ week_start, slots: [{ day, start, end, course_code, course_name,
   * faculty, room, lab_batch }] }]`, oldest week first.
   *
   * The page is `task=timetable`, one `<table class="cn-time-table">` per day,
   * each captioned with its own `dd-mm-yyyy` date. Weeks are reached through
   * plain `« Previous Week` / `Next Week »` anchors that carry the target
   * week's start date in the query string (`prevstart=` / `nextstart=`), so
   * walking the semester is following links until they run out — the portal
   * decides where the semester ends, not a hardcoded week count.
   *
   * By default it walks back to the semester's start, then forward to its end.
   * A `windowWeeks` option bounds the walk around the current week.
   * Past weeks are included so a calendar can show earlier attendance against them. The walk
   * is one continuous chain of link-follows — it never returns to the
   * dashboard, because the timetable page does not carry that link.
   */
  async getTimetableWeeks({ log = this.log, maxWeeks = 30, windowWeeks, stopAfterEmptyWeeks } = {}) {
    const bounded = Number.isInteger(windowWeeks) && windowWeeks >= 0;
    const emptyStop = Number.isInteger(stopAfterEmptyWeeks) && stopAfterEmptyWeeks > 0;
    const backwardBudget = bounded ? windowWeeks : maxWeeks;
    let stepsBack = 0;
    const page = this.page;
    this.log('DEBUG', 'Navigating to the Time Table page...');

    // Same constraint as every other detail page: the portal rejects a direct
    // page.goto(), so navigation has to come from a real in-page click.
    const href = await page.evaluate(() => {
      const a = document.querySelector('a[href*="task=timetable"]');
      if (!a) return null;
      a.removeAttribute('target');
      return a.getAttribute('href');
    });
    if (!href) throw new PortalCompatibilityError('Time Table link not found on the dashboard');
    await this.clickThrough(href);

    const byWeekStart = new Map();
    const warnings = [];
    let hasAnySlots = false;

    const absorb = (view) => {
      const { weeks, warnings: pageWarnings } = weeksFromDayTables(view.days);
      for (const week of weeks) {
        byWeekStart.set(week.week_start, week);
      }
      warnings.push(...pageWarnings);
      const hasSlots = weeks.some(week => week.slots.length > 0);
      if (hasSlots) hasAnySlots = true;
      return { view, hasSlots };
    };

    /**
     * Follows one direction's link until the portal stops offering one. The
     * end of the semester is exactly that: a page with no next link. `seen`
     * guards the other case — a link that points at a week we were just on,
     * which would otherwise walk in place forever.
     */
    const walk = async (from, direction, budget, initialHasSlots) => {
      let view = from;
      let emptyWeeks = 0;
      let lastPageHadSlots = initialHasSlots;
      let hasSeenSlots = initialHasSlots;
      const seen = new Set();
      for (let step = 0; step < budget; step++) {
        const link = direction === 'next' ? view.next : view.prev;
        if (!link?.href || !link.weekStart || seen.has(link.weekStart)) return { view, lastPageHadSlots };
        seen.add(link.weekStart);
        await this.clickThrough(link.href);
        if (direction === 'prev') stepsBack++;
        const absorbed = absorb(await this.readTimetablePage());
        view = absorbed.view;
        lastPageHadSlots = absorbed.hasSlots;
        if (absorbed.hasSlots) {
          hasSeenSlots = true;
          emptyWeeks = 0;
        } else if (emptyStop && (hasSeenSlots || !hasAnySlots)) {
          emptyWeeks++;
        }
        if (emptyStop && emptyWeeks >= stopAfterEmptyWeeks) {
          log('INFO', `Stopped walking ${direction} after ${emptyWeeks} consecutive empty weeks.`);
          return { view, lastPageHadSlots };
        }
      }
      if (!bounded) log('WARN', `Stopped walking ${direction} after ${budget} weeks — the portal kept offering more than a semester's worth.`);
      return { view, lastPageHadSlots };
    };

    const current = absorb(await this.readTimetablePage());
    if (current.view.days.length === 0) {
      log('WARN', 'The Time Table page showed no day tables for the current week.');
    }

    const earliest = await walk(current.view, 'prev', backwardBudget, current.hasSlots);
    // Forward from the start covers the current week again on the way past,
    // which costs a page load and repeats an identical week — cheaper than
    // finding the way back to the middle of the chain.
    // At the semester's start, fewer backward steps must not shift the
    // window beyond current + windowWeeks.
    const forwardBudget = bounded ? stepsBack + windowWeeks : maxWeeks * 2;
    await walk(earliest.view, 'next', forwardBudget, earliest.lastPageHadSlots);

    for (const warning of warnings.slice(0, 10)) log('WARN', `Timetable: ${warning}`);
    const weeks = [...byWeekStart.values()].sort((a, b) => a.week_start.localeCompare(b.week_start));
    log('INFO', `Parsed ${weeks.length} timetable week(s), ${weeks.reduce((n, w) => n + w.slots.length, 0)} slot(s) in total`);
    return weeks;
  }

  /**
   * Clicks an in-page anchor by href and waits for the navigation it causes.
   * A missing anchor throws rather than waiting: a navigation that was never
   * triggered cannot arrive, and silently waiting out the timeout turns a
   * wrong selector into a two-minute stall per page.
   */
  async clickThrough(href, { readySelector = 'table.cn-time-table, a.cn-next, a.cn-previous' } = {}) {
    const page = this.page;
    // Presence is checked before the click, and the navigation is awaited
    // from before it: a click that has already navigated by the time we start
    // listening would otherwise wait out the full timeout.
    const present = await page.evaluate((h) => {
      const a = document.querySelector(`a[href="${h}"]`);
      if (!a) return false;
      a.removeAttribute('target');
      return true;
    }, href);
    if (!present) throw new PortalCompatibilityError(`No link to follow on this page: ${href}`);

    const navPromise = page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 30_000 }).catch(() => null);
    await page.evaluate((h) => document.querySelector(`a[href="${h}"]`)?.click(), href);
    await navPromise;
    await page.waitForSelector(readySelector, { timeout: 30_000 }).catch(() => {});
  }

  /** One Time Table page: its day tables, and the links to the weeks either side. */
  async readTimetablePage() {
    return this.page.evaluate(() => {
      const text = (el) => (el?.innerText || '').trim();
      const weekLink = (selector) => {
        const a = document.querySelector(selector);
        const href = a?.getAttribute('href') || null;
        // `nextstart=2026-09-14` / `prevstart=2026-08-31`: the portal states
        // the week it is sending us to, so nothing has to be inferred.
        const match = href?.match(/(?:next|prev)start=(\d{4}-\d{2}-\d{2})/);
        return href ? { href, weekStart: match?.[1] || null } : null;
      };
      const days = Array.from(document.querySelectorAll('table.cn-time-table')).map((table) => {
        const spans = Array.from(table.querySelectorAll('caption span')).map((s) => text(s));
        return {
          dayName: spans[0] || null,
          dateText: spans[1] || null,
          rows: Array.from(table.querySelectorAll('tbody tr')).map((tr) => {
            const cells = Array.from(tr.querySelectorAll('td')).map((td) => text(td));
            return { time: cells[0], course: cells[1], faculty: cells[2], room: cells[3], batch: cells[4] };
          }),
        };
      });
      return { days, next: weekLink('a.cn-next'), prev: weekLink('a.cn-previous') };
    });
  }

  /**
   * The portal's Exam History page: cumulative credits and CGPA, the back-log
   * courses, and one table per exam session.
   *
   * Returns what `academicHistoryFromPage` turns into the stored document.
   * Everything on this page is in the initial HTML — no tabs, no pagination,
   * no week walk — so one navigation reads it all. That is why this
   * reads the page in a single `evaluate` and hands the result straight to a
   * pure parser, with no `clickThrough` chain of the kind the timetable needs.
   *
   * The result is the student's own grades: CGPA, backlog attempts and
   * per-session scores. Treat it as personal data.
   */
  async getExamHistory({ log = this.log } = {}) {
    const page = this.page;
    this.log('DEBUG', 'Navigating to the Exam History page...');

    // Same constraint as every other detail page: the portal rejects a direct
    // page.goto(), so navigation has to come from a real in-page click.
    const href = await page.evaluate(() => {
      const a = document.querySelector('a[href*="task=getResult"]');
      if (!a) return null;
      a.removeAttribute('target');
      return a.getAttribute('href');
    });
    if (!href) throw new PortalCompatibilityError('Exam History link not found on the dashboard');
    await this.clickThrough(href, { readySelector: 'table.res-table, .credits-sec1' });

    const view = await page.evaluate(() => {
      const text = (el) => (el?.innerText || '').trim();
      return {
        lastUpdatedText: text(document.querySelector('p.cn-last-update')),
        cards: Array.from(document.querySelectorAll('.credits-sec1')).map((card) => ({
          label: text(card.querySelector('h3')),
          value: text(card.querySelector('p')),
        })),
        tables: Array.from(document.querySelectorAll('table.res-table')).map((table) => {
          const caption = table.querySelector('caption');
          return {
            // The caption's own text nodes, without the badge spans: the
            // session label and the badges share one element, and reading
            // `innerText` would glue "ODD Feb 2025" to "Credits Registered".
            caption: caption
              ? Array.from(caption.childNodes)
                  .filter((node) => node.nodeType === 3)
                  .map((node) => node.textContent)
                  .join(' ')
                  .trim()
              : null,
            badges: Array.from(caption?.querySelectorAll('span') || []).map((s) => text(s)),
            rows: Array.from(table.querySelectorAll('tbody tr')).map((tr) =>
              Array.from(tr.querySelectorAll('td')).map((td) => text(td)),
            ),
          };
        }),
      };
    });

    const history = academicHistoryFromPage(view);
    for (const warning of history.warnings.slice(0, 10)) log('WARN', `Exam history: ${warning}`);
    log(
      'INFO',
      `Parsed ${history.semesters.length} exam session(s), ${history.backlogs.length} back-log course(s); CGPA ${history.cumulative.cgpa ?? 'unknown'}`,
    );
    return history;
  }

  /**
   * The portal's Calendar of Events (CoE): the CoE's identity
   * and date range, the cohorts it covers, its events, and the "Other CoE's"
   * menu. Returns
   * `{ coe: { portal_id, title, start_date, end_date, cohorts_raw },
   *    events, markedDays, otherCoes }`.
   *
   * The page opens on the student's *own* CoE — the nav link carries an empty
   * `yearId`, and the portal resolves it — so no cohort matching is needed to
   * find the right one. Its `yearId` comes from matching that title against the
   * "Other CoE's" menu, which lists every CoE with its id.
   *
   * Both association lists are plain markup already in the HTML (UIkit
   * dropdowns), so nothing has to be clicked to read them.
   */
  async getCoeCalendar({ log = this.log } = {}) {
    const page = this.page;
    this.log('DEBUG', 'Navigating to the Calendar of Events page...');

    const href = await page.evaluate(() => {
      const a = document.querySelector('a[href*="task=calenderdisplay"]');
      if (!a) return null;
      a.removeAttribute('target');
      return a.getAttribute('href');
    });
    if (!href) throw new PortalCompatibilityError('Calendar of Events link not found on the dashboard');
    await this.clickThrough(href, { readySelector: 'table.cn-coe-table, .cn-coe-head' });

    const raw = await page.evaluate(() => {
      const text = (el) => (el?.innerText || el?.textContent || '').replace(/\s+/g, ' ').trim();
      const headings = Array.from(document.querySelectorAll('.cn-coe-head')).map(text);

      // "Other CoE's" — every CoE, each anchor carrying its own yearId.
      const otherCoes = Array.from(document.querySelectorAll('a[href*="yearId="]'))
        .map((a) => ({ title: text(a), href: a.getAttribute('href') }))
        .filter((c) => c.title);

      // "Associated To" — the cohorts THIS CoE covers, one per <span>.
      const associated = Array.from(document.querySelectorAll('.cn-other-coe span'))
        .map(text)
        .map((s) => s.replace(/,\s*$/, ''))
        .filter(Boolean);

      const months = Array.from(document.querySelectorAll('table.cn-coe-table')).map((table) => {
        const summary = table.closest('.uk-grid')?.querySelector('.cn-monthly-events');
        return {
          caption: text(table.querySelector('caption')),
          markedDays: Array.from(table.querySelectorAll('tbody td div[class]')).map((div) => ({
            day: text(div),
            className: div.getAttribute('class'),
          })),
          eventLines: Array.from(summary?.querySelectorAll('p.events-lists') || []).map(text),
        };
      });

      return { headings, otherCoes, associated, months };
    });

    const title = cleanCoeTitle(raw.headings.find((h) => /^\s*COE\s+For\b/i.test(h)));
    const startDate = dateFromHeading(raw.headings.find((h) => /start\s*date/i.test(h)));
    const endDate = dateFromHeading(raw.headings.find((h) => /end\s*date/i.test(h)));

    // The page shows the student's own CoE; its id is whichever menu entry
    // carries the same title. Compared loosely because the menu and the heading
    // disagree on internal spacing ("COE  FOR THE BE and B.ARCH").
    const squash = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
    // The nav link itself carries a bare `yearId=` with no value; only entries
    // with a real id are CoEs.
    const otherCoes = raw.otherCoes
      .map((c) => ({ title: c.title, portal_id: yearIdFromHref(c.href) }))
      .filter((c) => c.portal_id);
    const self = otherCoes.find((c) => squash(c.title) === squash(title));

    const { events, markedDays, warnings } = eventsFromMonths(raw.months);
    const cohortsRaw = raw.associated;
    if (cohortsRaw.length === 0) {
      log('WARN', 'The CoE page listed no "Associated To" cohorts — no cohort resolves to this calendar.');
    }
    for (const warning of warnings.slice(0, 10)) log('WARN', `CoE: ${warning}`);
    log('INFO', `Parsed CoE "${title}" (${self?.portal_id ? `yearId=${self.portal_id}` : 'no portal id'}): ${events.length} event(s), ${markedDays.length} marked day(s), ${cohortsRaw.length} cohort(s)`);

    return {
      coe: {
        portal_id: self?.portal_id ?? null,
        title,
        start_date: startDate,
        end_date: endDate,
        cohorts_raw: cohortsRaw,
      },
      events,
      markedDays,
      otherCoes,
    };
  }

  /** Returns the raw photo bytes, or null if the portal has no photo element/src for this student. Optimization, hashing, and upload are the caller's concern. */
  async getMugshotBuffer() {
    const page = this.page;
    this.log('DEBUG', 'Locating profile photo element on page...');
    const photoElem = page.locator('img[src*="comprofiler"], img[alt="Student" i], img[src*="photo" i], img[src*="student" i], .profile-img img').first();
    if ((await photoElem.count()) === 0) return null;
    const src = await photoElem.getAttribute('src');
    if (!src) return null;

    this.log('DEBUG', 'Downloading profile photo from the authenticated portal');
    const b64 = await page.evaluate(async (url) => {
      const res = await fetch(url, { credentials: 'include' });
      if (!res.ok) throw new Error(`Photo download failed (HTTP ${res.status})`);
      const buf = await res.arrayBuffer();
      let binary = '';
      const bytes = new Uint8Array(buf);
      const chunk = 0x8000;
      for (let i = 0; i < bytes.length; i += chunk) binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
      return btoa(binary);
    }, src);
    return Buffer.from(b64, 'base64');
  }

  async close() {
    if (this.requestStats) this.log('INFO', this.requestStats.summary());
    this.scrapling?.close(); this.scrapling = null;
    if (this.ownsBrowser) await this.browser?.close().catch(() => {});
    else await this.context?.close().catch(() => {});
  }
}

module.exports = { PlaywrightPortalSession, dismissModals };
