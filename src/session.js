/**
 * The public session: one Chrome, one login, any number of reads.
 *
 *   const session = await createSession({ credentials, onSecurityCode });
 *   try {
 *     const { student, courses } = await session.readDashboard();
 *   } finally {
 *     await session.close();
 *   }
 *
 * Every read method logs in first when needed (and returns to the dashboard
 * when the session is already logged in), so a caller never has to call
 * `login()` itself. Each returns data in the shape described by `schema/`.
 */
const { PlaywrightPortalSession } = require('./playwrightSession');
const { validateCredentials } = require('./credentials');
const { asPortalError } = require('./errors');
const readers = require('./readers');
const results = require('./results');

/** The stage ids `scrape()` accepts, in the order a full run reads them. */
const STAGES = Object.freeze(['dashboard', 'fee_profile', 'academics', 'timetable', 'coe', 'academic_history', 'photo']);

class Session {
  /** @param {PlaywrightPortalSession} raw  @param {string} usn */
  constructor(raw, usn) {
    this.raw = raw;
    Object.defineProperty(this, 'usn', { value: usn, enumerable: false });
  }

  /** True once the portal has answered 429 or 503 in this session. */
  get rateLimited() {
    return Boolean(this.raw.rateLimited);
  }

  /** Logs in, or returns to the dashboard when already logged in. Throws the errors in `errors.js`. */
  async login() {
    try {
      await this.raw.login();
    } catch (err) {
      throw asPortalError(err);
    }
  }

  async #read(fn) {
    await this.login();
    try {
      return await fn(this.raw);
    } catch (err) {
      if (this.raw.rateLimited && !err.rateLimited) err.rateLimited = true;
      throw asPortalError(err);
    }
  }

  /** `{ student, courses }` (dashboard.schema.json). */
  readDashboard() {
    return this.#read(async (raw) => results.dashboardDocument(this.usn, await readers.readDashboard(raw)));
  }

  /** The fee page's profile (fee-profile.schema.json). Personal data: email and mobile. */
  readFeeProfile() {
    return this.#read(async (raw) => results.feeProfileDocument(await readers.readFeeProfile(raw)));
  }

  /**
   * Attendance and CIE for every registered course (academics.schema.json).
   * A course that cannot be read is reported through `onCourseError` and
   * skipped; a rate limit stops the read and throws `RateLimitedError`.
   *
   * @param {{onCourses?: (courses: number) => void, onCourse?: (done: number, total: number) => void, onCourseError?: (course: {code: string}, error: Error) => void}} [opts]
   */
  readAcademics({ onCourses, onCourse, onCourseError } = {}) {
    return this.#read(async (raw) => {
      const entries = [];
      let total = 0;
      try {
        await readers.readAcademics(raw, {
          log: raw.log,
          onCourses: (courses) => { total = courses.length; onCourses?.(total); },
          onCourse: (course, data) => {
            entries.push(results.normalizeCourseAcademics(course, data));
            onCourse?.(entries.length, total);
          },
          onCourseError: (course, error) => onCourseError?.({ code: course.code }, error),
        });
      } catch (err) {
        err.partial = { courses: entries };
        throw err;
      }
      return { courses: entries };
    });
  }

  /**
   * The section's weekly timetable (timetable.schema.json). Slow: it follows
   * the portal's week links. `windowWeeks` and `stopAfterEmptyWeeks` keep the
   * walk short.
   *
   * @param {{windowWeeks?: number, stopAfterEmptyWeeks?: number, onWeek?: (scraped: number, total: number) => void}} [opts]
   */
  readTimetable({ windowWeeks, stopAfterEmptyWeeks, onWeek } = {}) {
    return this.#read(async (raw) => ({
      weeks: await readers.readTimetable(raw, { windowWeeks, stopAfterEmptyWeeks, onWeek, log: raw.log }),
    }));
  }

  /** The Calendar of Events (coe.schema.json). */
  readCoeCalendar() {
    return this.#read(async (raw) => results.coeDocument(await readers.readCoeCalendar(raw, { log: raw.log })));
  }

  /** Exam history, SGPA, CGPA and backlogs (academic-history.schema.json). */
  readAcademicHistory() {
    return this.#read(async (raw) => results.academicHistoryDocument(await readers.readAcademicHistory(raw, { log: raw.log })));
  }

  /** The profile photo: `{ photo, bytes }` (`photo` is photo.schema.json), or null when the portal has none. */
  readPhoto() {
    return this.#read(async (raw) => {
      const bytes = await readers.readPhoto(raw);
      return bytes ? { photo: results.photoDocument(bytes), bytes } : null;
    });
  }

  /** Closes the browser the session started (a browser passed in as `browser` is left running). Safe to call twice. */
  async close() {
    if (this.closed) return;
    this.closed = true;
    await this.raw.close();
  }
}

/**
 * Starts Chrome and returns a session. Nothing is sent to the portal until the
 * first read (or `login()`).
 *
 * @param {object} options
 * @param {{usn: string, dob: {dd: string, mm: string, yyyy: string}, secondFactor: {type: 'father_mobile'|'mother_mobile'|'abc_id', value: string}}} options.credentials
 * @param {(request: {image: string, mime: string, attempt: number, maxAttempts: number, signal?: AbortSignal, log: Function}) => Promise<string|null>} [options.onSecurityCode]
 *   Gets the security code image (base64) and returns a code or null to abstain.
 *   Without a provider, a login that needs a code fails with `PortalSecurityCodeError` (`no_provider`).
 * @param {(report: {attempt: number, outcome: 'accepted'|'rejected'|'abandoned'}) => Promise<void>} [options.onSecurityCodeOutcome]
 * @param {{maxAttempts?: number}} [options.securityCode]  codes to try before giving up (default 3)
 * @param {'navigation'|'auto'|'scrapling'} [options.academicsMode]  default `navigation`
 * @param {{python?: string}} [options.scrapling]  the optional Python reader (`scrapling` mode only)
 * @param {{intervalMs?: number, jitterMs?: number, allResources?: boolean}} [options.pacing]  space requests out; off by default
 * @param {{server: string, username?: string, password?: string}} [options.proxy]  a Playwright `proxy` launch option
 * @param {boolean} [options.headless]  default true
 * @param {import('playwright-core').Browser} [options.browser]  use this running browser instead of starting Chrome
 * @param {string} [options.wsEndpoint]  connect to a running Playwright browser server
 * @param {string} [options.diagnosticsDir]  save page HTML and a screenshot here when a login fails; nothing is written without it
 * @param {(level: string, message: string) => void} [options.log]  default: no logging
 * @param {{settleMs?: number, tokenTimeoutMs?: number, dashboardTimeoutMs?: number, actionTimeoutMs?: number}} [options.timings]  login waits in ms; the defaults suit the real portal (advanced: mainly for tests)
 * @param {AbortSignal} [options.signal]  aborting it closes the session and cancels a pending security code
 * @returns {Promise<Session>}
 */
async function createSession(options = {}) {
  const { credentials, signal, ...rest } = options;
  const { usn, dob, secondFactor } = validateCredentials(credentials);
  const raw = new PlaywrightPortalSession({ ...rest, signal, usn, dob, secondFactor });
  try {
    await raw.open();
  } catch (err) {
    throw asPortalError(err);
  }
  raw.enableSharedLogin();
  const session = new Session(raw, usn);
  if (signal) {
    if (signal.aborted) {
      await session.close();
      signal.throwIfAborted();
    }
    signal.addEventListener('abort', () => { session.close().catch(() => {}); }, { once: true });
  }
  return session;
}

module.exports = { createSession, Session, STAGES };
