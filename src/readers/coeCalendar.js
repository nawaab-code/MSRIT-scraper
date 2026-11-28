/** The portal's Calendar of Events: `{ coe, events, markedDays }`, with `coe` missing when the page shows none. */
async function readCoeCalendar(session, { log } = {}) {
  return session.getCoeCalendar({ log });
}

module.exports = { readCoeCalendar };
