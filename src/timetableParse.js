/**
 * Pure parsing for the portal's Time Table page — no `page`, no network, so
 * every rule here is exercised against a synthetic fixture rather than a live
 * portal (see test/timetableParse.test.js).
 *
 * The page is one `<table class="cn-time-table">` per day, and each carries
 * its own date in the caption:
 *
 *   <caption>Timetable<span> Monday</span><span> 07-09-2026</span></caption>
 *   <tr><td>09:00 - 09:55</td><td>24CY51 - FOUNDATIONS OF AI &amp; ML</td>
 *       <td>DR. A. EXAMPLE</td><td>CRD 407</td><td>BATCH 1</td></tr>
 *
 * **The portal gives the date outright**, which is why nothing here counts
 * weekdays forward from a week key: the day a slot falls on is read, not
 * derived. `day` and `week_start` are computed *from* that date, so a page
 * whose day order or holiday gaps surprise us cannot shift a class onto the
 * wrong date.
 *
 * A day with no classes is simply absent from the page: a week with a Monday
 * holiday has no Monday table at all. That is a real, common state, not a
 * parse failure.
 */

const DAY_NAMES = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

/** `07-09-2026` (dd-mm-yyyy, as the portal writes it) -> `2026-09-07`. */
function plainDateFromPortal(text) {
  const m = String(text || '').trim().match(/^(\d{2})-(\d{2})-(\d{4})$/);
  if (!m) return null;
  const [, dd, mm, yyyy] = m;
  const date = new Date(`${yyyy}-${mm}-${dd}T00:00:00Z`);
  // Rejects 31-02-2026 and friends, which `new Date` would roll over silently.
  if (Number.isNaN(date.getTime()) || date.getUTCDate() !== Number(dd)) return null;
  return `${yyyy}-${mm}-${dd}`;
}

/** ISO weekday, 1 = Monday … 7 = Sunday. */
function isoWeekday(plainDate) {
  return ((new Date(`${plainDate}T00:00:00Z`).getUTCDay() + 6) % 7) + 1;
}

/** The Monday of the week a plain date falls in. */
function weekStartOf(plainDate) {
  const at = new Date(`${plainDate}T00:00:00Z`);
  at.setUTCDate(at.getUTCDate() - (isoWeekday(plainDate) - 1));
  return at.toISOString().slice(0, 10);
}

/** `09:00 - 09:55` -> `{ start: '09:00', end: '09:55' }`, or null. */
function timeRange(text) {
  const m = String(text || '').trim().match(/^(\d{1,2}):(\d{2})\s*[-–]\s*(\d{1,2}):(\d{2})$/);
  if (!m) return null;
  const pad = (h, mm) => `${String(Number(h)).padStart(2, '0')}:${mm}`;
  return { start: pad(m[1], m[2]), end: pad(m[3], m[4]) };
}

/**
 * `24CY51 - FOUNDATIONS OF AI & ML` -> code and name.
 *
 * Split on the **first** ` - ` only: course names contain hyphens of their own
 * (`SECURE CODING USING C/C++`, and anything hyphenated after it), and the
 * code never does. A cell with no separator is kept whole as the name rather
 * than being guessed at — a name without a code is still worth showing.
 */
function courseParts(text) {
  const cell = String(text || '').trim().replace(/\s+/g, ' ');
  if (!cell) return { code: null, name: null };
  const m = cell.match(/^([A-Z0-9]+)\s+-\s+(.*)$/);
  return m ? { code: m[1], name: m[2].trim() || null } : { code: null, name: cell };
}

/** Everything that makes a slot itself, for collapsing verbatim repeats. */
function slotIdentity(slot) {
  return [slot.day, slot.start, slot.end, slot.course_code, slot.course_name, slot.faculty, slot.room, slot.lab_batch].join('|');
}

function cleanCell(text) {
  const value = String(text || '').trim().replace(/\s+/g, ' ');
  return value || null;
}

/**
 * Day tables — as `getTimetableWeeks` reads them off the page — grouped into
 * week documents (`timetable.schema.json`).
 *
 * A day whose caption date cannot be read is dropped and reported in
 * `warnings` rather than being placed by its day *name*: a misread date is
 * the one error that would put a class on the wrong day for a whole section,
 * and there is no safe guess to make.
 */
function weeksFromDayTables(days) {
  const byWeek = new Map();
  const warnings = [];

  for (const day of days || []) {
    const date = plainDateFromPortal(day.dateText);
    if (!date) {
      warnings.push(`Unreadable date on the "${day.dayName || 'unnamed'}" table: ${JSON.stringify(day.dateText)}`);
      continue;
    }
    const weekday = isoWeekday(date);
    // The caption states the day name as well as the date. They agreeing is
    // free confirmation that the page still means what we think; they
    // disagreeing means the layout moved, and the date is the half to trust.
    if (day.dayName && DAY_NAMES[weekday - 1].toLowerCase() !== String(day.dayName).trim().toLowerCase()) {
      warnings.push(`"${day.dayName}" is labelled on ${date}, which is a ${DAY_NAMES[weekday - 1]}`);
    }

    const weekStart = weekStartOf(date);
    if (!byWeek.has(weekStart)) byWeek.set(weekStart, []);
    const slots = byWeek.get(weekStart);
    // The real page repeats a row verbatim from time to time (a Friday
    // showing the same 13:45 ENVIRONMENTAL STUDIES twice). An identical slot
    // carries no information and would draw as two stacked blocks, so exact
    // duplicates are collapsed. Slots that merely *overlap* are left alone —
    // two different courses at the same hour is a real thing the portal
    // shows, and picking a winner is not this parser's call.
    const seen = new Set(slots.map(slotIdentity));

    for (const row of day.rows || []) {
      const time = timeRange(row.time);
      if (!time) {
        if (cleanCell(row.time)) warnings.push(`Unreadable time on ${date}: ${JSON.stringify(row.time)}`);
        continue;
      }
      const { code, name } = courseParts(row.course);
      const slot = {
        day: weekday,
        start: time.start,
        end: time.end,
        course_code: code,
        course_name: name,
        faculty: cleanCell(row.faculty),
        room: cleanCell(row.room),
        // "BATCH 1" against labs and electives. Carried through, drives nothing.
        lab_batch: cleanCell(row.batch),
      };
      const identity = slotIdentity(slot);
      if (seen.has(identity)) continue;
      seen.add(identity);
      slots.push(slot);
    }
  }

  const weeks = [...byWeek.entries()]
    .map(([week_start, slots]) => ({
      week_start,
      slots: slots.sort((a, b) => a.day - b.day || a.start.localeCompare(b.start)),
    }))
    .sort((a, b) => a.week_start.localeCompare(b.week_start));

  return { weeks, warnings };
}

module.exports = {
  plainDateFromPortal,
  isoWeekday,
  weekStartOf,
  timeRange,
  courseParts,
  weeksFromDayTables,
};
