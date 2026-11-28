/** One student's Exam History page: `{ cumulative, backlogs, backlog_credits, semesters, portal_updated_on }`. */
async function readAcademicHistory(session, { log } = {}) {
  return session.getExamHistory({ log });
}

module.exports = { readAcademicHistory };
