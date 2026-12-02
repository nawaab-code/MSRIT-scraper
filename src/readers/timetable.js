/**
 * Walks the portal's Time Table page week by week and returns the weeks it
 * shows. `windowWeeks` keeps the walk near the current week, and
 * `stopAfterEmptyWeeks` ends it after that many consecutive empty weeks in a
 * direction; without them the walk covers the semester. `onWeek(scraped, total)`
 * reports progress.
 *
 * @param {object} session  a logged-in portal session
 * @param {{windowWeeks?: number, stopAfterEmptyWeeks?: number, onWeek?: Function, log?: Function}} [opts]
 */
async function readTimetable(session, { windowWeeks, stopAfterEmptyWeeks, onWeek, log } = {}) {
  return session.getTimetableWeeks({ windowWeeks, stopAfterEmptyWeeks, onWeek, log });
}

module.exports = { readTimetable };
