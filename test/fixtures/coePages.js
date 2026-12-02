/**
 * Synthetic HTML mimicking the portal's Calendar of Events page. Built by hand
 * from the page's *shape*, never from a live response. Matches the exact
 * selectors getCoeCalendar in src/playwrightSession.js uses and the parsing
 * rules in src/coeParse.js.
 *
 * The page's quirks, which this fixture preserves:
 *   - the heading reads "COE For " and then the title;
 *   - `Start Date : 2026-08-24` / `End Date : 2026-12-17`, already ISO;
 *   - "Other CoE's" is a plain dropdown already in the HTML, each CoE an
 *     anchor carrying its own `yearId` — the portal's own key;
 *   - "Associated To" is NOT the student's other CoEs; it is the cohorts THIS
 *     CoE covers, one `<span>` each, trailing commas included;
 *   - one `<table class="cn-coe-table">` per month, captioned `August-2026`,
 *     whose marked days are `<td><div class="cn-holiday">26</div></td>`;
 *   - beside each month, `<p class="events-lists">Oct 14th to Oct 16th - Minor
 *     Exam 1</p>` — titles with their own dashes ("Ed-Milad") and ranges.
 */

function monthBlock({ caption, weeks, events }) {
  const rows = weeks
    .map((week) => `<tr>${week.map((cell) => (cell === null
      ? '<td></td>'
      : typeof cell === 'object'
        ? `<td><div class="${cell.kind}">${String(cell.day).padStart(2, '0')}</div></td>`
        : `<td>${String(cell).padStart(2, '0')}</td>`)).join('')}</tr>`)
    .join('');
  return `
    <div class="uk-grid" uk-grid="">
      <div class="uk-width-3-4@l uk-first-column">
        <table class="uk-table cn-coe-table uk-table-striped">
          <caption><span class="uk-label cn-bgcolor1 cn-mg-left-10">${caption}</span></caption>
          <thead><tr><th>Mon</th><th>Tue</th><th>Wed</th><th>Thu</th><th>Fri</th><th>Sat</th><th>Sun</th></tr></thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
      <div class="uk-width-1-4@l cn-events-summary">
        <div class="uk-card cn-events-list">
          <h5>Events</h5>
          <div class="cn-monthly-events uk-panel-scrollable">
            ${events.map((e) => `<p class="events-lists">${e}</p>`).join('')}
          </div>
        </div>
      </div>
    </div>`;
}

const OTHER_COES = [
  [2, 'COE  FOR THE BE and B.ARCH SEMESTRS  2026-2027'],
  [3, 'COE FOR THE B.E and B.ARCH 5th SEMESTER 2026-2027'],
  [4, 'COE FOR THE B.E and B.ARCH  3rd  SEMESTER 2026-2027'],
  [5, 'COE FOR THE PG 3rd  SEMESTER 2026-2027'],
];

const COHORTS = ['BE-ML-Semester 5', 'BE-CY-Semester 5', 'BE-IS-Semester 5', 'BArch-AT-Semester 5'];

function coePage({
  title = 'COE FOR THE B.E and B.ARCH 5th SEMESTER 2026-2027',
  startDate = '2026-08-24',
  endDate = '2026-12-17',
  cohorts = COHORTS,
  months = [],
} = {}) {
  return `<!doctype html><html><body>
  <a href="index.php?option=com_bvbsims&controller=academiccal&task=calenderdisplay&yearId=">EVENTS</a>
  <div class="cn-proctor-notes">
    <h4 class="md-card-head-text cn-coe-head">COE For
      ${title}
    </h4>
    <h3 class="md-card-head-text cn-coe-head">Start Date : ${startDate}</h3>
    <h3 class="md-card-head-text cn-coe-head">End Date : ${endDate}</h3>
  </div>
  <div class="cn-coe">
    <div class="uk-inline">
      <a href="#" aria-expanded="false"><h3> Other CoE's</h3></a>
      <div uk-dropdown="mode: click" class="cn-other-coe uk-dropdown">
        <ul class="uk-list"><li>
          ${OTHER_COES.map(([id, name], i) => `${i + 1}. <a href="index.php?option=com_bvbsims&controller=academiccal&task=calenderdisplay&yearId=${id}">${name}</a>&nbsp;`).join('')}
        </li></ul>
      </div>
    </div>
    <div class="uk-inline cn-mg-left1">
      <a href="#" aria-expanded="false"><h3> Associated To</h3></a>
      <div uk-dropdown="mode: click" class="cn-other-coe uk-dropdown">
        <div><p>${cohorts.map((c) => `<span>${c},</span>`).join('')}</p></div>
      </div>
    </div>
  </div>
  <div class="cn-calendar-events">${months.map(monthBlock).join('')}</div>
</body></html>`;
}

/** August: a holiday on the 26th, a Sunday on the 30th, and two titled events. */
const AUGUST = {
  caption: 'August-2026',
  weeks: [[24, 25, { day: 26, kind: 'cn-holiday' }, 27, 28, 29, { day: 30, kind: 'cn-holiday' }], [31, null, null, null, null, null, null]],
  events: ['Aug 24th-Commencement of', 'Aug 26th-Ed-Milad'],
};

/** October: a three-day minor exam range, and holidays with titles. */
const OCTOBER = {
  caption: 'October-2026',
  weeks: [
    [null, null, null, { day: 1, kind: null }, { day: 2, kind: 'cn-holiday' }, 3, { day: 4, kind: 'cn-holiday' }],
    [12, 13, { day: 14, kind: 'cn-minor-exam' }, { day: 15, kind: 'cn-minor-exam' }, { day: 16, kind: 'cn-minor-exam' }, 17, { day: 18, kind: 'cn-holiday' }],
  ].map((week) => week.map((cell) => (cell && typeof cell === 'object' && !cell.kind ? cell.day : cell))),
  events: ['Oct 2nd-Gandhi Jayanthi', 'Oct 14th to Oct 16th - Minor Exam 1'],
};

/** December: a milestone that is neither a holiday nor an exam. */
const DECEMBER = {
  caption: 'December-2026',
  weeks: [[14, 15, 16, 17, 18, 19, { day: 20, kind: 'cn-holiday' }]],
  events: ['Dec 14th-Last Date for Withdrawal from the course', 'Dec 17th-Last Working Day'],
};

module.exports = {
  coePage,
  monthBlock,
  OTHER_COES,
  COHORTS,
  AUGUST,
  OCTOBER,
  DECEMBER,
  fullCoe: coePage({ months: [AUGUST, OCTOBER, DECEMBER] }),
  /** A CoE whose "Associated To" list is empty — no cohort resolves to it. */
  coeWithNoCohorts: coePage({ cohorts: [], months: [AUGUST] }),
};
