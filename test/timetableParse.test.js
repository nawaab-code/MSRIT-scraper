/**
 * The Time Table parser, in two halves.
 *
 * The pure half (src/timetableParse.js) is exercised directly.
 * The DOM half (PlaywrightPortalSession.getTimetableWeeks) runs a real
 * browser against a local HTTP server serving the synthetic fixtures, the same
 * approach as sessionParsing.test.js, and no network access to
 * parents.msrit.edu at all.
 *
 * Run with: node --test test/
 */
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { URL } = require('node:url');
const { PlaywrightPortalSession } = require('../src/playwrightSession');
const {
  courseParts,
  isoWeekday,
  plainDateFromPortal,
  timeRange,
  weekStartOf,
  weeksFromDayTables,
} = require('../src/timetableParse');
const fixtures = require('./fixtures/timetablePages');

// ---------------------------------------------------------------- pure half

test('reads the portal\'s dd-mm-yyyy dates, and rejects impossible ones', () => {
  assert.equal(plainDateFromPortal('07-09-2026'), '2026-09-07');
  assert.equal(plainDateFromPortal('  12-09-2026 '), '2026-09-12');
  // `new Date` would roll 31 February over to March and place a class on a
  // day that does not exist.
  assert.equal(plainDateFromPortal('31-02-2026'), null);
  assert.equal(plainDateFromPortal('2026-09-07'), null);
  assert.equal(plainDateFromPortal(''), null);
});

test('derives the weekday and week key from the date the portal states', () => {
  assert.equal(isoWeekday('2026-09-07'), 1); // Monday
  assert.equal(isoWeekday('2026-09-12'), 6); // Saturday
  assert.equal(weekStartOf('2026-09-12'), '2026-09-07');
  assert.equal(weekStartOf('2026-09-07'), '2026-09-07');
});

test('splits a time range, and refuses anything that is not one', () => {
  assert.deepEqual(timeRange('09:00 - 09:55'), { start: '09:00', end: '09:55' });
  assert.deepEqual(timeRange('9:00 - 9:55'), { start: '09:00', end: '09:55' });
  assert.deepEqual(timeRange('13:45 - 15:35'), { start: '13:45', end: '15:35' });
  assert.equal(timeRange('from nine to ten'), null);
  assert.equal(timeRange(''), null);
});

test('splits the course cell on the first separator only', () => {
  // Course names carry hyphens of their own; the code never does.
  assert.deepEqual(courseParts('24CY51 - FOUNDATIONS OF AI & ML'), { code: '24CY51', name: 'FOUNDATIONS OF AI & ML' });
  assert.deepEqual(courseParts('24CYE551 - SECURE CODING USING C/C++'), { code: '24CYE551', name: 'SECURE CODING USING C/C++' });
  assert.deepEqual(courseParts('24CY99 - A COURSE - WITH A DASH'), { code: '24CY99', name: 'A COURSE - WITH A DASH' });
  // A name with no code is still worth showing, so it is kept whole.
  assert.deepEqual(courseParts('A COURSE WITH NO CODE'), { code: null, name: 'A COURSE WITH NO CODE' });
  assert.deepEqual(courseParts(''), { code: null, name: null });
});

test('groups day tables into weeks, keyed on the Monday of each', () => {
  const { weeks, warnings } = weeksFromDayTables([
    { dayName: 'Saturday', dateText: '12-09-2026', rows: [{ time: '09:00 - 10:50', course: '24CYL57 - LAB', faculty: 'E', room: 'Lab', batch: '' }] },
    { dayName: 'Monday', dateText: '07-09-2026', rows: [{ time: '09:00 - 09:55', course: '24CY51 - AI', faculty: 'A', room: 'CRD 407', batch: 'BATCH 1' }] },
    { dayName: 'Tuesday', dateText: '15-09-2026', rows: [{ time: '09:00 - 09:55', course: '24CY53 - CNS', faculty: 'E', room: 'CRD 407', batch: '' }] },
  ]);

  assert.deepEqual(weeks.map((w) => w.week_start), ['2026-09-07', '2026-09-14']);
  // Slots sort by weekday then start time, regardless of the page's order.
  assert.deepEqual(weeks[0].slots.map((s) => [s.day, s.start]), [[1, '09:00'], [6, '09:00']]);
  assert.deepEqual(weeks[0].slots[0], {
    day: 1, start: '09:00', end: '09:55',
    course_code: '24CY51', course_name: 'AI', faculty: 'A', room: 'CRD 407', lab_batch: 'BATCH 1',
  });
  assert.equal(weeks[0].slots[1].lab_batch, null, 'an empty batch cell is null, not ""');
  assert.deepEqual(warnings, []);
});

test('collapses a row the portal repeats verbatim, but keeps real overlaps', () => {
  // The live page does repeat a row — a Friday listing the same 13:45
  // ENVIRONMENTAL STUDIES twice. Two different courses at the same hour is a
  // different thing, and both are kept.
  const repeated = { time: '13:45 - 14:40', course: '24HS510 - ENVIRONMENTAL STUDIES', faculty: 'X', room: 'CRD 407', batch: '' };
  const overlapping = { time: '13:45 - 15:35', course: '24CY52 - ADVANCED COMPUTER NETWORKS', faculty: 'Y', room: 'CRD 508', batch: '' };
  const { weeks } = weeksFromDayTables([
    { dayName: 'Friday', dateText: '11-09-2026', rows: [repeated, repeated, overlapping] },
  ]);
  assert.deepEqual(weeks[0].slots.map((s) => s.course_code), ['24HS510', '24CY52']);
});

test('drops a day whose date cannot be read rather than placing it by name', () => {
  // Placing it by day name is the one error that would put a class on the
  // wrong date for a whole section.
  const { weeks, warnings } = weeksFromDayTables([
    { dayName: 'Thursday', dateText: '31-02-2026', rows: [{ time: '09:00 - 09:55', course: '24CY51 - AI' }] },
  ]);
  assert.deepEqual(weeks, []);
  assert.match(warnings[0], /Unreadable date/);
});

test('warns when the stated day name disagrees with the stated date', () => {
  const { weeks, warnings } = weeksFromDayTables([
    { dayName: 'Friday', dateText: '07-09-2026', rows: [{ time: '09:00 - 09:55', course: '24CY51 - AI' }] },
  ]);
  // The date is the half to trust; 2026-09-07 is a Monday.
  assert.equal(weeks[0].slots[0].day, 1);
  assert.match(warnings[0], /is a Monday/);
});

// ----------------------------------------------------------------- DOM half

const DASHBOARD = `<!doctype html><html><body>
  <a href="index.php?option=com_studentdashboard&controller=studentdashboard&task=timetable">TIME TABLE</a>
</body></html>`;

let server;
let baseUrl;

before(async () => {
  server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    res.setHeader('Content-Type', 'text/html');
    if (url.searchParams.get('task') !== 'timetable') return res.end(DASHBOARD);

    // The portal states the week each link leads to; the fake serves the page
    // that week's start asks for, like the real one.
    const start = url.searchParams.get('nextstart') || url.searchParams.get('prevstart');
    if (start === '2026-09-14') return res.end(fixtures.weekMissingAHoliday);
    if (start === '2026-09-21') return res.end(fixtures.lastWeekOfSemester);
    if (start === '2026-08-31') {
      // One week back, and no "previous" beyond it — the semester's start.
      return res.end(fixtures.timetablePage({
        days: [fixtures.dayTable('Monday', '31-08-2026', [['09:00 - 09:55', '24CY51 - FOUNDATIONS OF AI &amp; ML', 'A. EXAMPLE', 'CRD 407', '']])],
        next: { start: '2026-09-07', end: '2026-09-12' },
        prev: null,
      }));
    }
    return res.end(fixtures.weekWithEveryShape);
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

test('walks the semester in both directions and returns every week it was shown', async () => {
  const session = await openSession();
  try {
    const weeks = await session.getTimetableWeeks({ log: () => {} });

    assert.deepEqual(
      weeks.map((w) => w.week_start),
      ['2026-08-31', '2026-09-07', '2026-09-14', '2026-09-21'],
      'forward to the end of the semester, and back to its start',
    );

    const current = weeks.find((w) => w.week_start === '2026-09-07');
    assert.equal(current.slots.length, 5);
    assert.deepEqual(current.slots[0], {
      day: 1, start: '09:00', end: '09:55',
      course_code: '24CY51', course_name: 'FOUNDATIONS OF AI & ML',
      faculty: 'DR. A. EXAMPLE', room: 'CRD 407', lab_batch: null,
    });
    assert.equal(current.slots.find((s) => s.course_code === '24CYE551').lab_batch, 'BATCH 1');
    assert.equal(current.slots.at(-1).day, 6, 'Saturday is part of the teaching week');

    // A holiday is a day with no table, and simply contributes no slots.
    const holidayWeek = weeks.find((w) => w.week_start === '2026-09-14');
    assert.equal(holidayWeek.slots.length, 1);
    assert.ok(!holidayWeek.slots.some((s) => s.day === 1), 'Monday 14-09 was a holiday');
  } finally {
    await session.close();
  }
});

test('drops unreadable rows without failing the week around them', async () => {
  const session = await openSession();
  try {
    await session.page.goto(`${baseUrl}/index.php`);
    await session.page.setContent(fixtures.weekWithUnparseableRows);
    const { days } = await session.readTimetablePage();
    const { weeks, warnings } = weeksFromDayTables(days);

    assert.equal(weeks.length, 1);
    assert.deepEqual(weeks[0].slots.map((s) => s.course_name), ['A COURSE WITH NO CODE']);
    assert.ok(warnings.some((w) => /Unreadable time/.test(w)));
    assert.ok(warnings.some((w) => /Unreadable date/.test(w)));
  } finally {
    await session.close();
  }
});

test('stops at the end of the semester, where there is no next link', async () => {
  const session = await openSession();
  try {
    await session.page.setContent(fixtures.lastWeekOfSemester);
    const page = await session.readTimetablePage();
    assert.equal(page.next, null, 'the walk terminates on the portal running out of weeks');
    assert.equal(page.prev.weekStart, '2026-09-14');
  } finally {
    await session.close();
  }
});
