const { test } = require('node:test');
const assert = require('node:assert/strict');
const { PlaywrightPortalSession } = require('../src/playwrightSession');

// Exercise the navigation chain without launching a browser. DOM parsing is
// covered by timetableParse.test.js's local fixture server.
function semester({ current = 5, repeated = false, dataIndexes = [], infinite = false } = {}) {
  const dates = Array.from({ length: infinite ? 101 : 11 }, (_, index) => {
    const date = new Date('2026-08-03T00:00:00Z');
    date.setUTCDate(date.getUTCDate() + 7 * index);
    return date.toISOString().slice(0, 10);
  });
  let position = current;
  const clicks = [];
  const logs = [];
  const session = new PlaywrightPortalSession({ usn: 'fixture', dob: {}, secondFactor: {}, log: (...args) => logs.push(args) });
  session.page = { evaluate: async () => 'timetable' };
  session.clickThrough = async href => {
    if (href === 'timetable') return;
    position = Number(href);
    clicks.push(position);
  };
  session.readTimetablePage = async () => {
    const link = index => index < 0 || index >= dates.length ? null : { href: String(index), weekStart: dates[index] };
    return {
      days: [{
        dayName: 'Monday',
        dateText: dates[position].split('-').reverse().join('-'),
        rows: dataIndexes.includes(position) ? [{ time: '09:00 - 10:00', course: '24CY51 - Data', faculty: 'Dr. Test', room: '1', batch: null }] : [],
      }],
      prev: link(repeated ? position : position - 1),
      next: link(repeated ? position : position + 1),
    };
  };
  return { session, dates, clicks, logs };
}

test('first fill walks the whole semester', async () => {
  const { session, dates, clicks } = semester();
  const weeks = await session.getTimetableWeeks();
  assert.deepEqual(weeks.map(w => w.week_start), dates);
  assert.deepEqual(clicks, [4, 3, 2, 1, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
});

test('repeat walk covers current ±2', async () => {
  const { session, dates, clicks, logs } = semester();
  const weeks = await session.getTimetableWeeks({ windowWeeks: 2 });
  assert.deepEqual(weeks.map(w => w.week_start), dates.slice(3, 8));
  assert.deepEqual(clicks, [4, 3, 4, 5, 6, 7]);
  assert.ok(logs.every(([level]) => level !== 'WARN'), 'a window budget is an expected stop');
});

test('window still stops when the portal runs out of links', async () => {
  const { session, dates, clicks } = semester({ current: 10 });
  const weeks = await session.getTimetableWeeks({ windowWeeks: 2 });
  assert.deepEqual(weeks.map(w => w.week_start), dates.slice(8));
  assert.deepEqual(clicks, [9, 8, 9, 10]);
});

test('a zero-week window stays on the current page', async () => {
  const { session, dates, clicks } = semester();
  const weeks = await session.getTimetableWeeks({ windowWeeks: 0 });
  assert.deepEqual(weeks.map(w => w.week_start), [dates[5]]);
  assert.deepEqual(clicks, []);
});

test('repeated link targets stop both windowed and full walks', async () => {
  for (const windowWeeks of [undefined, 2]) {
    const { session, clicks } = semester({ repeated: true });
    const weeks = await session.getTimetableWeeks({ windowWeeks });
    assert.equal(weeks.length, 1);
    assert.deepEqual(clicks, [5, 5]);
  }
});

test('a window near the semester start does not extend beyond current +2', async () => {
  const { session, dates, clicks } = semester({ current: 1 });
  const weeks = await session.getTimetableWeeks({ windowWeeks: 2 });
  assert.deepEqual(weeks.map(w => w.week_start), dates.slice(0, 4));
  assert.deepEqual(clicks, [0, 1, 2, 3]);
});

test('empty-stop ends four empty weeks beyond data in each direction', async () => {
  const { session, dates, clicks, logs } = semester({ current: 50, dataIndexes: [49, 50, 51], infinite: true });
  const weeks = await session.getTimetableWeeks({ stopAfterEmptyWeeks: 4 });

  assert.deepEqual(weeks.map(w => w.week_start), dates.slice(45, 56));
  assert.equal(Math.min(...clicks), 45);
  assert.equal(Math.max(...clicks), 55);
  assert.ok(logs.some(([level, message]) => level === 'INFO' && message.includes('Stopped walking prev after 4')));
  assert.ok(logs.some(([level, message]) => level === 'INFO' && message.includes('Stopped walking next after 4')));
  assert.ok(logs.every(([level]) => level !== 'WARN'));
});

test('a two-week empty gap does not stop the walk', async () => {
  const { session, dates } = semester({ current: 5, dataIndexes: [0, 1, 2, 5, 6, 7] });
  const weeks = await session.getTimetableWeeks({ stopAfterEmptyWeeks: 4 });
  assert.deepEqual(weeks.map(w => w.week_start), dates);
});

test('unset empty-stop keeps today\'s full-walk budget', async () => {
  const { session, clicks, logs } = semester({ current: 50, dataIndexes: [50], infinite: true });
  const weeks = await session.getTimetableWeeks();
  assert.equal(clicks.length, 90);
  assert.equal(weeks.length, 61);
  assert.ok(logs.some(([level, message]) => level === 'WARN' && message.includes('Stopped walking prev after 30')));
  assert.ok(logs.some(([level, message]) => level === 'WARN' && message.includes('Stopped walking next after 60')));
});

test('window and empty-stop apply together', async () => {
  const { session, dates, clicks } = semester({ current: 5, dataIndexes: [3, 4, 5, 6, 7] });
  const weeks = await session.getTimetableWeeks({ windowWeeks: 2, stopAfterEmptyWeeks: 4 });
  assert.deepEqual(weeks.map(w => w.week_start), dates.slice(3, 8));
  assert.deepEqual(clicks, [4, 3, 4, 5, 6, 7]);
});
