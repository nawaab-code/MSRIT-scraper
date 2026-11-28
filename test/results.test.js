const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const {
  dashboardDocument, feeProfileDocument, normalizeCourseAcademics, coeDocument, academicHistoryDocument, photoDocument, sniffImageType,
} = require('../src/results');
const { deptCodeFromUsn, normalizeCieMarks, normalizeAttendanceRecords } = require('../src/normalize');
const { PortalCompatibilityError } = require('../src/errors');

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==', 'base64');

test('the department code is read from a USN, or null when it does not look like one', () => {
  assert.equal(deptCodeFromUsn('1MS00XX000'), 'XX');
  assert.equal(deptCodeFromUsn('1MS00XX000-T'), 'XX');
  assert.equal(deptCodeFromUsn('not a usn'), null);
});

test('attendance dates become ISO and CIE fractions are split, skipping columns that are not marks', () => {
  const course = { code: 'CS301', semId: 4 };
  assert.deepEqual(normalizeAttendanceRecords([{ date: '01-07-2026', timeSlot: '1', status: 'Present' }], course), [
    { course_code: 'CS301', sem_id: 4, date: '2026-07-01', time_slot: '1', status: 'Present' },
  ]);
  assert.deepEqual(normalizeCieMarks([{ ATTENDANCE: '34/40', IA1: '18/20', 'FINAL CIE': '35/40', ELIGIBILITY: 'Eligible', IA2: '17' }], course), [
    { course_code: 'CS301', sem_id: 4, component: 'IA1', marks_obtained: '18', marks_max: '20' },
    { course_code: 'CS301', sem_id: 4, component: 'IA2', marks_obtained: '17', marks_max: null },
  ]);
});

test('the dashboard document carries the USN given, and null ids stay null', () => {
  const doc = dashboardDocument('1MS00XX000', { studentName: 'TEST STUDENT A', program: 'B.E-CY', semester: 4, section: 'A', courses: [{ code: 'CS301', name: 'Data Structures', courseId: 101, secId: 1, semId: null, attLink: 'internal', cieLink: 'internal' }] });
  assert.deepEqual(doc, {
    student: { usn: '1MS00XX000', name: 'TEST STUDENT A', program: 'B.E-CY', semester: 4, section: 'A' },
    courses: [{ code: 'CS301', name: 'Data Structures', course_id: 101, sec_id: 1, sem_id: null }],
  });
  assert.ok(!JSON.stringify(doc).includes('internal'), 'portal links are not part of the result');
});

test('blank fee profile fields are null', () => {
  assert.deepEqual(feeProfileDocument({ email: 'a@example.com', mobile: '', categoryClaimed: 'GM' }), {
    email: 'a@example.com', mobile: null, quota: null, category_claimed: 'GM', category_alloted: null, course_full: null, batch: null,
  });
});

test('a section that was not read is left out of a course entry, an empty one stays', () => {
  const course = { code: 'CS301', semId: 4 };
  assert.deepEqual(normalizeCourseAcademics(course, { attendanceRead: false, cieRead: false }), { course_code: 'CS301', sem_id: 4 });
  const read = normalizeCourseAcademics(course, {
    summary: { percentage: 85, totalPresent: 34, totalAbsent: 6, stillToGo: null },
    records: [], cieMarks: [], attendanceRead: true, cieRead: true,
  });
  assert.deepEqual(read.attendance, { percentage: 85, total_present: 34, total_absent: 6, still_to_go: null, records: [] });
  assert.deepEqual(read.cie, []);
});

test('coe and academic history documents use the schema names and drop warnings', () => {
  assert.deepEqual(coeDocument({ coe: { title: 't' }, events: [], markedDays: [1], otherCoes: [] }), { coe: { title: 't' }, events: [], marked_days: [1], other_coes: [] });
  assert.deepEqual(academicHistoryDocument({ semesters: [], warnings: ['w'] }), { semesters: [] });
});

test('photo metadata is computed from the bytes, and unknown bytes are refused', () => {
  const doc = photoDocument(PNG);
  assert.deepEqual(doc, { sha256: crypto.createHash('sha256').update(PNG).digest('hex'), size_bytes: PNG.length, content_type: 'image/png' });
  assert.equal(photoDocument(PNG, { file: 'p.png' }).file, 'p.png');
  assert.equal(sniffImageType(Buffer.from([0xff, 0xd8, 0xff, 0xe0])), 'image/jpeg');
  assert.equal(sniffImageType(Buffer.from('GIF89a')), 'image/gif');
  assert.equal(sniffImageType(Buffer.from('RIFF....WEBP')), 'image/webp');
  assert.equal(sniffImageType(Buffer.from('<html>')), null);
  assert.throws(() => photoDocument(Buffer.from('<html>')), PortalCompatibilityError);
});
