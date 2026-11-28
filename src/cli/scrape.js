/**
 * The `msrit-scrape` command.
 *
 *   msrit-scrape [--stages a,b] [--credentials -] [--photo-file FILE] [--events ndjson]
 *                [--diagnostics-dir DIR] [--pace-ms N] [--timetable-window N] [--headed]
 *   msrit-scrape doctor
 *
 * stdout carries exactly one JSON document (the result), or with
 * `--events ndjson` one JSON object per line. Everything else goes to stderr.
 * The command writes no file unless a flag asks for one.
 */
const fs = require('node:fs');
const { parseArgs } = require('node:util');
const { scrape, STAGES, DEFAULT_STAGES } = require('../index');
const { ERROR_CODES, ChromeNotInstalledError, PortalSecurityCodeError } = require('../errors');
const { launchPortalBrowser } = require('../browserIdentity');
const { chromium } = require('playwright-core');
const { checkPortalIdentity } = require('../identityCheck');
const { createLineReader, promptCredentials, parseCredentials, ask, writeCodeImage } = require('./input');
const { EXIT, exitCodeForResult } = require('./exitCodes');

const USAGE = `Usage: msrit-scrape [options]
       msrit-scrape doctor

Reads your own records from the portal with your installed Google Chrome.

Credentials come from a prompt on a terminal, or from JSON on stdin:
  {"usn":"1MS00XX000","dob":{"dd":"01","mm":"01","yyyy":"2000"},
   "secondFactor":{"type":"father_mobile","value":"1234"}}
They are never taken from arguments or the environment.

Options:
  --stages LIST           comma separated: ${STAGES.join(', ')}
                          (default: ${DEFAULT_STAGES.join(',')})
  --credentials -         read credentials from stdin (the default when stdin is not a terminal,
                          and always with --events ndjson)
  --photo-file FILE       write the portal photo to FILE
  --events ndjson         write progress events as JSON lines on stdout; security codes are
                          requested with {"event":"security_code_required",...} and answered with a
                          {"code":"..."} line on stdin (credentials are then the first stdin line)
  --diagnostics-dir DIR   save page HTML and a screenshot there when a login fails
  --pace-ms N             wait at least N ms between portal requests
  --timetable-window N    read only N weeks around the current week
  --headed                show the Chrome window
  -h, --help              show this help

Exit codes: 0 ok, 1 failed or partial, 2 usage, 3 wrong credentials, 4 no security code,
            5 portal unreachable or blocking, 6 Chrome not installed.
`;

function fail(message) {
  process.stderr.write(`msrit-scrape: ${message}\n\n${USAGE}`);
  return EXIT.USAGE;
}

async function doctor() {
  let browser;
  try {
    browser = await launchPortalBrowser(chromium, {});
    const report = await checkPortalIdentity({ browser });
    process.stdout.write(`${JSON.stringify({ ok: report.ok, browser_version: browser.version(), leaks: report.leaks }, null, 2)}\n`);
    return report.ok ? EXIT.OK : EXIT.FAILED;
  } catch (err) {
    const code = err instanceof ChromeNotInstalledError ? ERROR_CODES.CHROME_NOT_INSTALLED : 'unknown';
    process.stdout.write(`${JSON.stringify({ ok: false, error: { code, message: String(err.message).split('\n')[0] } })}\n`);
    return code === ERROR_CODES.CHROME_NOT_INSTALLED ? EXIT.CHROME_NOT_INSTALLED : EXIT.FAILED;
  } finally {
    await browser?.close().catch(() => {});
  }
}

async function main(argv) {
  if (argv[0] === 'doctor') return doctor();
  let values;
  try {
    ({ values } = parseArgs({
      args: argv,
      options: {
        stages: { type: 'string' },
        credentials: { type: 'string' },
        'photo-file': { type: 'string' },
        events: { type: 'string' },
        'diagnostics-dir': { type: 'string' },
        'pace-ms': { type: 'string' },
        'timetable-window': { type: 'string' },
        headed: { type: 'boolean' },
        help: { type: 'boolean', short: 'h' },
      },
      allowPositionals: false,
    }));
  } catch (err) {
    return fail(err.message);
  }
  if (values.help) { process.stdout.write(USAGE); return EXIT.OK; }
  const ndjson = values.events === 'ndjson';
  if (values.events && !ndjson) return fail('--events only supports ndjson');
  if (values.credentials && values.credentials !== '-') return fail('--credentials only accepts "-" (stdin); credentials are never read from arguments');
  const stages = values.stages ? values.stages.split(',').map((s) => s.trim()).filter(Boolean) : [...DEFAULT_STAGES];
  const unknown = stages.filter((s) => !STAGES.includes(s));
  if (unknown.length) return fail(`unknown stage: ${unknown.join(', ')}`);
  const number = (name) => (values[name] === undefined ? undefined : Number.parseInt(values[name], 10));
  const paceMs = number('pace-ms');
  const window = number('timetable-window');
  if ([paceMs, window].some((n) => n !== undefined && !(n >= 0))) return fail('--pace-ms and --timetable-window need a non-negative number');

  const fromStdin = values.credentials === '-' || ndjson || !process.stdin.isTTY;
  const lines = fromStdin ? createLineReader() : null;
  let credentials;
  try {
    if (fromStdin) {
      const text = ndjson ? await lines.next() : await lines.rest();
      if (!text) return fail('no credentials on stdin');
      credentials = parseCredentials(text);
    } else {
      credentials = await promptCredentials();
    }
  } catch (err) {
    return fail(err.message);
  }

  const emit = (event) => { if (ndjson) process.stdout.write(`${JSON.stringify(event)}\n`); };
  const log = (level, message) => { if (level !== 'DEBUG') process.stderr.write(`[${level}] ${message}\n`); };

  const onSecurityCode = async ({ image, mime, attempt, maxAttempts }) => {
    if (ndjson) {
      emit({ event: 'security_code_required', image_b64: image, mime, attempt, max_attempts: maxAttempts });
      for (;;) {
        const line = await lines.next();
        if (line === null) throw new PortalSecurityCodeError('timeout');
        if (!line.trim()) continue;
        try {
          const answer = JSON.parse(line);
          if (typeof answer.code === 'string' && answer.code) return answer.code;
        } catch { /* wait for a well-formed line */ }
      }
    }
    if (!process.stdin.isTTY || fromStdin) throw new PortalSecurityCodeError('no_provider');
    const { file, remove } = writeCodeImage(image, mime);
    try {
      process.stderr.write(`The portal is showing a security code. Open this image and type what it shows (attempt ${attempt} of ${maxAttempts}):\n  ${file}\n`);
      return await ask('Security code: ');
    } finally {
      remove();
    }
  };

  let photoFile = null;
  let result;
  try {
    result = await scrape({
      credentials,
      stages,
      timetable: window === undefined ? {} : { windowWeeks: window },
      headless: !values.headed,
      ...(values['diagnostics-dir'] ? { diagnosticsDir: values['diagnostics-dir'] } : {}),
      ...(paceMs ? { pacing: { intervalMs: paceMs } } : {}),
      log,
      onSecurityCode,
      onStage: (stage) => emit({ event: 'stage', stage }),
      onProgress: (progress) => emit({ event: 'progress', ...progress }),
      onPhoto: async ({ bytes }) => {
        if (!values['photo-file']) return;
        fs.writeFileSync(values['photo-file'], bytes, { mode: 0o600 });
        photoFile = values['photo-file'];
      },
    });
  } catch (err) {
    lines?.close();
    // A TypeError means the credentials or options were malformed: a usage problem, not a portal one.
    if (err instanceof TypeError) return fail(err.message);
    throw err;
  }
  if (photoFile && result.photo) result.photo.file = photoFile;
  lines?.close();
  if (ndjson) emit({ event: 'result', result });
  else process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  return exitCodeForResult(result);
}

module.exports = { main, USAGE };
