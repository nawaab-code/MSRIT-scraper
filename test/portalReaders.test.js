/**
 * The portal readers (src/readers): a logged-in session in, plain data
 * out. The sessions here are test doubles; nothing is posted or saved.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  readDashboard, readFeeProfile, readPhoto, readAcademics, readTimetable, readCoeCalendar, readAcademicHistory,
} = require('../src/readers');

const courses = ['A', 'B'].map((code, i) => ({ code, name: code, courseId: i + 1, secId: 1, semId: 4, attendance: 75, attLink: code, cieLink: code }));
const attendanceData = { records: [{ date: '01-07-2026', timeSlot: '09:00', status: 'Present' }], totalPresent: 3, totalAbsent: 1, stillToGo: 6 };
const cieData = [{ IA1: '18/20' }];

function academicSession({ listed = courses, fail = {}, onRead } = {}) {
  const visited = [];
  return {
    visited,
    getDashboard: async () => { visited.push('dashboard'); return { courses: listed }; },
    readAcademicSection: async (kind, code) => {
      visited.push(`${kind}:${code}`);
      onRead?.(kind, code);
      if (fail.limited === code) throw Object.assign(new Error('Limited'), { rateLimited: true });
      if (fail.error === code) throw new Error('Fixture failure');
      return { recognized: fail.unrecognized !== kind, data: kind === 'attendance' ? attendanceData : cieData };
    },
    recoverToDashboard: async () => { visited.push('recover'); },
  };
}

test('the small readers hand back what the session read', async () => {
  const session = {
    getDashboard: async () => ({ courses: [], studentName: 'Synthetic Student', program: 'B.E-CY', semester: 1, section: 'A' }),
    getFeeProfile: async () => ({ email: 'fixture@example.invalid' }),
    getMugshotBuffer: async () => Buffer.from('photo'),
  };
  assert.equal((await readDashboard(session)).studentName, 'Synthetic Student');
  assert.equal((await readFeeProfile(session)).email, 'fixture@example.invalid');
  assert.deepEqual(await readPhoto(session), Buffer.from('photo'));
  assert.equal(await readPhoto({ getMugshotBuffer: async () => null }), null);
  await assert.rejects(readPhoto({ getMugshotBuffer: async () => { throw new Error('fetch failed'); } }), /fetch failed/);
});

test('readAcademics reads attendance then CIE per course and reports each course with its data', async () => {
  const session = academicSession();
  const stages = [], listed = [], reported = [];
  const result = await readAcademics(session, {
    onStage: (s) => stages.push(s),
    onCourses: (c) => listed.push(c),
    onCourse: async (course, data) => { reported.push([course.code, data]); },
  });
  assert.deepEqual(session.visited, ['dashboard', 'attendance:A', 'cie:A', 'attendance:B', 'cie:B']);
  assert.deepEqual(stages, ['dashboard', 'academics']);
  assert.equal(listed[0], courses);
  assert.equal(result.courses, courses);
  assert.deepEqual(reported.map(([code]) => code), ['A', 'B']);
  assert.deepEqual(reported[0][1], {
    summary: { percentage: 75, ...attendanceData }, records: attendanceData.records, cieMarks: cieData,
    attendanceRead: true, cieRead: true,
  });
});

test('readAcademics leaves out a section whose link is missing, and says it was not read', async () => {
  const session = academicSession({ listed: [{ ...courses[0], attLink: null }] });
  const reported = [];
  await readAcademics(session, { onCourse: async (course, data) => { reported.push(data); } });
  assert.deepEqual(session.visited, ['dashboard', 'cie:A']);
  assert.equal(reported[0].summary, undefined);
  assert.equal(reported[0].records, undefined);
  assert.equal(reported[0].attendanceRead, false);
  assert.equal(reported[0].cieRead, true);
});

test('readAcademics reports a course it cannot read, recovers to the dashboard and goes on', async () => {
  const session = academicSession({ fail: { error: 'A' } });
  const failed = [], reported = [];
  await readAcademics(session, {
    onCourse: async (course) => { reported.push(course.code); },
    onCourseError: (course, error) => failed.push([course.code, error.message]),
  });
  assert.deepEqual(failed, [['A', 'Fixture failure']]);
  assert.deepEqual(reported, ['B']);
  assert.ok(session.visited.includes('recover'));
});

test('readAcademics treats an unrecognized section as a failed course, never as an empty one', async () => {
  const session = academicSession({ fail: { unrecognized: 'attendance' } });
  const failed = [], reported = [];
  await readAcademics(session, { onCourse: async (c) => { reported.push(c.code); }, onCourseError: (c, e) => failed.push([c.code, e.message]) });
  assert.deepEqual(reported, []);
  assert.deepEqual(failed.map(([code, message]) => [code, message]), [['A', 'Unrecognized academic response'], ['B', 'Unrecognized academic response']]);
});

test('readAcademics stops on a rate limit without recovering or reporting the course', async () => {
  const session = academicSession({ fail: { limited: 'A' } });
  const failed = [];
  await assert.rejects(readAcademics(session, { onCourseError: (c) => failed.push(c.code) }), (err) => err.rateLimited === true);
  assert.deepEqual(session.visited, ['dashboard', 'attendance:A']);
  assert.deepEqual(failed, []);
});

test('readAcademics with no registered courses reads nothing else', async () => {
  const session = academicSession({ listed: [] });
  const stages = [];
  const result = await readAcademics(session, { onStage: (s) => stages.push(s), onCourse: async () => assert.fail('no course to report') });
  assert.deepEqual(result.courses, []);
  assert.deepEqual(stages, ['dashboard']);
  assert.deepEqual(session.visited, ['dashboard']);
});

test('readAcademics awaits onCourse, so a caller can overlap its own work with the next read', async () => {
  const order = [];
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const session = academicSession({ onRead: (kind, code) => order.push(`read ${kind} ${code}`) });
  const run = readAcademics(session, {
    onCourse: async (course) => {
      order.push(`course ${course.code}`);
      if (course.code === 'A') await gate;
    },
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(order, ['read attendance A', 'read cie A', 'course A'], 'B is not read until A has been handled');
  release();
  await run;
  assert.deepEqual(order.slice(3), ['read attendance B', 'read cie B', 'course B']);
});

test('readTimetable, readCoeCalendar and readAcademicHistory pass their options to the session and return its data', async () => {
  const seen = {};
  const session = {
    getTimetableWeeks: async (options) => { seen.walk = options; return [{ week_start: '2026-10-12', slots: [] }]; },
    getCoeCalendar: async (options) => { seen.coe = options; return { coe: { title: 'Synthetic' }, events: [], markedDays: [] }; },
    getExamHistory: async (options) => { seen.history = options; return { semesters: [] }; },
  };
  const log = () => {};
  const onWeek = () => {};
  assert.equal((await readTimetable(session, { windowWeeks: 2, stopAfterEmptyWeeks: 4, onWeek, log })).length, 1);
  assert.deepEqual(seen.walk, { windowWeeks: 2, stopAfterEmptyWeeks: 4, onWeek, log });
  assert.equal((await readCoeCalendar(session, { log })).coe.title, 'Synthetic');
  assert.deepEqual(seen.coe, { log });
  assert.deepEqual(await readAcademicHistory(session, { log }), { semesters: [] });
  assert.deepEqual(seen.history, { log });
});
