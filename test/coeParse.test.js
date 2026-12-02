/**
 * The Calendar of Events parser, in two halves.
 *
 * The pure half (src/coeParse.js) is exercised directly. The DOM
 * half (PlaywrightPortalSession.getCoeCalendar) runs a real browser against the
 * synthetic fixtures, the same approach as sessionParsing.test.js, and no
 * network access to parents.msrit.edu at all.
 *
 * Run with: node --test test/
 */
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { URL } = require('node:url');
const { PlaywrightPortalSession } = require('../src/playwrightSession');
const {
  cleanCoeTitle,
  dateFromHeading,
  eventsFromMonths,
  kindFromClass,
  parseEventLine,
  parseMonthCaption,
  yearIdFromHref,
} = require('../src/coeParse');
const fixtures = require('./fixtures/coePages');

// ---------------------------------------------------------------- pure half

test('maps the portal\'s marker classes onto calendar kinds', () => {
  assert.equal(kindFromClass('cn-holiday'), 'holiday');
  assert.equal(kindFromClass('cn-minor-exam'), 'exam');
  // The legend declares four kinds; this CoE uses two. The other two are
  // matched by keyword rather than by a guessed class spelling.
  assert.equal(kindFromClass('cn-feedback'), 'feedback');
  assert.equal(kindFromClass('cn-marks-display'), 'display');
  assert.equal(kindFromClass('cn-something-new'), null, 'an unknown marker is reported, never mis-kinded');
});

test('reads a month caption', () => {
  assert.deepEqual(parseMonthCaption('August-2026'), { month: 8, year: 2026 });
  assert.deepEqual(parseMonthCaption('September-2026'), { month: 9, year: 2026 });
  assert.deepEqual(parseMonthCaption('Aug-2026'), { month: 8, year: 2026 }, 'the abbreviation the events list uses');
  // Matching a bare three-letter prefix would read this as August.
  assert.equal(parseMonthCaption('Augmented-2026'), null);
  assert.equal(parseMonthCaption('Augus-2026'), null);
  assert.equal(parseMonthCaption(''), null);
});

test('parses a single-day event, keeping a dash inside the title', () => {
  // "Ed-Milad" is why the date is matched explicitly instead of splitting on
  // the first dash.
  assert.deepEqual(parseEventLine('Aug 26th-Ed-Milad', { month: 8, year: 2026 }), {
    start_date: '2026-08-26', end_date: '2026-08-26', title: 'Ed-Milad',
  });
});

test('parses a multi-day range', () => {
  assert.deepEqual(parseEventLine('Oct 14th to Oct 16th - Minor Exam 1', { month: 10, year: 2026 }), {
    start_date: '2026-10-14', end_date: '2026-10-16', title: 'Minor Exam 1',
  });
});

test('takes the year from the month block, which the line never states', () => {
  assert.equal(parseEventLine('Dec 17th-Last Working Day', { month: 12, year: 2027 }).start_date, '2027-12-17');
});

test('refuses a line it cannot date', () => {
  assert.equal(parseEventLine('sometime next week - a thing', { month: 8, year: 2026 }), null);
  assert.equal(parseEventLine('', { month: 8, year: 2026 }), null);
});

test('joins titled events to the kind the grid marks them with', () => {
  const { events, markedDays, warnings } = eventsFromMonths([
    {
      caption: 'October-2026',
      markedDays: [{ day: '2', className: 'cn-holiday' }, { day: '14', className: 'cn-minor-exam' }],
      eventLines: ['Oct 2nd-Gandhi Jayanthi', 'Oct 14th to Oct 16th - Minor Exam 1'],
    },
  ]);

  assert.deepEqual(warnings, []);
  assert.deepEqual(events, [
    { start_date: '2026-10-02', end_date: '2026-10-02', title: 'Gandhi Jayanthi', kind: 'holiday' },
    { start_date: '2026-10-14', end_date: '2026-10-16', title: 'Minor Exam 1', kind: 'exam' },
  ]);
  assert.deepEqual(markedDays, [
    { date: '2026-10-02', kind: 'holiday' },
    { date: '2026-10-14', kind: 'exam' },
  ]);
});

test('leaves a milestone that is neither holiday nor exam unkinded', () => {
  // "Last Working Day" is a real entry on the calendar; inventing a kind for
  // it would be worse than admitting we do not know.
  const { events } = eventsFromMonths([
    { caption: 'December-2026', markedDays: [], eventLines: ['Dec 17th-Last Working Day'] },
  ]);
  assert.equal(events[0].kind, null);
});

test('infers a kind from the title when the grid marks nothing', () => {
  const { events } = eventsFromMonths([
    { caption: 'November-2026', markedDays: [], eventLines: ['Nov 3rd-Feedback window opens'] },
  ]);
  assert.equal(events[0].kind, 'feedback');
});

test('reports an unreadable caption or marker instead of guessing', () => {
  const { events, markedDays, warnings } = eventsFromMonths([
    { caption: 'Smarch-2026', markedDays: [{ day: '1', className: 'cn-holiday' }], eventLines: ['Mar 1st-Nothing'] },
    { caption: 'March-2026', markedDays: [{ day: '2', className: 'cn-mystery' }], eventLines: [] },
  ]);
  assert.deepEqual(events, []);
  assert.deepEqual(markedDays, []);
  assert.ok(warnings.some((w) => /Unreadable month caption/.test(w)));
  assert.ok(warnings.some((w) => /Unrecognised day marker/.test(w)));
});

test('reads the header fields', () => {
  assert.equal(
    cleanCoeTitle('COE For COE FOR THE B.E and B.ARCH 5th SEMESTER 2026-2027'),
    'COE FOR THE B.E and B.ARCH 5th SEMESTER 2026-2027',
  );
  assert.equal(dateFromHeading('Start Date : 2026-08-24'), '2026-08-24');
  assert.equal(dateFromHeading('End Date :'), null);
  assert.equal(yearIdFromHref('index.php?option=com_bvbsims&task=calenderdisplay&yearId=3'), '3');
  assert.equal(yearIdFromHref('index.php?option=com_bvbsims&task=calenderdisplay&yearId='), null);
});

// ----------------------------------------------------------------- DOM half

const DASHBOARD = `<!doctype html><html><body>
  <a href="index.php?option=com_bvbsims&controller=academiccal&task=calenderdisplay&yearId=">EVENTS</a>
</body></html>`;

let server;
let baseUrl;
let pageHtml = fixtures.fullCoe;

before(async () => {
  server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    res.setHeader('Content-Type', 'text/html');
    res.end(url.searchParams.get('task') === 'calenderdisplay' ? pageHtml : DASHBOARD);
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

test('reads the CoE, its cohorts and its events off the page', async () => {
  pageHtml = fixtures.fullCoe;
  const session = await openSession();
  try {
    const result = await session.getCoeCalendar({ log: () => {} });

    assert.equal(result.coe.title, 'COE FOR THE B.E and B.ARCH 5th SEMESTER 2026-2027');
    assert.equal(result.coe.start_date, '2026-08-24');
    assert.equal(result.coe.end_date, '2026-12-17');
    // The page opens on the student's own CoE; its id comes from matching that
    // title against the "Other CoE's" menu.
    assert.equal(result.coe.portal_id, '3');

    // "Associated To" is the cohorts this CoE covers, not the student's CoEs.
    assert.deepEqual(result.coe.cohorts_raw, fixtures.COHORTS);

    // The nav link carries a bare `yearId=`; only real CoEs are listed.
    assert.equal(result.otherCoes.length, fixtures.OTHER_COES.length);
    assert.ok(result.otherCoes.every((c) => c.portal_id));

    assert.deepEqual(
      result.events.map((e) => [e.start_date, e.end_date, e.kind, e.title]),
      [
        ['2026-08-24', '2026-08-24', null, 'Commencement of'],
        ['2026-08-26', '2026-08-26', 'holiday', 'Ed-Milad'],
        ['2026-10-02', '2026-10-02', 'holiday', 'Gandhi Jayanthi'],
        ['2026-10-14', '2026-10-16', 'exam', 'Minor Exam 1'],
        ['2026-12-14', '2026-12-14', null, 'Last Date for Withdrawal from the course'],
        ['2026-12-17', '2026-12-17', null, 'Last Working Day'],
      ],
    );
    // Sundays are marked holidays with no title of their own — kept, so the
    // calendar can decide, rather than discarded here.
    assert.ok(result.markedDays.length > result.events.length);
  } finally {
    await session.close();
  }
});

test('reads a CoE whose "Associated To" list is empty without failing', async () => {
  // Storing it is still right — another cohort may be added later — but no
  // student resolves to it, which the lane logs.
  pageHtml = fixtures.coeWithNoCohorts;
  const session = await openSession();
  try {
    const result = await session.getCoeCalendar({ log: () => {} });
    assert.deepEqual(result.coe.cohorts_raw, []);
    assert.ok(result.coe.title);
  } finally {
    await session.close();
  }
});
