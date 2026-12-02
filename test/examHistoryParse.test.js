/**
 * The Exam History parser, in two halves.
 *
 * The pure half (src/examHistoryParse.js) is exercised directly.
 * The DOM half (PlaywrightPortalSession.getExamHistory) runs a real browser
 * against a local HTTP server serving the synthetic fixture, the same approach as
 * timetableParse.test.js, and no network access to parents.msrit.edu at all.
 *
 * Run with: node --test test/
 */
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { URL } = require('node:url');
const { PlaywrightPortalSession } = require('../src/playwrightSession');
const {
  academicHistoryFromPage,
  backlogCourseCode,
  badgeParts,
  isAudit,
  numberOrNull,
  portalStamp,
  termParts,
} = require('../src/examHistoryParse');
const fixtures = require('./fixtures/examHistoryPages');

// ---------------------------------------------------------------- pure half

test('reads a badge whose label the portal states twice', () => {
  // The portal writes this shape: a space before the second colon and none
  // before the first. Taking the text after the last colon handles all three
  // shapes at once.
  assert.deepEqual(badgeParts(' CGPA: CGPA : 6.00'), { label: 'CGPA', value: '6.00' });
  assert.deepEqual(badgeParts(' SGPA: 4.50'), { label: 'SGPA', value: '4.50' });
  assert.deepEqual(badgeParts(' Credits Registered : 20 '), { label: 'Credits Registered', value: '20' });
  // Empty on the first session — there is no running average before the first
  // result, so this is a fact rather than a missing field.
  assert.deepEqual(badgeParts(' CGPA: '), { label: 'CGPA', value: null });
  assert.deepEqual(badgeParts('Back-Log Courses'), { label: 'Back-Log Courses', value: null });
});

test('never turns a non-number into NaN', () => {
  assert.equal(numberOrNull('20'), 20);
  assert.equal(numberOrNull(' 5.50 '), 5.50);
  assert.equal(numberOrNull('0'), 0);
  assert.equal(numberOrNull('Audit'), null);
  assert.equal(numberOrNull(''), null);
  assert.equal(numberOrNull(null), null);
});

test('recognises an audited course', () => {
  assert.equal(isAudit(' Audit'), true);
  assert.equal(isAudit('audit '), true);
  assert.equal(isAudit('3'), false);
  assert.equal(isAudit(''), false);
});

test('splits the (T)/(P) suffix the back-log table adds and the session tables do not', () => {
  assert.deepEqual(backlogCourseCode('24AAA11 (T) '), { code: '24AAA11', kind: 'theory' });
  assert.deepEqual(backlogCourseCode('24CCCL13 (P) '), { code: '24CCCL13', kind: 'practical' });
  // A session table's bare code stays whole rather than being guessed at.
  assert.deepEqual(backlogCourseCode('24AAA11'), { code: '24AAA11', kind: null });
  assert.deepEqual(backlogCourseCode(''), { code: null, kind: null });
});

test('says what it can about a session caption and keeps it verbatim regardless', () => {
  assert.deepEqual(termParts('ODD Feb 2025'), {
    term: 'ODD Feb 2025', parity: 'odd', supplementary: false, year: 2025, month: 2,
  });
  assert.deepEqual(termParts('Even May 2026'), {
    term: 'Even May 2026', parity: 'even', supplementary: false, year: 2026, month: 5,
  });
  // A supplementary sitting names no month, and is not a semester.
  assert.deepEqual(termParts('Even Supplementary 2025'), {
    term: 'Even Supplementary 2025', parity: 'even', supplementary: true, year: 2025, month: null,
  });
  // Nothing recognised, and the caption still survives intact.
  assert.deepEqual(termParts('Something New'), {
    term: 'Something New', parity: null, supplementary: false, year: null, month: null,
  });
});

test('reads the portal\'s dd/mm/yyyy stamp, and rejects impossible ones', () => {
  assert.equal(portalStamp('Last Updated On: 01/01/2026'), '2026-01-01');
  assert.equal(portalStamp('31/02/2026'), null);
  assert.equal(portalStamp('nothing here'), null);
});

test('warns rather than inventing when the page is missing its sections', () => {
  const parsed = academicHistoryFromPage({ cards: [], tables: [] });
  assert.deepEqual(parsed.cumulative, { credits_earned: null, credits_remaining: null, cgpa: null });
  assert.deepEqual(parsed.backlogs, []);
  assert.deepEqual(parsed.semesters, []);
  assert.ok(parsed.warnings.some((w) => /back-log/i.test(w)));
  assert.ok(parsed.warnings.some((w) => /exam-session/i.test(w)));
});

// ----------------------------------------------------------------- DOM half

const DASHBOARD = `<!doctype html><html><body>
  <a href="index.php?option=com_history&task=getResult">EXAM HISTORY</a>
</body></html>`;

let server;
let baseUrl;

before(async () => {
  server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    res.setHeader('Content-Type', 'text/html');
    if (url.searchParams.get('task') !== 'getResult') return res.end(DASHBOARD);
    return res.end(fixtures.examHistoryPage());
  });
  await new Promise((resolve) => server.listen(0, resolve));
  baseUrl = `http://localhost:${server.address().port}`;
});

after(async () => {
  await new Promise((resolve) => server.close(resolve));
});

async function openSession() {
  const session = new PlaywrightPortalSession({
    usn: '1MS00XX000',
    dob: { dd: '01', mm: '01', yyyy: '2000' },
    secondFactor: { type: 'father_mobile', value: '1234' },
    log: () => {},
  });
  await session.open();
  await session.page.goto(`${baseUrl}/index.php`);
  return session;
}

test('reads the whole page in one navigation', async () => {
  const session = await openSession();
  try {
    const history = await session.getExamHistory({ log: () => {} });

    assert.deepEqual(history.cumulative, { credits_earned: 32, credits_remaining: 128, cgpa: 5.50 });
    assert.equal(history.portal_updated_on, '2026-01-01');
    assert.deepEqual(history.warnings, [], 'a complete page produces no warnings');

    // The footer row is not a course, and its badge is the total.
    assert.equal(history.backlogs.length, 3);
    assert.equal(history.backlog_credits, 8);
    assert.ok(!history.backlogs.some((b) => !b.course_code), 'no course without a code');
    assert.deepEqual(history.backlogs[0], {
      course_code: '24AAA11', course_kind: 'theory',
      course_name: 'Sample Theory Course', credits: 3, attempts: 3,
    });
    assert.equal(history.backlogs[2].course_kind, 'practical');

    assert.deepEqual(
      history.semesters.map((s) => s.term),
      ['ODD Feb 2025', 'Even May 2025', 'Even Supplementary 2025', 'Even May 2026'],
      'the page\'s own order, oldest first',
    );

    const first = history.semesters[0];
    assert.equal(first.credits_registered, 20);
    assert.equal(first.credits_earned, 10);
    assert.equal(first.sgpa, 4.50);
    assert.equal(first.cgpa, null, 'no running average before the first result');

    // The doubled label, read correctly.
    assert.equal(history.semesters[1].cgpa, 6.00);
    assert.equal(history.semesters.at(-1).cgpa, 5.50);

    const supplementary = history.semesters[2];
    assert.equal(supplementary.supplementary, true);
    assert.equal(supplementary.month, null);
    assert.equal(supplementary.year, 2025);
  } finally {
    await session.close();
  }
});

test('keeps an audited course, with no number where the portal wrote none', async () => {
  const session = await openSession();
  try {
    const history = await session.getExamHistory({ log: () => {} });
    const internship = history.semesters.at(-1).courses.find((c) => c.course_code === '24INT410');

    assert.deepEqual(internship, {
      course_code: '24INT410',
      course_name: 'INTER/ INTRA INSTITUTIONAL INTERNSHIP',
      credits_registered: null,
      credits_earned: null,
      gpa: 0,
      grade: 'PP',
      audited: true,
    });
  } finally {
    await session.close();
  }
});

test('lets a course repeat across sessions, because that is what a backlog is', async () => {
  const session = await openSession();
  try {
    const history = await session.getExamHistory({ log: () => {} });
    const attempts = history.semesters
      .flatMap((s) => s.courses.filter((c) => c.course_code === '24AAA11').map((c) => ({ term: s.term, grade: c.grade })));

    assert.deepEqual(attempts, [
      { term: 'ODD Feb 2025', grade: 'F' },
      { term: 'Even Supplementary 2025', grade: 'AB' },
      { term: 'Even May 2026', grade: 'AB' },
    ]);
  } finally {
    await session.close();
  }
});

test('throws a compatibility error rather than guessing when the nav link is gone', async () => {
  const session = await openSession();
  try {
    await session.page.setContent('<!doctype html><html><body>no nav here</body></html>');
    await assert.rejects(
      () => session.getExamHistory({ log: () => {} }),
      /Exam History link not found/,
    );
  } finally {
    await session.close();
  }
});
