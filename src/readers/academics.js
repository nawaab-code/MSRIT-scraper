const { PortalCompatibilityError } = require('../errors');

/**
 * Reads attendance and CIE for every course on the dashboard, one course at a
 * time, through the session's login. A single course failing does not abort
 * the read: it is reported through `onCourseError` and the loop moves on.
 *
 * What to do with each course (save it, queue it, count it) is the caller's;
 * `onCourse` is awaited, so a caller that wants the next portal read to overlap
 * its own work simply starts that work and returns.
 *
 * @param {object} session  a logged-in portal session
 * @param {object} [opts]
 * @param {Function} [opts.log]
 * @param {(stage: string) => unknown} [opts.onStage]  'dashboard', then 'academics'
 * @param {(courses: object[]) => unknown} [opts.onCourses]  the dashboard's course list, as soon as it is read
 * @param {(course: object, data: object) => Promise<void>|void} [opts.onCourse]  one course's attendance and CIE
 * @param {(course: object, error: Error) => void} [opts.onCourseError]  a course that could not be read
 * @returns {Promise<{courses: object[]}>}
 */
async function readAcademics(session, {
  log = () => {},
  onStage = () => {},
  onCourses = () => {},
  onCourse = async () => {},
  onCourseError = () => {},
} = {}) {
  await onStage('dashboard');
  const { courses } = await session.getDashboard();
  await onCourses(courses);
  // An empty registration isn't proof that stored offerings were removed.
  if (courses.length === 0) return { courses };

  await onStage('academics');
  for (let i = 0; i < courses.length; i++) {
    const course = courses[i];
    let attendance, cie;
    try {
      attendance = course.attLink
        ? await session.readAcademicSection('attendance', course.attLink) : null;
      cie = course.cieLink
        ? await session.readAcademicSection('cie', course.cieLink) : null;
      if ((!attendance && !cie) || (attendance && !attendance.recognized) || (cie && !cie.recognized)) {
        throw new PortalCompatibilityError('Unrecognized academic response');
      }
    } catch (err) {
      if (err.rateLimited) throw err;
      onCourseError(course, err);
      log('ERROR', `Course ${course.code} failed: ${err.message}`);
      await session.recoverToDashboard();
      continue;
    }
    await onCourse(course, {
      summary: attendance ? { percentage: course.attendance, ...attendance.data } : undefined,
      records: attendance?.data.records,
      cieMarks: cie?.data,
      attendanceRead: attendance?.recognized === true,
      cieRead: cie?.recognized === true,
    });
  }
  return { courses };
}

module.exports = { readAcademics };
