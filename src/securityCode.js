/**
 * The portal's login security code.
 *
 * The login form shows a small image of a few characters (`#cs_cap_box`,
 * input `cs_cap`). This module reads that image, hands it to the caller's
 * `onSecurityCode` function, and types whatever comes back into the form. The
 * library never decides the code: the caller shows the image to the person
 * and returns their answer. The image and the code are never logged.
 */
const { PortalSecurityCodeError, PortalCompatibilityError } = require('./errors');

const CODE_BOX = '#cs_cap_box, input[name=cs_cap]';
const CODE_IMAGE = '#cs_cap_box img';
const CODE_INPUT = '#cs_cap';

const DEFAULT_MAX_ATTEMPTS = 3;

/**
 * True when the login form on `page` is asking for a security code. Waits briefly for
 * the box or the Login button, whichever shows first, so a late-rendering box is not
 * missed; a plain form (Login button, no box) answers at once.
 */
async function hasSecurityCodeBox(page) {
  await page.locator(CODE_BOX).or(page.getByRole('button', { name: 'Login' })).first()
    .waitFor({ state: 'visible', timeout: 3000 }).catch(() => {});
  return page.locator(CODE_BOX).first().isVisible().catch(() => false);
}

/**
 * The portal's own image for the student. Prefers the `<img>` data URL; if it
 * is anything else, takes a screenshot of the image (or of the box).
 */
async function readSecurityCodeImage(page) {
  const img = page.locator(CODE_IMAGE).first();
  const src = await img.getAttribute('src', { timeout: 5000 }).catch(() => null);
  const match = /^data:(image\/[a-z0-9.+-]+);base64,([a-z0-9+/=\s]+)$/i.exec(src || '');
  if (match) return { image_b64: match[2].replace(/\s+/g, ''), image_mime: match[1].toLowerCase() };
  const target = (await img.count()) > 0 ? img : page.locator('#cs_cap_box').first();
  if ((await target.count()) === 0) throw new PortalCompatibilityError('The security code box has no image — the portal layout may have changed.');
  const buffer = await target.screenshot({ type: 'png', timeout: 15_000 });
  return { image_b64: buffer.toString('base64'), image_mime: 'image/png' };
}

/**
 * Runs the login form's security code step. Call it with the USN and DOB
 * filled and nothing submitted yet.
 *
 * Returns false when the form shows no code box: nothing was done, log in as
 * before. Otherwise it submits the form itself (as many times as the portal
 * rejects the code, up to `maxAttempts`) and returns true once the portal
 * has shown the second-factor step. Every other outcome throws.
 *
 * @param {object} deps
 * @param {import('playwright').Page} deps.page
 * @param {Function} deps.log
 * @param {() => Promise<void>} deps.fillLoginForm  fills USN and DOB again if the portal cleared them
 * @param {() => Promise<void>} deps.submitLoginForm  clicks Login and waits for the next page to load
 * @param {(request: {image: string, mime: string, attempt: number, maxAttempts: number, signal?: AbortSignal, log: Function}) => Promise<string>} [deps.onSecurityCode]
 *   Gets the code image (base64) and returns the code to type. Whatever it throws ends the login.
 *   Without it a code box fails the login with a `no_provider` security code error.
 * @param {(report: {attempt: number, outcome: 'accepted'|'rejected'|'abandoned', log: Function}) => Promise<void>} [deps.onSecurityCodeOutcome]
 *   Told how the portal took each code, and once more when the login ends with the last code
 *   still undecided. Best effort: what it throws is logged and dropped.
 * @param {number} [deps.maxAttempts]  how many codes to try (default 3)
 * @param {AbortSignal} [deps.signal]  passed to `onSecurityCode` so it can stop waiting; checked before each attempt
 */
async function loginWithSecurityCode({
  page, log, fillLoginForm, submitLoginForm,
  onSecurityCode, onSecurityCodeOutcome, maxAttempts = DEFAULT_MAX_ATTEMPTS, signal,
}) {
  if (!(await hasSecurityCodeBox(page))) return false;
  if (typeof onSecurityCode !== 'function') {
    // Nothing was given to provide the code.
    log('ERROR', 'The portal is asking for a security code and no onSecurityCode function was given; failing the login.');
    throw new PortalSecurityCodeError('no_provider');
  }
  let lastAttempt = 0;
  let lastDecided = 0;
  const outcome = async (attempt, result) => {
    if (result !== 'abandoned') lastDecided = attempt;
    if (typeof onSecurityCodeOutcome !== 'function') return;
    try {
      await onSecurityCodeOutcome({ attempt, outcome: result, log });
    } catch (err) {
      log('WARN', `Could not report security code ${result}: ${err.message}`);
    }
  };

  try {
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      signal?.throwIfAborted();
      lastAttempt = attempt;
      const { image_b64: image, image_mime: mime } = await readSecurityCodeImage(page);
      const code = await onSecurityCode({ image, mime, attempt, maxAttempts, signal, log });

      // Enter the code with real key events (click + keyboard.type), like a
      // person typing, rather than an instant .fill(): the form's script
      // listens for key and pointer events. The person supplied the code;
      // this only enters it.
      const codeInput = page.locator(CODE_INPUT);
      await codeInput.click({ timeout: 15_000 });
      await codeInput.fill('');
      await page.keyboard.type(code, { delay: 60 });
      log('INFO', `Submitting the student's security code (attempt ${attempt}/${maxAttempts})`);
      await submitLoginForm();

      // Settle on whichever the portal shows: the second-factor step, or the code box again.
      await page.locator(`#id-type-select, ${CODE_BOX}`).first().waitFor({ timeout: 15_000 }).catch(() => {});
      if (await page.locator('#id-type-select').count()) {
        await outcome(attempt, 'accepted');
        return true;
      }
      if (await hasSecurityCodeBox(page)) {
        await outcome(attempt, 'rejected');
        log('WARN', `The portal rejected the security code (attempt ${attempt}/${maxAttempts})`);
        if (attempt >= maxAttempts) throw new PortalSecurityCodeError('too_many_wrong');
        await fillLoginForm();
        continue;
      }
      // Neither: the portal did something else (identity block, wrong USN/DOB, a layout change).
      // Hand back to login()'s own checks; the attempt is reported as abandoned below.
      return true;
    }
    throw new PortalSecurityCodeError('too_many_wrong');
  } finally {
    // The login ended while a code was still outstanding, or after a code was typed but before the portal said what it made of it.
    if (lastAttempt > 0 && lastDecided !== lastAttempt) await outcome(lastAttempt, 'abandoned');
  }
}

module.exports = {
  DEFAULT_MAX_ATTEMPTS,
  hasSecurityCodeBox,
  readSecurityCodeImage,
  loginWithSecurityCode,
};
