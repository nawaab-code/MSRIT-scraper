/**
 * Synthetic HTML mimicking the portal's Time Table page. Built by hand from
 * the page's *shape*, never from a live response: the faculty are made up
 * and the rooms and courses are generic. Matches the exact selectors
 * readTimetablePage in src/playwrightSession.js uses, and the parsing rules
 * in src/timetableParse.js.
 *
 * The page's quirks, which this fixture preserves:
 *   - one `<table class="cn-time-table">` per day, captioned with the day
 *     name and its own `dd-mm-yyyy` date;
 *   - five columns: time range, "CODE - NAME", faculty, room, lab batch;
 *   - week navigation as plain anchors whose query strings state the week
 *     they lead to (`nextstart=` / `prevstart=`);
 *   - a day with no classes is absent from the page entirely — the second
 *     week below has no Monday.
 */

const NEXT_LINK = (start, end) =>
  `index.php?option=com_studentdashboard&controller=studentdashboard&task=timetable&j=1&nextstart=${start}&nextend=${end}&type=next`;
const PREV_LINK = (start, end) =>
  `index.php?option=com_studentdashboard&controller=studentdashboard&task=timetable&j=&prevstart=${start}&prevend=${end}&type=prev`;

function dayTable(dayName, dateText, rows) {
  return `
    <table class="uk-table cn-time-table cn-time_table">
      <caption>Timetable<span class="uk-label"> ${dayName}</span><span class="uk-label"> ${dateText}</span></caption>
      <thead><tr><th>Time</th><th>Course Code and Course Name</th><th>Faculty</th><th>Room No</th><th>Batch</th></tr></thead>
      <tbody>
        ${rows.map((cells) => `<tr>${cells.map((c) => `<td class="uk-table-link">${c}</td>`).join('')}</tr>`).join('')}
      </tbody>
    </table>`;
}

function timetablePage({ days, next, prev }) {
  return `<!doctype html><html><body>
    <h3><span>Time Table</span></h3>
    <p class="cn-search-by">
      ${prev ? `<a href="${PREV_LINK(prev.start, prev.end)}" class="cn-previous">« Previous Week</a>` : ''}
      ${next ? `<a href="${NEXT_LINK(next.start, next.end)}" class="cn-next">Next Week »</a>` : ''}
    </p>
    ${days.join('')}
  </body></html>`;
}

/** A full Monday–Saturday week, with a lab, an elective batch, and a free Sunday. */
const weekWithEveryShape = timetablePage({
  days: [
    dayTable('Monday', '07-09-2026', [
      ['09:00 - 09:55', '24CY51 - FOUNDATIONS OF AI &amp; ML', 'DR. A. EXAMPLE', 'CRD 407', ''],
      ['09:55 - 10:50', '24CYE551 - SECURE CODING USING C/C++', 'B. EXAMPLE', 'CRD 407', 'BATCH 1'],
      ['13:45 - 15:35', '24CYAEC59 - DEVOPS', 'C. EXAMPLE', 'CRD 407', 'BATCH 1'],
    ]),
    dayTable('Tuesday', '08-09-2026', [
      ['11:05 - 12:00', '24CY54 - SECURE SOFTWARE ENGINEERING LIFE CYCLE', 'D. EXAMPLE', 'CRD 407', ''],
    ]),
    dayTable('Saturday', '12-09-2026', [
      ['09:00 - 10:50', '24CYL57 - CRYPTOGRAPHY AND NETWORK SECURITY LABORATORY', 'E. EXAMPLE', 'CRD 508 COMPUTER LAB (MPB)', ''],
    ]),
  ],
  next: { start: '2026-09-14', end: '2026-09-19' },
  prev: { start: '2026-08-31', end: '2026-09-05' },
});

/** The following week: Monday is a holiday, so it has no table at all. */
const weekMissingAHoliday = timetablePage({
  days: [
    dayTable('Tuesday', '15-09-2026', [
      ['09:00 - 09:55', '24CY53 - CRYPTOGRAPHY AND NETWORK SECURITY', 'E. EXAMPLE', 'CRD 407', ''],
    ]),
  ],
  next: { start: '2026-09-21', end: '2026-09-26' },
  prev: { start: '2026-09-07', end: '2026-09-12' },
});

/**
 * The end of the semester: no "Next Week" anchor to follow. Its date and the
 * link that reaches it (`nextstart=2026-09-21`) agree deliberately — a
 * fixture whose URL and caption disagree tests nothing but itself.
 */
const lastWeekOfSemester = timetablePage({
  days: [dayTable('Monday', '21-09-2026', [['09:00 - 09:55', '24CY51 - FOUNDATIONS OF AI &amp; ML', 'DR. A. EXAMPLE', 'CRD 407', '']])],
  next: null,
  prev: { start: '2026-09-14', end: '2026-09-19' },
});

/** A page whose columns have gone strange — the parser must drop, not guess. */
const weekWithUnparseableRows = timetablePage({
  days: [
    dayTable('Wednesday', '09-09-2026', [
      ['', 'NO TIME AT ALL', 'F. EXAMPLE', 'CRD 407', ''],
      ['from nine to ten', '24CY51 - FOUNDATIONS OF AI &amp; ML', 'F. EXAMPLE', 'CRD 407', ''],
      ['09:00 - 09:55', 'A COURSE WITH NO CODE', 'F. EXAMPLE', 'CRD 407', ''],
    ]),
    dayTable('Thursday', '31-02-2026', [
      ['09:00 - 09:55', '24CY51 - FOUNDATIONS OF AI &amp; ML', 'F. EXAMPLE', 'CRD 407', ''],
    ]),
  ],
  next: null,
  prev: null,
});

module.exports = {
  dayTable,
  timetablePage,
  weekWithEveryShape,
  weekMissingAHoliday,
  lastWeekOfSemester,
  weekWithUnparseableRows,
};
