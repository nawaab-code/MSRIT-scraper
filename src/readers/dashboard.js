/**
 * Readers for what the dashboard and the fee page show. Each takes a logged-in
 * session and returns plain data; none of them posts, saves or checks anything.
 */

/** Identity and registered courses from the dashboard: `{ courses, studentName, program, semester, section }`. */
async function readDashboard(session) {
  return session.getDashboard();
}

/** The fee page's profile fields (email, mobile, quota, categories, course, batch). */
async function readFeeProfile(session) {
  return session.getFeeProfile();
}

/** The profile photo's bytes, or null when the portal has none. Throws when the fetch itself fails. */
async function readPhoto(session) {
  return session.getMugshotBuffer();
}

module.exports = { readDashboard, readFeeProfile, readPhoto };
