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
- Python is only needed to run the optional [attendance and CIE reader](#optional-python-reader)
  or [OCR service](#local-ocr-service) outside a container.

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
reads it and passes it to your `onSecurityCode` function. You can prompt the
person for an answer or configure the optional OCR client below. The library
types the supplied answer into the form. If the portal rejects it, your
function receives the new image on the next attempt, up to `maxAttempts`
(3 by default).

```js
onSecurityCode: async ({ image, mime, attempt, maxAttempts, signal }) => {
  // image is base64. Show it to the person, return their answer as a string.
  // Throw `new PortalSecurityCodeError('timeout')` if they never answer.
}
```

When a code is required, omitting `onSecurityCode` raises
`PortalSecurityCodeError` with reason `no_provider`. A provider that returns
`null` raises the same class with reason `abstained`, without submitting the
login form. The image and the code are never logged. Pass
`onSecurityCodeOutcome` to receive `accepted`, `rejected`, or `abandoned`.

### Bundled desktop OCR

Desktop applications can ship the CPU OCR worker alongside their application.
The native `msrit-ocr` executable includes Python, DdddOCR's default and beta
model weights, ONNX Runtime CPU, NumPy, Pillow and OpenCV. Users install no
Python, Docker, OCR service or model files. Recognition runs locally without
network access. The application owns the worker process and uses the existing
HTTP client over loopback; portal login still needs the portal connection.

Build a separate runtime on each supported operating system and architecture
using Python 3.12. `--arch` must match the build interpreter; PyInstaller does
not cross-compile. A Linux build inherits its build host's system-library
requirements, so build on the oldest supported Linux distribution and verify
the executable on every supported target.

```bash
python3.12 -m venv .venv
.venv/bin/python -m pip install --only-binary=:all: -r requirements-ocr-build.txt
.venv/bin/python scripts/build_ocr_runtime.py --out-dir dist/ocr-runtime --arch x64
.venv/bin/python scripts/smoke_ocr_runtime.py dist/ocr-runtime/msrit-ocr --check-parent-exit
```

Use `--arch arm64` on a native arm64 interpreter. On Windows use the virtual
environment's `Scripts/python.exe`.

macOS runtimes support Ventura 13.0 and later. The macOS pins use ONNX Runtime
1.19.2 and OpenCV 4.12.0.88. Static inspection of the published wheels verifies
that their native binaries support this baseline on both architectures.
Wheel tags alone are insufficient: newer ONNX wheels tagged macOS 13 contain
binaries requiring macOS 13.3 or 13.4.
On a newer macOS build host, first download a Ventura-compatible wheelhouse;
otherwise pip may select NumPy's macOS 14 optimized wheel even with the same
pinned NumPy version. Use `macosx_13_0_arm64` for Apple Silicon or
`macosx_13_0_x86_64` for Intel:

```bash
python -m pip download --only-binary=:all: --platform macosx_13_0_arm64 \
  --python-version 3.12 --implementation cp --abi cp312 \
  --dest dist/ocr-wheels -r requirements-ocr-build.txt
python -m pip install --no-index --find-links dist/ocr-wheels --force-reinstall \
  -r requirements-ocr-build.txt
```

Run the builder in that environment. It checks every bundled Mach-O deployment
target, including Python and extension libraries, and rejects targets newer
than macOS 13.0. Use a Python build that also supports Ventura.

Windows builds inspect every bundled PE binary's imports, including delayed
imports and forwarded exports. The build fails if an imported VC14
`VCRUNTIME`, `MSVCP` or `CONCRT` DLL is absent from the bundle; a VC runtime
installed on the build machine cannot satisfy this check. Windows system
libraries, including the operating system's Universal CRT, remain OS
dependencies. This static check complements the frozen worker smoke test;
it does not establish clean-machine compatibility by itself.

The output is an onedir bundle:

```text
dist/ocr-runtime/msrit-ocr/
  msrit-ocr              # msrit-ocr.exe on Windows
  _internal/            # interpreter, libraries, models and licence metadata
  THIRD_PARTY_NOTICES.txt
```

Ship the entire directory outside an Electron application's ASAR archive.
Start its executable with a free local port, a fresh UUID, and the managing
process's PID:

```bash
msrit-ocr --port 8765 --instance-id abcdef01-2345-4678-8abc-1234567890ab --parent-pid 12345
```

The worker binds only to `127.0.0.1`, defaults to port 8765, warms both models
before readiness, and exits when the managing process dies. Check that
`GET /healthz` reports `service: "msrit-ocr"`, `protocol_version: 1` and the
same `instance_id` before sending an image. Stop the owned process when the
application exits; SIGTERM on Unix requests graceful shutdown. A port owned
by another process is an error, not a worker to reuse.

The frozen smoke test launches the executable with an empty `PATH`, no Python
environment overrides and a temporary working directory. It checks identity,
at least one exact synthetic recognition, zero wrong codes, blank-image
abstention, shutdown and, with the flag above, managing-parent death. The test
harness uses Python/Pillow to draw synthetic images; the worker does not use
the machine's Python installation. No real portal images or student data are
needed.

#### External OCR client and source operation

The npm client remains available for applications that already operate their
own OCR endpoint. It needs only Node.js; it neither downloads nor launches a
worker. From a source checkout or the installed package directory, developers
can run the same CLI with Python 3.12:

```bash
python -m pip install --only-binary=:all: -r requirements-ocr.txt
python -m ocr_service --port 8765
```

`python -m ocr_service` accepts the same `--instance-id` and `--parent-pid`
options as the frozen executable. Without an instance ID, health reports
`instance_id: null`. The existing optional Compose deployment is also
available: `docker compose -f ocr_service/compose.yaml up -d --build --wait`.
It publishes only `127.0.0.1:8765` on the host.

`requirements-ocr.txt` pins DdddOCR and the Python runtime dependencies;
`requirements-ocr-build.txt` also pins PyInstaller. DdddOCR 1.6.1 and its
distributed model files come from the [upstream project](https://github.com/sml2h3/ddddocr)
under its MIT licence. The bundle retains dependency licence metadata and
third-party notices. Keep these files when redistributing a runtime; this
repository's PolyForm licence does not replace third-party terms.

```js
const { createOcrClient, DEFAULT_OCR_ENDPOINT } = require('msrit-scraper/ocr');

const recognize = createOcrClient({ endpoint: DEFAULT_OCR_ENDPOINT });
const onSecurityCode = async (request) => {
  let code;
  try {
    code = await recognize(request);
  } catch {
    request.signal?.throwIfAborted();
  }
  return code ?? askThePerson(request.image, request.mime);
};
// Pass onSecurityCode to createSession() or scrape().
```

The same exports are available from `msrit-scraper`. To fail the login on an
abstention, pass `recognize` directly as `onSecurityCode`. The client takes
`{ endpoint, timeoutMs?, headers? }` and returns an async function accepting
`{ image, mime, signal? }`. The deadline for the entire request defaults to
10 seconds, including the response body. The client reads up to 4 KiB, rejects
redirects and requires a JSON response with an uppercase five-character ASCII
alphanumeric code or `null`. HTTP and protocol failures throw
`Error('OCR request failed.')`. Caller cancellation raises the abort signal's
original reason.

#### HTTP contract

`POST /v1/ocr` expects `Content-Type: application/json` and an
uncompressed UTF-8 body with the base64 image and its MIME type.

```json
{"image":"<base64 image bytes>","mime":"image/png"}
```

Send a single PNG (`image/png`) or JPEG (`image/jpeg`) image. Limits are
256 KiB decoded, 349,784 bytes for the JSON body, 1,000,000 pixels, 4,096 pixels
on the longest side, and a width-to-height ratio between 0.5 and 32 inclusive.
The default and beta models must agree on the five-character code on both the
original image and the central crop. The crop removes 4.5% of the width and
12% of the height from each side on the corresponding axis, rounded to pixels.
Each model must have at least 0.95 confidence on the crop.

| Status | Response |
| --- | --- |
| 200 | `{"code":"A0B23"}` on agreement, or `{"code":null}` when either model abstains or disagrees |
| 400 | `{"error":"invalid_request"}` for malformed JSON or base64, or `{"error":"invalid_image"}` for invalid image bytes or geometry |
| 408 | `{"error":"request_timeout"}` when uploading the body takes over 3 seconds |
| 413 | `{"error":"payload_too_large"}` when the body or decoded image exceeds the byte limit |
| 415 | `{"error":"unsupported_media_type"}` for a non-JSON content type or compressed request |
| 500 | `{"error":"inference_failed"}` if recognition fails internally |
| 503 | The worker is unavailable or already handling a request |
| 504 | `{"error":"inference_timeout"}` when recognition takes over 6 seconds |

The service admits one request at a time with no queue. After an inference
deadline or a disconnect, CPU work already running may finish and keeps the
slot until it exits. `GET /healthz` returns the following after model warmup,
including while the OCR slot is busy:

```json
{"status":"ok","service":"msrit-ocr","protocol_version":1,"instance_id":null}
```

A managed worker reports the supplied UUID instead of `null`.

#### Privacy

The OCR request body carries the image and MIME type. Portal credentials,
cookies, and student records stay with the scraper. The service processes
images and codes in memory, marks its responses `Cache-Control: no-store`,
and disables access logs in the CLI and Compose configuration. The supplied service binds
to loopback on the host and has no application authentication. For a remote
deployment, put it behind an authenticated HTTPS reverse proxy with request
and response body logging disabled. Pass authentication headers such as
`Authorization` through the client's explicit `headers` option. The client
accepts plain HTTP only on `localhost`, `127.0.0.1` and `[::1]`, and rejects
credentials, query strings and fragments in endpoint URLs.

#### Tests

Run the synthetic OCR tests from a source checkout.

```bash
npm ci
node --test test/ocr.test.js test/securityCode.test.js
.venv/bin/python -m pip install -r requirements-ocr.txt httpx==0.28.1
.venv/bin/python -m unittest discover -s test/python -v
```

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
| `PortalSecurityCodeError` | `security_code_no_provider`, `security_code_abstained`, `security_code_timeout`, `security_code_too_many_wrong` | The login needed a code and could not get a right one. |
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

### Name and logo

The licence covers the code, not the "Better University" name or logo. Forks
and other projects may not use them.
