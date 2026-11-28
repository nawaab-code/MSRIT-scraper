/**
 * Coverage for PlaywrightPortalSession's DOM parsing. Runs a real
 * browser against a local HTTP server serving hand-built, synthetic fixture
 * HTML (never captured from the live portal, no real student data), with no
 * network access to parents.msrit.edu at all. It catches selectors that
 * break when the portal's markup changes.
 *
 * Run with: node --test test/
 */
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { URL } = require('node:url');
const { PlaywrightPortalSession } = require('../src/playwrightSession');
const fixtures = require('./fixtures/portalPages');

// A 2x2 red PNG, just large enough to prove the mugshot fetch path works end-to-end.
const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFUlEQVR42mP8z8BQz0AEYBxVSF+FABJADveWkH6oAAAAAElFTkSuQmCC',
  'base64',
);

let server;
let baseUrl;

before(async () => {
  server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const task = url.searchParams.get('task');
    res.setHeader('Content-Type', task === null && url.pathname.endsWith('.png') ? 'image/png' : 'text/html');

    if (url.pathname.endsWith('student-photo.png')) {
      res.end(TINY_PNG);
    } else if (task === 'attendencelist') {
      res.end(fixtures.attendanceDetail);
    } else if (task === 'ciedetails') {
      res.end(fixtures.cieDetail);
    } else if (task === 'studFee') {
      res.end(fixtures.feeProfile);
    } else if (url.searchParams.get('courses') === 'none') {
      // The dashboard as it renders once course registration is cleared.
      res.end(fixtures.dashboardNoCourses);
    } else if (url.searchParams.get('withPhoto') === '1') {
      // Matches PlaywrightPortalSession.getMugshotBuffer()'s
      // `img[src*="photo" i]` selector — a bare class="profile-img" on the
      // <img> itself does NOT match that code's `.profile-img img` clause,
      // which looks for an <img> *inside* a .profile-img wrapper instead.
      res.end(fixtures.dashboard.replace('<table>', '<img src="student-photo.png"><table>'));
    } else {
      res.end(fixtures.dashboard);
    }
  });
  await new Promise((resolve) => server.listen(0, resolve));
  baseUrl = `http://localhost:${server.address().port}`;
});

after(async () => {
  await new Promise((resolve) => server.close(resolve));
});

async function openSessionAt(path) {
  const session = new PlaywrightPortalSession({
    usn: '1MS00XX000',
    dob: { dd: '01', mm: '01', yyyy: '2000' },
    secondFactor: { type: 'father_mobile', value: '1234' },
    log: () => {},
  });
  await session.open();
  await session.page.goto(`${baseUrl}${path}`);
  return session;
}

test('getDashboard parses courses, student name, program, semester, section', async () => {
  const session = await openSessionAt('/index.php');
  try {
    const data = await session.getDashboard();
    assert.equal(data.studentName, 'TEST STUDENT A');
    assert.equal(data.program, 'B.E-CY');
    assert.equal(data.semester, 4);
    assert.equal(data.section, 'A');
    assert.equal(data.courses.length, 2);
    assert.deepEqual(
      data.courses.map((c) => c.code),
      ['CS301', 'CS302'],
    );
    const first = data.courses[0];
    assert.equal(first.name, 'Data Structures');
    assert.equal(first.attendance, 85);
    assert.equal(first.courseId, 101);
    assert.equal(first.secId, 1);
    assert.equal(first.semId, 4);
    assert.ok(first.attLink.includes('task=attendencelist'));
    assert.ok(first.cieLink.includes('task=ciedetails'));
  } finally {
    await session.close();
  }
});

test('getDashboard leaves missing identity and enrollment absent', async () => {
  const session = new PlaywrightPortalSession({
    usn: '1MS00XX099',
    dob: { dd: '01', mm: '01', yyyy: '2000' },
    secondFactor: { type: 'father_mobile', value: '1234' },
    log: () => {},
  });
  await session.open();
  try {
    await session.page.setContent('<html><body><table><tr><td>A</td><td>B</td><td>C</td><td>D</td><td>50</td><td><a href="x?task=attendencelist">a</a></td></tr></table></body></html>');
    const data = await session.getDashboard();
    assert.equal(data.studentName, null);
    assert.equal(data.program, null);
    assert.equal(data.semester, null);
    assert.equal(data.section, null);
  } finally {
    await session.close();
  }
});

test('getDashboard returns an empty course list (not an error) when registration is cleared', async () => {
  // Pairs with dashboardReady.test.js: login succeeds on this page, so the
  // parser is what has to cope with it. Profile fields still parse.
  const session = await openSessionAt('/index.php?courses=none');
  try {
    const data = await session.getDashboard();
    assert.deepEqual(data.courses, []);
    assert.equal(data.studentName, 'TEST STUDENT A');
    assert.equal(data.program, 'B.E-CY');
    assert.equal(data.semester, 5);
    assert.equal(data.section, 'A');
  } finally {
    await session.close();
  }
});

test('getAttendanceDetail parses records and summary counts, then returns to the dashboard', async () => {
  const session = await openSessionAt('/index.php');
  try {
    const dashboard = await session.getDashboard();
    const detail = await session.getAttendanceDetail(dashboard.courses[0].attLink);
    assert.equal(detail.records.length, 3);
    assert.deepEqual(detail.records[0], { date: '01-07-2026', timeSlot: '1', status: 'Present' });
    assert.equal(detail.totalPresent, 34);
    assert.equal(detail.totalAbsent, 6);
    assert.equal(detail.stillToGo, 0);
    // Back on the dashboard, ready for the next course.
    assert.equal(await session.page.locator('a[href*="task=attendencelist"]').count(), 2);
  } finally {
    await session.close();
  }
});

test('getCIEDetail maps header row to each data row by position', async () => {
  const session = await openSessionAt('/index.php');
  try {
    const dashboard = await session.getDashboard();
    const marks = await session.getCIEDetail(dashboard.courses[0].cieLink);
    assert.equal(marks.length, 1);
    assert.deepEqual(marks[0], {
      ATTENDANCE: '34/40',
      IA1: '18/20',
      IA2: '17/20',
      ELIGIBILITY: 'Eligible',
      'FINAL CIE': '35/40',
    });
  } finally {
    await session.close();
  }
});

test('getFeeProfile extracts every labeled field', async () => {
  const session = await openSessionAt('/index.php');
  try {
    const profile = await session.getFeeProfile();
    assert.deepEqual(profile, {
      email: 'student@example.com',
      mobile: '9999999999',
      quota: 'General',
      categoryClaimed: 'GM',
      categoryAlloted: 'GM',
      courseFull: 'Computer Science and Engineering (Cyber Security)',
      batch: '2024',
    });
  } finally {
    await session.close();
  }
});

test('getFeeProfile throws when the Student Basic Details block is missing (portal layout changed)', async () => {
  const session = await openSessionAt('/index.php');
  try {
    await session.page.setContent('<html><body><div>Nothing useful here</div></body></html>');
    await assert.rejects(() => session.getFeeProfile(), /FEE link not found/);
  } finally {
    await session.close();
  }
});

test('getMugshotBuffer returns null when the portal has no photo for this student', async () => {
  const session = await openSessionAt('/index.php');
  try {
    const buffer = await session.getMugshotBuffer();
    assert.equal(buffer, null);
  } finally {
    await session.close();
  }
});

test('getMugshotBuffer downloads the photo when one is present', async () => {
  const session = await openSessionAt('/index.php?withPhoto=1');
  try {
    const buffer = await session.getMugshotBuffer();
    assert.ok(Buffer.isBuffer(buffer));
    assert.ok(buffer.equals(TINY_PNG));
  } finally {
    await session.close();
  }
});
