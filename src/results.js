/**
 * Shapes what the readers return into the documents described by `schema/`.
 * Pure functions: no `page`, no network, no files.
 */
const crypto = require('node:crypto');
const { PortalCompatibilityError } = require('./errors');
const { normalizeAttendanceRecords, normalizeCieMarks } = require('./normalize');

/** `{ student, courses }` for dashboard.schema.json. */
function dashboardDocument(usn, dashboard) {
  const { courses = [], studentName = null, program = null, semester = null, section = null } = dashboard;
  return {
    student: { usn, name: studentName, program, semester, section },
    courses: courses.map((c) => ({
      code: c.code,
      name: c.name,
      course_id: c.courseId ?? null,
      sec_id: c.secId ?? null,
      sem_id: c.semId ?? null,
    })),
  };
}

/** fee-profile.schema.json: blank fields are null. */
function feeProfileDocument(profile) {
  return {
    email: profile.email || null,
    mobile: profile.mobile || null,
    quota: profile.quota || null,
    category_claimed: profile.categoryClaimed || null,
    category_alloted: profile.categoryAlloted || null,
    course_full: profile.courseFull || null,
    batch: profile.batch || null,
  };
}

/**
 * One course's entry for academics.schema.json, from what `readAcademics`
 * hands `onCourse`. A section that was not read is left out; one that was
 * read and is empty stays as an empty array.
 */
function normalizeCourseAcademics(course, { summary, records, cieMarks, attendanceRead = false, cieRead = false } = {}) {
  const entry = { course_code: course.code, sem_id: course.semId ?? null };
  if (attendanceRead && summary) {
    entry.attendance = {
      percentage: summary.percentage,
      total_present: summary.totalPresent,
      total_absent: summary.totalAbsent,
      still_to_go: summary.stillToGo,
      records: normalizeAttendanceRecords(records || [], course).map(({ course_code: _c, sem_id: _s, ...rest }) => rest),
    };
  }
  if (cieRead && cieMarks) {
    entry.cie = normalizeCieMarks(cieMarks, course).map(({ course_code: _c, sem_id: _s, ...rest }) => rest);
  }
  return entry;
}

/** coe.schema.json. */
function coeDocument({ coe, events, markedDays, otherCoes }) {
  return { coe, events, marked_days: markedDays, other_coes: otherCoes };
}

/** academic-history.schema.json: the parser's document without its `warnings`. */
function academicHistoryDocument(history) {
  const { warnings: _warnings, ...document } = history;
  return document;
}

/** The image type from the file's first bytes, or null when it is not a common image. */
function sniffImageType(bytes) {
  if (bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (bytes.length >= 6 && /^GIF8[79]a$/.test(bytes.subarray(0, 6).toString('latin1'))) return 'image/gif';
  if (bytes.length >= 12 && bytes.subarray(0, 4).toString('latin1') === 'RIFF' && bytes.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
  return null;
}

/** photo.schema.json: hash, size and type of the downloaded bytes (never the bytes). */
function photoDocument(bytes, { file } = {}) {
  const contentType = sniffImageType(bytes);
  if (!contentType) throw new PortalCompatibilityError('The portal photo is not a recognised image');
  return {
    sha256: crypto.createHash('sha256').update(bytes).digest('hex'),
    size_bytes: bytes.length,
    content_type: contentType,
    ...(file ? { file } : {}),
  };
}

module.exports = {
  dashboardDocument,
  feeProfileDocument,
  normalizeCourseAcademics,
  coeDocument,
  academicHistoryDocument,
  photoDocument,
  sniffImageType,
};
