/**
 * The capture tool's navigation: the part that hops from page to page inside
 * one login. It is a contributor utility, but it is the thing a person runs
 * against the live portal, so a loop that stalls or misses a page
 * costs a real login to discover. Driven here against a fake portal with a
 * real browser; no network access to parents.msrit.edu at all.
 *
 * Run with: node --test test/
 */
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { URL } = require('node:url');
const { launchChrome } = require('./helpers/browser');
const os = require('node:os');
const { capturePages, findNavLink, slugify } = require('../tools/capture_portal_page');

// Captures go to a private temporary folder, never into the repository.
const OUT_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'msrit-capture-test-'));

/** The portal's whole nav is present on every page — that is what makes one login enough. */
const NAV = `
  <a href="index.php?task=dashboard">HOME</a>
  <a href="index.php?task=timetable">TIME TABLE</a>
  <a href="index.php?option=com_bvbsims&task=calenderdisplay&yearId=">EVENTS</a>
  <a href="index.php?option=com_history&task=getResult">EXAM HISTORY</a>`;

const page = (body) => `<!doctype html><html><body>${NAV}${body}</body></html>`;

let server;
let baseUrl;
let browser;
let browserPage;

before(async () => {
  server = http.createServer((req, res) => {
    const task = new URL(req.url, 'http://localhost').searchParams.get('task');
    res.setHeader('Content-Type', 'text/html');
    if (task === 'timetable') return res.end(page('<table><tr><td>a timetable</td></tr></table>'));
    if (task === 'calenderdisplay') return res.end(page('<h3 class="cn-coe-head">Start Date : 2026-08-24</h3><table><tr><td>a calendar</td></tr></table>'));
    if (task === 'getResult') return res.end(page('<table><tr><td>exam history</td></tr></table>'));
    return res.end(page('<table><tr><td>the dashboard</td></tr></table>'));
  });
  await new Promise((resolve) => server.listen(0, resolve));
  baseUrl = `http://localhost:${server.address().port}`;
  browser = await launchChrome();
});

after(async () => {
  await browser?.close();
  await new Promise((resolve) => server.close(resolve));
  fs.rmSync(OUT_DIR, { recursive: true, force: true });
});

beforeEach(async () => {
  fs.rmSync(OUT_DIR, { recursive: true, force: true });
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const context = await browser.newContext();
  browserPage = await context.newPage();
  await browserPage.goto(`${baseUrl}/index.php`);
});

const saved = () => fs.readdirSync(OUT_DIR).filter((f) => f.endsWith('.html')).sort();

test('finds a nav link by what it says', () => {
  const links = [{ text: 'TIME TABLE', href: 'a' }, { text: 'EVENTS', href: 'b' }];
  assert.equal(findNavLink(links, 'events').href, 'b');
  assert.equal(findNavLink(links, 'time table').href, 'a');
  assert.equal(findNavLink(links, 'PLACEMENT'), null);
});

test('captures several pages in ONE session, without logging in again', async () => {
  // The point: several pages cost one login, not one login each.
  const { captured, missed } = await capturePages(browserPage, ['TIME TABLE', 'EVENTS', 'EXAM HISTORY'], { outDir: OUT_DIR });

  assert.deepEqual(captured, ['TIME TABLE', 'EVENTS', 'EXAM HISTORY']);
  assert.deepEqual(missed, []);
  assert.deepEqual(saved(), ['dashboard.html', 'events.html', 'exam-history.html', 'time-table.html']);

  // Each file is the page it claims to be, not the same page saved three times.
  const read = (f) => fs.readFileSync(path.join(OUT_DIR, f), 'utf8');
  assert.match(read('time-table.html'), /a timetable/);
  assert.match(read('events.html'), /a calendar/);
  assert.match(read('exam-history.html'), /exam history/);
});

test('carries on past a page the nav does not have, and reports it', async () => {
  const { captured, missed } = await capturePages(browserPage, ['TIME TABLE', 'PLACEMENT', 'EVENTS'], { outDir: OUT_DIR });

  assert.deepEqual(captured, ['TIME TABLE', 'EVENTS'], 'a missing page must not abort the run');
  assert.deepEqual(missed, ['PLACEMENT']);
});

test('writes the controls and a screenshot beside every page', async () => {
  await capturePages(browserPage, ['EVENTS'], { outDir: OUT_DIR });
  const files = fs.readdirSync(OUT_DIR);
  assert.ok(files.includes('events.controls.json'));
  assert.ok(files.includes('events.png'));

  const controls = JSON.parse(fs.readFileSync(path.join(OUT_DIR, 'events.controls.json'), 'utf8'));
  assert.ok(controls.links.some((l) => l.text === 'EXAM HISTORY'), 'the nav is recorded on every page');
});

test('slugifies a nav label into a filename', () => {
  assert.equal(slugify('TIME TABLE'), 'time-table');
  assert.equal(slugify("Other CoE's"), 'other-coe-s');
});
