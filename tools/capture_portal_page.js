#!/usr/bin/env node
/**
 * Records the shape of a portal page, for a contributor who needs to update a
 * parser after the portal changes.
 *
 * In one real logged-in browser session it:
 *   1. logs in the way the library does, so the DOM is what a student sees;
 *   2. records every link on the dashboard (this is how a page's `task=`
 *      parameter is discovered rather than guessed);
 *   3. clicks each requested nav link and saves the page's HTML, a screenshot
 *      and every control on it (links, forms, selects with their options,
 *      buttons);
 *   4. opens each in-page tab it can identify and saves the DOM after each,
 *      because a tabbed page's other panels may not be in the initial HTML;
 *   5. follows one `--follow` link if asked, for pages paginated by a link.
 *
 * **The saved files contain the logged-in student's real data** (name, USN,
 * marks, ...). They are written to a private folder outside the repository
 * (by default under the system temporary directory), and the tool prints that
 * path. Do not commit them or paste them into an issue. When you add a test
 * fixture, write it by hand from the page's shape with made-up values.
 *
 * Credentials: JSON on stdin or a prompt on a terminal, like `msrit-scrape`.
 *
 * Usage:
 *   node tools/capture_portal_page.js --all
 *   node tools/capture_portal_page.js "EVENTS" "EXAM HISTORY"
 *   node tools/capture_portal_page.js "TIME TABLE" --slug timetable --follow next --out ~/portal-captures
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { parseArgs } = require('node:util');

/** The pages the library reads. `--all` captures these in one login. */
const ALL_PAGES = ['TIME TABLE', 'EVENTS'];

const slugify = (value) => value.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

function log(level, message) {
  process.stderr.write(`[${new Date().toISOString()}] [${level}] ${message}\n`);
}

/**
 * Every link, form, select and button on whatever page is currently open.
 * Deliberately unfiltered: the point of this tool is to find a control whose
 * name is not known yet, and a filter can only hide it.
 */
async function describeControls(page) {
  return page.evaluate(() => {
    const text = (el) => (el?.innerText || el?.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 120);
    return {
      title: document.title,
      url: location.href,
      links: Array.from(document.querySelectorAll('a')).map((a) => ({
        text: text(a),
        href: a.getAttribute('href'),
        onclick: a.getAttribute('onclick'),
      })),
      forms: Array.from(document.querySelectorAll('form')).map((f) => ({
        action: f.getAttribute('action'),
        method: f.getAttribute('method'),
        fields: Array.from(f.querySelectorAll('input,select,textarea')).map((i) => ({
          tag: i.tagName.toLowerCase(),
          type: i.getAttribute('type'),
          name: i.getAttribute('name'),
          id: i.getAttribute('id'),
          // Option labels describe a picker's shape and their values often
          // carry the key the page is addressed by (an academic year, a week).
          options: i.tagName === 'SELECT'
            ? Array.from(i.querySelectorAll('option')).map((o) => `${o.getAttribute('value')} = ${text(o)}`)
            : undefined,
        })),
      })),
      buttons: Array.from(document.querySelectorAll('button,input[type=button],input[type=submit]')).map((b) => ({
        text: text(b) || b.getAttribute('value'),
        id: b.getAttribute('id'),
        name: b.getAttribute('name'),
        onclick: b.getAttribute('onclick'),
      })),
      // Tabs that switch panels in-page. A tabbed portal page often renders
      // every panel up front, but not always; when it does not, the other
      // panels are invisible to a single save.
      tabs: Array.from(document.querySelectorAll('.uk-tab a, [uk-switcher] a, [role="tab"], .nav-tabs a'))
        .map((t, index) => ({ index, text: text(t), href: t.getAttribute('href') }))
        .filter((t) => t.text),
    };
  });
}

/** A nav link by what it says, not by a `task=` value that is not known yet. */
function findNavLink(links, wanted) {
  const want = wanted.trim().toLowerCase().replace(/\s+/g, ' ');
  const norm = (s) => (s || '').trim().toLowerCase().replace(/\s+/g, ' ');
  return (
    links.find((l) => norm(l.text) === want && l.href) ||
    links.find((l) => norm(l.text).includes(want) && l.href) ||
    null
  );
}

async function savePage(page, slug, outDir) {
  const write = (name, contents) => {
    fs.writeFileSync(path.join(outDir, name), contents, { encoding: 'utf-8', mode: 0o600 });
    log('INFO', `Wrote ${name}`);
  };
  write(`${slug}.html`, await page.content());
  await page.screenshot({ path: path.join(outDir, `${slug}.png`), fullPage: true }).catch(() => {});
  log('INFO', `Wrote ${slug}.png`);
  const controls = await describeControls(page);
  write(`${slug}.controls.json`, JSON.stringify(controls, null, 2));
  return controls;
}

/**
 * The portal rejects a direct page.goto() on detail URLs, so navigation has to
 * come from a real in-page click. `target` is stripped so the click stays in
 * this tab. Returns false when the anchor is not on the page at all, rather
 * than waiting out a navigation that was never triggered.
 */
async function clickHref(page, href, { expectNavigation = true } = {}) {
  const present = await page.evaluate((h) => {
    const a = document.querySelector(`a[href="${h}"]`);
    if (!a) return false;
    a.removeAttribute('target');
    return true;
  }, href);
  if (!present) return false;

  const nav = expectNavigation
    ? page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 20_000 }).catch(() => null)
    : Promise.resolve(null);
  await page.evaluate((h) => document.querySelector(`a[href="${h}"]`)?.click(), href);
  await nav;
  await page.waitForTimeout(1_500);
  return true;
}

/**
 * Visits each named nav page in the already-open session and saves it into
 * `outDir`. The portal's whole nav is present on every page, so this hops from
 * one page to the next; the dashboard is only revisited if a link is missing.
 * Exported so the navigation can be tested against a fake portal without a login.
 */
async function capturePages(page, labels, { follow = null, outDir } = {}) {
  log('INFO', "Recording the dashboard's links...");
  let current = await savePage(page, 'dashboard', outDir);

  const captured = [];
  const missed = [];

  for (const label of labels) {
    const slug = slugify(label);
    let link = findNavLink(current.links, label);
    if (!link) {
      log('INFO', `"${label}" is not on this page; returning to the dashboard.`);
      const home = findNavLink(current.links, 'HOME');
      if (home && (await clickHref(page, home.href))) current = await describeControls(page);
      link = findNavLink(current.links, label);
    }
    if (!link) {
      log('WARN', `No "${label}" link found. dashboard.controls.json lists every link on the nav.`);
      missed.push(label);
      continue;
    }

    log('INFO', `"${link.text}" -> ${link.href}`);
    if (!(await clickHref(page, link.href))) {
      log('WARN', `The "${label}" link vanished before it could be clicked.`);
      missed.push(label);
      continue;
    }
    await page.waitForSelector('table tr td, .uk-tab, .cn-coe-head', { timeout: 30_000 }).catch(() => {});

    current = await savePage(page, slug, outDir);
    captured.push(label);
    log('INFO', `Captured "${label}": ${current.url.split('?')[0]}`);

    // Tabs switch panels without navigating, so each click is cheap and the
    // DOM afterwards is the only place that panel exists.
    for (const tab of current.tabs) {
      if (!tab.href || !tab.href.startsWith('#')) continue;
      log('INFO', `  opening tab "${tab.text}"`);
      if (await clickHref(page, tab.href, { expectNavigation: false })) {
        await savePage(page, `${slug}-tab-${tab.index}-${slugify(tab.text).slice(0, 30)}`, outDir);
      }
    }

    if (follow && labels.length === 1) {
      const pattern = new RegExp(follow, 'i');
      const next = current.links.find((l) => pattern.test(`${l.text || ''} ${l.href || ''}`) && l.href?.startsWith('index.php'));
      if (!next) {
        log('WARN', `Nothing matched --follow "${follow}".`);
      } else {
        log('INFO', `Following "${next.text}" -> ${next.href}`);
        if (await clickHref(page, next.href)) current = await savePage(page, `${slug}-followed`, outDir);
      }
    }
  }

  return { captured, missed };
}

async function main(argv) {
  const { values, positionals } = parseArgs({
    args: argv,
    options: {
      all: { type: 'boolean' },
      slug: { type: 'string' },
      follow: { type: 'string' },
      out: { type: 'string' },
    },
    allowPositionals: true,
  });
  const labels = values.all ? ALL_PAGES : positionals;
  if (labels.length === 0) {
    process.stderr.write('Usage: node tools/capture_portal_page.js "<NAV LINK TEXT>" ["<ANOTHER>" ...] [--slug name] [--follow pattern] [--out DIR]\n');
    process.stderr.write('       node tools/capture_portal_page.js --all\n');
    process.stderr.write(`\n--all captures, in one login: ${ALL_PAGES.join(', ')}\n`);
    return 2;
  }
  if (values.slug && labels.length > 1) {
    process.stderr.write('--slug names a single page; with several pages each is named after its own nav link.\n');
    return 2;
  }

  // Loaded here so a test can require this file without the rest of the library.
  const { createSession } = require('../src/index');
  const { createLineReader, promptCredentials, parseCredentials, ask, writeCodeImage } = require('../src/cli/input');
  const { PortalSecurityCodeError } = require('../src/errors');

  const fromStdin = !process.stdin.isTTY;
  const credentials = fromStdin ? parseCredentials(await createLineReader().rest()) : await promptCredentials();

  const runSlug = values.slug || (labels.length === 1 ? slugify(labels[0]) : 'portal');
  const base = values.out ? path.resolve(values.out) : path.join(os.tmpdir(), 'msrit-scraper-captures');
  fs.mkdirSync(base, { recursive: true, mode: 0o700 });
  const outDir = fs.mkdtempSync(path.join(base, `${runSlug}-`));
  process.stderr.write(`\nCaptured files will contain your real portal data and are written to:\n  ${outDir}\nDo not commit or share them.\n\n`);

  const session = await createSession({
    credentials,
    log,
    onSecurityCode: async ({ image, mime, attempt, maxAttempts }) => {
      if (fromStdin) throw new PortalSecurityCodeError('no_provider');
      const { file, remove } = writeCodeImage(image, mime);
      try {
        process.stderr.write(`Type the security code shown in this image (attempt ${attempt} of ${maxAttempts}):\n  ${file}\n`);
        return await ask('Security code: ');
      } finally {
        remove();
      }
    },
  });
  try {
    await session.login();
    const { captured, missed } = await capturePages(session.raw.page, labels, { follow: values.follow, outDir });
    log('INFO', `Captured ${captured.length} page(s) in one login: ${captured.join(', ') || '(none)'}`);
    if (missed.length) log('WARN', `Not found in the nav: ${missed.join(', ')}`);
  } finally {
    await session.close();
  }
  log('INFO', `Done. Everything is in ${outDir}`);
  return 0;
}

if (require.main === module) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; }).catch((err) => {
    log('ERROR', String(err.message).split('\n')[0]);
    process.exitCode = 1;
  });
}

module.exports = { capturePages, findNavLink, slugify, ALL_PAGES };
