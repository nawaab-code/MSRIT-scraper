/**
 * Pure normalisation of what the portal shows into the shapes the scraper
 * reports: no `page`, no network, no knowledge of where the data is sent.
 */

/** The department code in a USN (`1MS00XX000` gives `XX`), or null when it does not look like one. */
function deptCodeFromUsn(usn) {
  const match = usn.match(/^\d[A-Z]{2}\d{2}([A-Z]+)\d+(?:-T)?$/);
  return match ? match[1] : null;
}

/**
 * One course's CIE rows (`[{ IA1: '18/20', ... }]`) as one entry per component,
 * `"18/20"` split into obtained and maximum. ATTENDANCE, ELIGIBILITY and
 * FINAL CIE columns are not marks and are skipped.
 */
function normalizeCieMarks(cieMarks, course) {
  const cie = [];
  for (const row of cieMarks || []) {
    for (const [component, raw] of Object.entries(row)) {
      if (['ATTENDANCE', 'ELIGIBILITY', 'FINAL CIE'].includes(component)) continue;
      const parts = raw.split('/');
      cie.push({ course_code: course.code, sem_id: course.semId ?? null, component, marks_obtained: parts[0] || raw, marks_max: parts[1] || null });
    }
  }
  return cie;
}

/** One course's attendance records with `dd-mm-yyyy` dates as ISO `yyyy-mm-dd`. */
function normalizeAttendanceRecords(records, course) {
  return records.map((r) => {
    const [day, month, year] = r.date.split('-');
    return {
      course_code: course.code,
      sem_id: course.semId ?? null,
      date: `${year}-${month}-${day}`,
      time_slot: r.timeSlot || null,
      status: r.status,
    };
  });
}

module.exports = { deptCodeFromUsn, normalizeCieMarks, normalizeAttendanceRecords };
