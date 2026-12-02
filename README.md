# msrit-scraper

A Node.js library and command line tool that reads a student's **own** records
from the MSRIT parents portal, with their own credentials, using the Google
Chrome installed on their computer.

It logs in the way a person does (USN, date of birth, a security code, then a
second factor), then reads whichever of these you ask for and returns plain
JSON that matches the [schemas](schema/):

| Stage | Data set | Schema |
| --- | --- | --- |
| `dashboard` | the student's name, programme, semester, section, and registered courses | [dashboard](schema/dashboard.schema.json) |
| `fee_profile` | email, mobile, quota, categories, full course name, batch | [fee-profile](schema/fee-profile.schema.json) |
| `academics` | attendance and CIE marks for every course | [academics](schema/academics.schema.json) |
| `timetable` | the section's weekly timetable | [timetable](schema/timetable.schema.json) |
| `coe` | the Calendar of Events | [coe](schema/coe.schema.json) |
| `academic_history` | exam history, SGPA, CGPA, backlogs | [academic-history](schema/academic-history.schema.json) |
| `photo` | the portal photo (hash, size and type in the result; bytes to you) | [photo](schema/photo.schema.json) |

The combined document is described by [result.schema.json](schema/result.schema.json).

Each schema's `$id` is a `raw.githubusercontent.com` URL for its file in this
repository's `main` branch, so those URLs resolve once the repository is
public. Validators can use the files in `schema/` (or `msrit-scraper/schema/*.json`
from the package) directly in the meantime.

## Requirements

- **Node.js 22 or newer.**
- **Google Chrome**, installed normally. The library drives it through
  [Playwright](https://playwright.dev) with `channel: 'chrome'`. The portal's
  login does not accept Playwright's bundled Chromium, and the library never
  falls back to it: if Chrome is missing you get a `ChromeNotInstalledError`.
  You do not need to run `playwright install`.
- Python is **not** needed. An optional Python reader for attendance and CIE
  pages exists (see [Optional: Python reader](#optional-python-reader)).

## Install

```bash
npm install msrit-scraper
```

Until the first release is on npm, install from GitHub:

```bash
npm install github:nawaab-code/MSRIT-scraper
```

## Quick start

```js
const { scrape } = require('msrit-scraper');

const result = await scrape({
  credentials: {
    usn: '1MS00XX000',
    dob: { dd: '01', mm: '01', yyyy: '2000' },
    secondFactor: { type: 'father_mobile', value: '1234' }, // or mother_mobile, abc_id
  },
  stages: ['dashboard', 'academics'],
  // Called when the portal shows its security code image. See below.
  onSecurityCode: async ({ image, mime, attempt, maxAttempts }) => askThePerson(image, mime),
});

console.log(result.student, result.academics);
console.log(result.errors); // [] when everything was read
```

`scrape()` logs in once and reads the stages you list in that one browser
session. Portal failures do not throw: they are collected in `result.errors`
(`{ stage, code, message }`), and whatever was read is still returned, so one
failing stage does not discard the others. A failed login returns a document
with only `errors`. A rate limit ends the run after the stage that hit it.
Mistakes in your call (an unknown stage, malformed credentials) throw a
`TypeError`.

For more control, open a session and call the readers yourself:

```js
const { createSession } = require('msrit-scraper');

const session = await createSession({ credentials, onSecurityCode });
try {
  const { student, courses } = await session.readDashboard();
  const academics = await session.readAcademics({
    onCourse: (done, total) => console.error(`${done}/${total}`),
  });
} finally {
  await session.close();
}
```

Every read logs in first when needed, and returns to the dashboard when the
session is already logged in, so one login serves every read.

## The security code

The portal's login form shows a small image of a few characters. The library
reads that image and passes it to **your** `onSecurityCode` function; you show
it to the person and return what they type. The library then types it into the
form. If the portal rejects it, your function is called again with the new
image (`attempt` goes up, to `maxAttempts`, 3 by default).

```js
onSecurityCode: async ({ image, mime, attempt, maxAttempts, signal }) => {
  // image is base64. Show it to the person, return their answer as a string.
  // Throw `new PortalSecurityCodeError('timeout')` if they never answer.
}
```

The library itself does not read, guess or solve the code. If you pass no
`onSecurityCode` and the portal asks for one, the login fails with a
`PortalSecurityCodeError` whose `reason` is `no_provider`. The image and the
code are never logged. Pass `onSecurityCodeOutcome` to be told how the portal
took each code (`accepted`, `rejected`, or `abandoned`).

## Credentials

Credentials come only from the object you pass. The library:

- reads no environment variables and loads no `.env` file,
- never logs them and never writes them anywhere,
- takes them from the command line tool only through stdin or a prompt, never
  as arguments.

It saves no files unless you ask: `diagnosticsDir` saves the page HTML (and a
screenshot, but never one that shows the security code) when a login fails,
and those files contain portal pages, so treat them as personal data.

## Options

`createSession` and `scrape` accept:

| Option | Meaning |
| --- | --- |
| `credentials` | `{ usn, dob: { dd, mm, yyyy }, secondFactor: { type, value } }`. Required. |
| `onSecurityCode` | See above. |
| `onSecurityCodeOutcome` | Told how the portal took each code. |
| `securityCode: { maxAttempts }` | Codes to try before giving up. Default 3. |
| `academicsMode` | `'navigation'` (default: clicks through in one tab, no Python), `'auto'` (reuses a second tab), `'scrapling'` (the Python reader, see below). |
| `pacing: { intervalMs, jitterMs, allResources }` | Space requests out. Off by default; worth turning on for a long timetable walk. |
| `headless` | `false` shows the Chrome window. Default `true`. |
| `proxy` | A Playwright `proxy` launch option. |
| `browser` | A running Playwright `Browser` to use instead of starting Chrome. The session never closes it. |
| `wsEndpoint` | Connect to a running Playwright browser server instead. |
| `diagnosticsDir` | Where failure snapshots go. Nothing is written without it. |
| `log(level, message)` | Receives log lines. Default: none. |
| `signal` | An `AbortSignal`: aborting it closes the session. |

`scrape` also takes `stages`, `timetable: { windowWeeks, stopAfterEmptyWeeks }`
(the timetable is the slowest stage; these keep its walk short), and the
callbacks `onStage(stage)`, `onProgress({ stage, done, total })` and
`onPhoto({ bytes, content_type })`.

### Behaviour details

- `academicsMode` is `'navigation'` unless you choose otherwise: attendance and
  CIE pages are read by clicking through in the one tab, with no Python. `'auto'`
  reuses a second tab, and `'scrapling'` uses the optional Python reader and
  falls back to `'auto'`.
- A rate limit (HTTP 429 or 503) while reading academics throws
  `RateLimitedError` (`rateLimited: true`) and stops that read; `scrape()`
  records it in `errors[]` and reads no further stages.
- If the login needs a security code and there is no `onSecurityCode`, it
  fails with `PortalSecurityCodeError` (`reason: 'no_provider'`) before
  anything is submitted.
- `onSecurityCodeOutcome` is called once per attempt that reached the portal
  (`accepted` or `rejected`). `abandoned` is reported only for an attempt
  that never got an answer, for example when your `onSecurityCode` threw or
  the browser closed after the code was typed.
- The User-Agent names the operating system Chrome is running on, and the
  client hints and `navigator.userAgentData` agree with it.

## Errors

Every error has a stable `code`, plus `retryable` and `rateLimited` flags.
Import them from `msrit-scraper` (or `msrit-scraper/errors`).

| Class | `code` | Meaning |
| --- | --- | --- |
| `PortalAuthError` | `auth_failed` | The portal rejected the USN, date of birth or second factor. |
| `PortalCompatibilityError` | `portal_changed` | A page did not look the way the readers expect. |
| `PortalUnreachableError` | `portal_unreachable` | Connection refused, reset, timed out or not resolved. |
| `PortalIdentityBlockedError` | `portal_identity_blocked` | The portal answered "Login not allowed" to this browser. |
| `PortalNetworkBlockedError` | `portal_network_blocked` | The portal refuses this network (a VPN or proxy page). |
| `PortalSecurityCodeError` | `security_code_no_provider`, `security_code_timeout`, `security_code_too_many_wrong` | The login needed a code and could not get a right one. |
| `ChromeNotInstalledError` | `chrome_not_installed` | Google Chrome could not be started. |
| `RateLimitedError` | `rate_limited` | The portal is limiting the request rate. |

`message` is for a developer's log. Write your own text for people.

## Command line

```bash
npx msrit-scrape --stages dashboard,academics,timetable
npx msrit-scrape doctor        # checks that Chrome looks like ordinary Chrome to the portal
```

It prints one JSON document on stdout (logs go to stderr) and writes nothing
to disk unless a flag asks (`--photo-file`, `--diagnostics-dir`). Credentials
come from a prompt on a terminal or from JSON on stdin, never from arguments:

```bash
echo '{"usn":"1MS00XX000","dob":{"dd":"01","mm":"01","yyyy":"2000"},"secondFactor":{"type":"father_mobile","value":"1234"}}' \
  | npx msrit-scrape --stages dashboard
```

On a terminal the security code image is written to a private temporary file
whose path is printed, and the code is typed at a prompt. With
`--events ndjson` an application can drive the tool: stdout carries one JSON
event per line (`stage`, `progress`, `security_code_required` with the image,
and finally `result`), and the application answers on stdin with
`{"code":"…"}` lines (the credentials are the first stdin line).

Exit codes: `0` ok, `1` failed or partial (with `errors[]` filled), `2` usage,
`3` wrong credentials, `4` no security code, `5` portal unreachable or
blocking, `6` Chrome not installed. Run `npx msrit-scrape --help` for the
options.

## Pure parsers

The parsers that turn page data into results need no browser and no network;
use them to test your own capture of a page, or to port the logic:
`weeksFromDayTables`, `eventsFromMonths`, `academicHistoryFromPage`,
`parseDashboardIdentity`, `readAcademicPage`, `isIdentityBlockPage`,
`isNetworkBlockPage`, `normalizeCourseAcademics`, `deptCodeFromUsn`. The
synthetic HTML in [test/fixtures](test/fixtures) shows the page shapes.

## Optional: Python reader

`academicsMode: 'scrapling'` reads each course's attendance and CIE page over
plain HTTP with the cookies from the Chrome login, using
[Scrapling](https://github.com/D4Vinci/Scrapling), which is faster than
clicking through. It needs Python and the pinned requirement:

```bash
pip install -r requirements-scrapling.txt
```

then `scrapling: { python: '/path/to/python' }` (default `python3`, or
`python` on Windows). The requests leave from Python, not Chrome, and do not
use a configured `proxy`; with a proxy the library stays on the browser path.
If the reader fails it falls back to the browser.

## A note on using it

This is for reading your own records with your own credentials. The portal
belongs to the college and can change or restrict access at any time, and
requests that come faster than a person would make them can get a connection
turned away. Space them out (`pacing`), ask for only the stages you need, and
avoid running it repeatedly. The library does not decide what you may do with
the data you read.

## Development

```bash
npm ci
npm test       # node --test; needs Google Chrome, not the real portal
```

Every pull request runs the tests on Node 22 and 24, a gitleaks scan of the
whole history, and CodeQL. Code scanning only works on a public repository (or
with GitHub Advanced Security), so the CodeQL check fails while this repository
is private; that is expected until it goes public.

Releases are published to npm from GitHub Actions with provenance, using npm
trusted publishing (no npm token). To check where an installed copy was built,
run `npm audit signatures`.

See [CONTRIBUTING.md](CONTRIBUTING.md). The most important rule: never put real
student data in a fixture, a test, an issue or a pull request. To update a
parser after the portal changes, `tools/capture_portal_page.js` records a page
while you are logged in; its output is your own data, so it is written outside
the repository and must not be committed.

## Security

Report vulnerabilities privately, as described in [SECURITY.md](SECURITY.md).

## Licence

This project is licensed under the [PolyForm Strict License 1.0.0](LICENSE), a
source-available licence. In plain words:

- You may use it for personal, non-commercial purposes: study, research,
  experiments, hobby projects and personal use. Charities, schools,
  universities, public research bodies and government institutions may use it
  too.
- You may not use it commercially.
- You may not share it or changed versions of it, and you may not build a
  copy or a competing app from it.
- For any other use, contact the maintainers through GitHub.

Please read [LICENSE](LICENSE) for the exact terms; it is the legal text, and
this summary is not.

**Earlier versions stay MIT.** Versions up to and including 0.1.1 (the npm
packages and the git history before the licence change) were released under
the MIT licence. Anyone who received them that way keeps those MIT rights.
The change applies to new versions only; the next npm release will carry the
new licence.

### Name and logo

The licence covers the code, not the "Better University" name or logo. Forks
and other projects may not use them.
