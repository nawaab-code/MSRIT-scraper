const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { PlaywrightPortalSession } = require('../src/playwrightSession');
const fixtures = require('./fixtures/portalPages');
const nested = require('./fixtures/scraplingNestedTables');
const { ScraplingReader } = require('../src/scraplingReader');
let server, base;
const counts = { fetch: 0, navigation: 0 };
// Distinct detail navigations by task. Real Google Chrome can fire a `_blank`
// popup navigation more than once, so a raw count flakes; the set of distinct
// tasks reached does not.
const navTasks = new Set();
before(async () => {
  server = http.createServer((req, res) => {
    res.setHeader('Content-Type', 'text/html');
    const url = new URL(req.url, 'http://localhost');
    const isFetch = req.headers['sec-fetch-dest'] === 'empty';
    if (url.searchParams.has('task')) {
      counts[isFetch ? 'fetch' : 'navigation']++;
      if (!isFetch) navTasks.add(url.searchParams.get('task'));
      if (!req.headers.cookie?.includes('test-session=ok') || !req.headers.referer?.startsWith(base)) {
        res.writeHead(401); res.end(fixtures.loginForm); return;
      }
      if (url.searchParams.get('external')) { res.writeHead(303, { Location: 'http://127.0.0.1:1/do-not-send-cookies' }); res.end(); return; }
      if (url.searchParams.get('redirect') && !url.searchParams.get('landed')) { res.writeHead(303, { Location: req.url + '&landed=1' }); res.end(); return; }
      if (url.searchParams.get('limited')) { res.writeHead(429); res.end(); return; }
      if (url.searchParams.get('maintenance')) { res.end('<table><tr><td>Maintenance</td></tr></table>'); return; }
      if (url.searchParams.get('slow')) { res.end('<div>Loading details...</div>'); return; }
      if (url.searchParams.get('verifiedempty')) {
        res.end(url.searchParams.get('task') === 'attendencelist'
          ? '<table><tr><th>No.</th><th>Date</th><th>Time</th><th>Status</th></tr></table>'
          : '<table><tr><th>IA1</th><th>IA2</th></tr></table>'); return;
      }
      if (url.searchParams.get('httpexpired') && !req.headers['sec-fetch-dest']) { res.end(fixtures.loginForm); return; }
      if (url.searchParams.get('incompatible') && counts.navigation === 1) { res.end(fixtures.loginForm); return; }
      if (url.searchParams.get('lateincompatible') && counts.navigation === 2) { res.end(fixtures.loginForm); return; }
      let html = url.searchParams.get('task') === 'attendencelist' ? fixtures.attendanceDetail : fixtures.cieDetail;
      if (url.searchParams.get('partialsummary')) html = html.replace('STILL TO GO [0]', 'STILL TO GO [N/A]');
      if (url.searchParams.get('rawlabels')) html = html.replace('PRESENT [34]', 'Present[34]').replace('ABSENT [6]', 'Absent [6]').replace('STILL TO GO [0]', 'Still to go [0]').replace('ELIGIBILITY', 'Eligibility').replace('<td>1</td><td>Present</td>', '<td>  1\n </td><td>Present</td>') + '<style>p,th {text-transform:uppercase}</style>';
      res.end(html + '<script>window.detailScriptRan = true;</script>');
    } else {
      res.setHeader('Set-Cookie', 'test-session=ok; HttpOnly; SameSite=Lax');
      const extra = ['incompatible', 'lateincompatible', 'limited', 'partialsummary', 'httpexpired', 'rawlabels', 'maintenance', 'verifiedempty'].filter(key => url.searchParams.has(key)).map(key => `&${key}=1`).join('');
      res.end(fixtures.dashboard.replaceAll('&secId=1', `&secId=1${extra}`));
    }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => new Promise(resolve => server.close(resolve)));

async function sessionFor(query = '', mode = 'auto') {
  const session = new PlaywrightPortalSession({ usn: 'TEST', dob: {}, secondFactor: {}, academicsMode: mode, scrapling: { python: process.env.SCRAPLING_PYTHON } });
  await session.open();
  await session.page.goto(`${base}/index.php${query}`);
  counts.fetch = 0; counts.navigation = 0; navTasks.clear();
  return session;
}

test('the default academics mode is plain browser navigation, and an option overrides it', () => {
  const options = { usn: 'TEST', dob: {}, secondFactor: {} };
  assert.equal(new PlaywrightPortalSession(options).academicsMode, 'navigation');
  assert.equal(new PlaywrightPortalSession({ ...options, academicsMode: 'auto' }).academicsMode, 'auto');
  assert.equal(new PlaywrightPortalSession({ ...options, academicsMode: 'scrapling' }).academicsMode, 'scrapling');
});

test('an incompatible tab falls back once then uses established navigation for the session', async () => {
  const session = await sessionFor('?incompatible=1');
  try {
    const { courses } = await session.getDashboard();
    assert.equal((await session.getAttendanceDetail(courses[0].attLink)).totalPresent, 34);
    assert.equal((await session.getCIEDetail(courses[0].cieLink))[0].IA1, '18/20');
    assert.equal(counts.fetch, 0);
    assert.equal(session.academicsStats.fallback, 1);
  } finally { await session.close(); }
});

test('rate limiting aborts rather than issuing a navigation retry', async () => {
  const session = await sessionFor('?limited=1');
  try {
    const { courses } = await session.getDashboard();
    await assert.rejects(session.getAttendanceDetail(courses[0].attLink), err => err.rateLimited);
    assert.equal(session.rateLimited, true);
    assert.deepEqual(counts, { fetch: 0, navigation: 1 });
  } finally { await session.close(); }
});

test('navigation mode reads every detail by clicking through, with no fast path', async () => {
  const session = await sessionFor('', 'navigation');
  try {
    const { courses } = await session.getDashboard();
    assert.equal((await session.getAttendanceDetail(courses[0].attLink)).records.length, 3);
    assert.equal(counts.fetch, 0);
    assert.equal(session.academicsStats.opened, 0);
  } finally { await session.close(); }
});

test('attendance records still parse when the portal omits a numeric remaining-classes count', async () => {
  const session = await sessionFor('?partialsummary=1');
  try {
    const { courses } = await session.getDashboard();
    const detail = await session.getAttendanceDetail(courses[0].attLink);
    assert.equal(detail.stillToGo, null);
    assert.equal(detail.totalPresent, 34);
    assert.equal(detail.records.length, 3);
    assert.deepEqual(session.academicsStats, { opened: 1, fallback: 0 });
  } finally { await session.close(); }
});

test('reused detail tab never returns stale attendance or CIE and closes with its session', async () => {
  const session = await sessionFor();
  let detailTab;
  try {
    const { courses } = await session.getDashboard();
    const att = await session.getAttendanceDetail(courses[0].attLink);
    detailTab = session.academicPage;
    assert.equal((await session.getCIEDetail(courses[0].cieLink))[0].IA1, '18/20');
    assert.deepEqual(await session.getAttendanceDetail(courses[0].attLink), att);
    assert.deepEqual(await session.getAttendanceDetail(courses[0].attLink), att);
    assert.equal(session.academicPage, detailTab);
    assert.equal(session.page.context().pages().length, 2);
    assert.deepEqual(counts, { fetch: 0, navigation: 4 });
    assert.equal(session.page.url(), `${base}/index.php`);
    assert.equal(session.academicsStats.fallback, 0);
  } finally { await session.close(); }
  assert.equal(detailTab.isClosed(), true);
});

test('reused detail tab closes when a later request is rate limited without retrying', async () => {
  const session = await sessionFor('?limited=1');
  try {
    const { courses } = await session.getDashboard();
    const attendanceLink = courses[0].attLink.replace('&limited=1', '');
    await session.page.evaluate(({ original, replacement }) => {
      Array.from(document.querySelectorAll('a')).find(a => a.getAttribute('href') === original).setAttribute('href', replacement);
    }, { original: courses[0].attLink, replacement: attendanceLink });
    await session.getDashboard(); // Refresh cached link inventory after a dashboard change.
    await session.getAttendanceDetail(attendanceLink);
    const detailTab = session.academicPage;
    await assert.rejects(session.getCIEDetail(courses[0].cieLink), err => err.rateLimited);
    assert.equal(detailTab.isClosed(), true);
    assert.equal(session.page.context().pages().length, 1);
    assert.deepEqual(counts, { fetch: 0, navigation: 2 });
    await assert.rejects(session.getCIEDetail(courses[0].cieLink), err => err.rateLimited);
    assert.deepEqual(counts, { fetch: 0, navigation: 2 });
  } finally { await session.close(); }
});

for (const mode of ['navigation', 'auto', 'scrapling']) {
  test(`${mode}: maintenance detail pages are rejected and never reported as empty reads`, async () => {
    const session = await sessionFor('?maintenance=1', mode);
    try {
      const { courses } = await session.getDashboard();
      await assert.rejects(session.getAttendanceDetail(courses[0].attLink), /Unrecognized academic response/);
      await assert.rejects(session.getCIEDetail(courses[0].cieLink), /Unrecognized academic response/);
      assert.equal(session.page.url(), `${base}/index.php?maintenance=1`);
    } finally { await session.close(); }
  });
  test(`${mode}: recognised header-only tables are valid empty section reads`, async () => {
    const session = await sessionFor('?verifiedempty=1', mode);
    try {
      const { courses } = await session.getDashboard();
      const attendance = await session.readAcademicSection('attendance', courses[0].attLink);
      const cie = await session.readAcademicSection('cie', courses[0].cieLink);
      assert.equal(attendance.recognized, true);
      assert.deepEqual(attendance.data.records, []);
      assert.equal(cie.recognized, true);
      assert.deepEqual(cie.data, []);
    } finally { await session.close(); }
  });
}

test('navigation timeout preserves history instead of claiming an empty read', async () => {
  const session = await sessionFor('', 'navigation');
  try {
    await session.page.evaluate(() => {
      const anchor = document.querySelector('a[href*="task=attendencelist"]');
      anchor.setAttribute('href', anchor.getAttribute('href') + '&slow=1');
    });
    const { courses } = await session.getDashboard();
    const original = session.page.waitForSelector.bind(session.page);
    session.page.waitForSelector = (selector, options) => original(selector, { ...options, timeout: 100 });
    await assert.rejects(session.readAcademicSection('attendance', courses[0].attLink), /Timeout/);
    assert.equal(session.page.url(), `${base}/index.php`);
  } finally { await session.close(); }
});

test('browser nested tables read attendance and CIE once and reject unrelated headings', async () => {
  const session = await sessionFor();
  const { readAcademicPage } = require('../src/academicPage');
  try {
    await session.page.setContent(nested.attendance);
    const attendance = await session.page.evaluate(readAcademicPage, { kind: 'attendance' });
    assert.equal(attendance.recognized, true);
    assert.equal(attendance.data.records.length, 2);
    await session.page.setContent(nested.cie);
    const cie = await session.page.evaluate(readAcademicPage, { kind: 'cie' });
    assert.equal(cie.recognized, true);
    assert.deepEqual(cie.data, [{ IA1: '21', IA2: '24', Eligibility: 'Eligible' }, { 'Assignment 1': '8', 'Assignment 2': '9' }]);
    await session.page.setContent(nested.unrelatedHeadings);
    assert.equal((await session.page.evaluate(readAcademicPage, { kind: 'attendance' })).recognized, false);
  } finally { await session.close(); }
});

test('browser rejects incomplete attendance history even with recognised totals or headers', async () => {
  const session = await sessionFor();
  const { readAcademicPage } = require('../src/academicPage');
  const header = '<tr><th>No.</th><th>Date</th><th>Time</th><th>Status</th></tr>';
  try {
    for (const html of [
      `<table>${header}</table><p>PRESENT [8] ABSENT [2]</p>`,
      `<table>${header}<tr><td>1</td><td>not-a-date</td><td>09:00</td><td>Present</td></tr></table>`,
      `<table>${header}<tr><td>1</td><td>01-10-2026</td><td>09:00</td><td>Loading</td></tr></table>`,
    ]) {
      await session.page.setContent(html);
      assert.equal((await session.page.evaluate(readAcademicPage, { kind: 'attendance' })).recognized, false);
    }
  } finally { await session.close(); }
});

test('browser recognises portal test and assignment columns, including compact labels', async () => {
  const session = await sessionFor();
  const { readAcademicPage } = require('../src/academicPage');
  try {
    for (const headers of [
      ['T 1', 'T 2', 'T 3', 'T 4', 'A/Q 1', 'A/Q 2', 'A/Q 3', 'FINAL CIE', 'ATTENDANCE', 'ELIGIBILITY'],
      ['CIE1', 'IA1', 'ASSIGNMENT1'],
    ]) {
      await session.page.setContent(`<table><tr>${headers.map(h => `<th>${h}</th>`).join('')}</tr><tr>${headers.map(() => '<td>0</td>').join('')}</tr></table>`);
      const result = await session.page.evaluate(readAcademicPage, { kind: 'cie' });
      assert.equal(result.recognized, true);
      assert.deepEqual(result.data, [Object.fromEntries(headers.map(h => [h, '0']))]);
    }
  } finally { await session.close(); }
});

test('browser cannot verify CIE from eligibility or a filtered final total alone', async () => {
  const session = await sessionFor();
  const { readAcademicPage } = require('../src/academicPage');
  try {
    for (const header of ['ELIGIBILITY', 'FINAL CIE']) {
      await session.page.setContent(`<table><tr><th>${header}</th></tr><tr><td>Eligible</td></tr></table>`);
      assert.equal((await session.page.evaluate(readAcademicPage, { kind: 'cie' })).recognized, false);
    }
  } finally { await session.close(); }
});

test('a closed detail tab is recreated and the previous page cannot supply stale data', async () => {
  const session = await sessionFor();
  try {
    const { courses } = await session.getDashboard();
    await session.getAttendanceDetail(courses[0].attLink);
    const firstTab = session.academicPage;
    await firstTab.close();
    assert.equal((await session.getCIEDetail(courses[0].cieLink))[0].IA1, '18/20');
    assert.notEqual(session.academicPage, firstTab);
    assert.equal(session.page.context().pages().length, 2);
    assert.equal(session.academicsStats.fallback, 0);
  } finally { await session.close(); }
});

test('an incompatible response after reuse closes the tab and falls back without stale marks', async () => {
  const session = await sessionFor('?lateincompatible=1');
  try {
    const { courses } = await session.getDashboard();
    await session.getAttendanceDetail(courses[0].attLink);
    const detailTab = session.academicPage;
    assert.equal((await session.getCIEDetail(courses[0].cieLink))[0].IA1, '18/20');
    assert.equal(detailTab.isClosed(), true);
    assert.equal(session.page.context().pages().length, 1);
    assert.equal(session.academicsStats.fallback, 1);
    assert.equal((await session.getAttendanceDetail(courses[0].attLink)).records.length, 3);
    assert.equal(session.academicsStats.fallback, 1);
  } finally { await session.close(); }
});

test('Scrapling reuses authenticated cookies/referer and exactly matches rendered summaries, rows and marks', { skip: !process.env.SCRAPLING_PYTHON }, async () => {
  const session = await sessionFor('?rawlabels=1', 'scrapling');
  try {
    const { courses } = await session.getDashboard();
    const att = await session.getAttendanceDetail(courses[0].attLink);
    const cie = await session.getCIEDetail(courses[0].cieLink);
    assert.equal(session.academicsStats.http, 2);
    assert.equal(session.academicsStats.http_fallback, undefined);
    assert.equal(session.page.context().pages().length, 1);
    session.academicsMode = 'auto';
    assert.deepEqual(att, await session.getAttendanceDetail(courses[0].attLink));
    assert.deepEqual(cie, await session.getCIEDetail(courses[0].cieLink));
    assert.equal(await session.page.evaluate(() => window.detailScriptRan), undefined);
    assert.equal(session.page.url(), `${base}/index.php?rawlabels=1`);
  } finally { await session.close(); }
  assert.equal(session.scrapling, null);
});

test('an expired HTTP session falls back once to the authenticated browser without publishing empty data', { skip: !process.env.SCRAPLING_PYTHON }, async () => {
  const session = await sessionFor('?httpexpired=1', 'scrapling');
  try {
    const { courses } = await session.getDashboard();
    assert.equal((await session.getAttendanceDetail(courses[0].attLink)).totalPresent, 34);
    assert.equal((await session.getCIEDetail(courses[0].cieLink))[0].IA1, '18/20');
    assert.equal(session.academicsStats.http_fallback, 1);
    assert.equal(session.scrapling, null);
  } finally { await session.close(); }
});

test('Scrapling rate limits stop the session without a browser retry', { skip: !process.env.SCRAPLING_PYTHON }, async () => {
  const session = await sessionFor('?limited=1', 'scrapling');
  try {
    const { courses } = await session.getDashboard();
    await assert.rejects(session.getAttendanceDetail(courses[0].attLink), err => err.rateLimited);
    await assert.rejects(session.getCIEDetail(courses[0].cieLink), err => err.rateLimited);
    assert.equal(counts.navigation, 1);
    assert.equal(session.academicsStats.opened, 0);
    assert.equal(session.academicsStats.http_fallback, undefined);
  } finally { await session.close(); }
});

test('a missing Python runtime keeps academic refresh working through the browser', async () => {
  const session = await sessionFor('', 'scrapling');
  session.scrapling = new ScraplingReader('missing-bu-python-fixture');
  try {
    session.prepareAcademicReader();
    const { courses } = await session.getDashboard();
    assert.equal((await session.getAttendanceDetail(courses[0].attLink)).totalPresent, 34);
    assert.equal((await session.getCIEDetail(courses[0].cieLink))[0].IA1, '18/20');
    assert.equal(session.academicsStats.http_fallback, 1);
  } finally { await session.close(); }
});

test('closing a prepared academic session releases its Python process before any read', { skip: !process.env.SCRAPLING_PYTHON }, async () => {
  const session = new PlaywrightPortalSession({ usn: 'TEST', dob: {}, secondFactor: {}, academicsMode: 'scrapling', scrapling: { python: process.env.SCRAPLING_PYTHON } });
  session.prepareAcademicReader();
  const reader = session.scrapling;
  try {
    await reader.start();
    assert.ok(reader.child);
  } finally { await session.close(); }
  assert.equal(reader.child, null);
  assert.equal(session.scrapling, null);
});

test('Scrapling follows the portal same-origin 303 and refuses cross-origin redirects', { skip: !process.env.SCRAPLING_PYTHON }, async () => {
  const reader = new ScraplingReader(process.env.SCRAPLING_PYTHON);
  try {
    counts.navigation = 0;
    const input = { cookies: { 'test-session': 'ok' }, referer: base + '/index.php', ua: 'fixture', kind: 'attendance' };
    const redirected = await reader.read({ ...input, url: base + '/index.php?task=attendencelist&redirect=1' });
    assert.equal(redirected.recognized, true);
    assert.equal(redirected.requests, 2);
    assert.equal(redirected.data.records.length, 3);
    const external = await reader.read({ ...input, url: base + '/index.php?task=attendencelist&external=1' });
    assert.equal(external.status, 303);
    assert.equal(external.recognized, false);
    assert.equal(external.requests, 1);
    assert.equal(counts.navigation, 3);
  } finally { reader.close(); }
});
