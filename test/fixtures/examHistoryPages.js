/**
 * Synthetic HTML mimicking the portal's Exam History page. Built by hand from
 * the page's *shape*, never from a live response: every course, grade and
 * score here is made up. Matches the exact selectors getExamHistory in
 * src/playwrightSession.js uses, and the parsing rules in
 * src/examHistoryParse.js.
 *
 * The page's quirks, which this fixture preserves:
 *   - three `.credits-sec1` cards: credits earned so far, credits to be
 *     earned, CGPA — each an `<h3>` label over a `<p>` value;
 *   - a `Back-Log Courses` table whose codes carry a `(T)`/`(P)` suffix the
 *     session tables do not, and whose last row is not a course at all but
 *     three empty cells and a `Total Credits :` badge;
 *   - one `table.res-table` per exam session, captioned with the session name
 *     as a bare text node followed by four badge `<span>`s;
 *   - the CGPA badge stating its own label **twice** — `CGPA: CGPA : N.NN`,
 *     with a space before the second colon and none before the first — and
 *     empty on the first session, which has no running average yet;
 *   - `Audit` in both credit columns of an internship row that still carries
 *     a grade;
 *   - the same course code appearing in three separate sessions, which is
 *     what a backlog looks like from the page's side;
 *   - `Last Updated On: dd/mm/yyyy` in `p.cn-last-update`.
 */

function card(label, value) {
  return `
    <div><div class="uk-card uk-card-body credits-sec1">
      <h3 class=" uk-text-left">${label}</h3>
      <p class=" uk-text-left uk-margin-small-top">${value}</p>
    </div></div>`;
}

function row(cells) {
  return `<tr>${cells.map((c) => `<td class="uk-text-right">${c}</td>`).join('')}</tr>`;
}

function backlogTable(courses, totalCredits) {
  return `
    <table class="uk-table uk-table-middle uk-table-striped res-table">
      <caption>Back-Log Courses

      </caption>
      <thead><tr><th>COURSE CODE</th><th>COURSE NAME</th><th>Credits</th><th>Attempts</th></tr></thead>
      <tbody>
        ${courses.map(row).join('')}
        <tr>
          <td></td><td></td><td></td>
          <td> <span class="uk-label cn-color-green cn-mg-left-10"> Total Credits : ${totalCredits}</span></td>
        </tr>
      </tbody>
    </table>`;
}

/**
 * `cgpaBadge` is passed through verbatim so a test can reproduce the doubled
 * label, the single label and the empty one without the fixture deciding
 * which is correct.
 */
function sessionTable({ caption, registered, earned, sgpa, cgpaBadge, courses }) {
  return `
    <table class="uk-table uk-table-striped res-table">
      <caption>${caption}                      <span class="uk-label cn-color-green cn-mg-left-10"> Credits Registered : ${registered} </span>
        <span class="uk-label cn-bgcolor3 cn-mg-left-10">Credits Earned : ${earned}</span>
        <span class="uk-label  cn-bgcolor1"> SGPA: ${sgpa}</span>
        <span class="uk-label  cn-bgcolor4"> ${cgpaBadge}</span>
      </caption>
      <thead><tr>
        <th>COURSE CODE</th><th>SUBJECT NAME</th><th>Credits Reg.</th>
        <th>Credits Earned</th><th>GPA</th><th>Grade</th>
      </tr></thead>
      <tbody>${courses.map(row).join('')}</tbody>
    </table>`;
}

const BACKLOGS = [
  ['24AAA11 (T) ', ' Sample Theory Course ', '3', ' 3'],
  ['24BBB12 (T) ', ' Another Theory Course ', '4', ' 2'],
  ['24CCCL13 (P) ', ' Sample Laboratory ', '1', ' 1'],
];

const SESSIONS = [
  {
    // The first session has no running average yet, and the badge is empty.
    caption: 'ODD Feb 2025',
    registered: '20', earned: '10', sgpa: '4.50', cgpaBadge: 'CGPA: ',
    courses: [
      ['24AAA11', 'SAMPLE THEORY COURSE', ' 3                            ', '0 ', '0', 'F'],
      ['24BBB12', 'ANOTHER THEORY COURSE', ' 4                            ', '0 ', '0', 'DX'],
      ['24DDD14', 'A COURSE THAT PASSED', ' 1                            ', '1 ', '7', 'B+'],
    ],
  },
  {
    // From here on the badge repeats its own label.
    caption: 'Even May 2025',
    registered: '20', earned: '16', sgpa: '6.50', cgpaBadge: 'CGPA: CGPA : 6.00',
    courses: [
      ['24EEE21', 'A SECOND-SEMESTER COURSE', ' 3                            ', '3 ', '4', 'P'],
      ['24FFF22', 'ANOTHER ONE', ' 1                            ', '1 ', '9', 'A+'],
    ],
  },
  {
    // A supplementary sitting: an exam session, not a semester. No month.
    caption: 'Even Supplementary 2025',
    registered: '11', earned: '0', sgpa: '0', cgpaBadge: 'CGPA: CGPA : 6.00',
    courses: [
      ['24AAA11', 'SAMPLE THEORY COURSE', ' 3                            ', '0 ', '0', 'AB'],
      ['24BBB12', 'ANOTHER THEORY COURSE', ' 4                            ', '0 ', '0', 'DX'],
    ],
  },
  {
    caption: 'Even May 2026',
    registered: '23', earned: '6', sgpa: '2.50', cgpaBadge: 'CGPA: CGPA : 5.50',
    courses: [
      // The same course, failed for the third time — this is the backlog.
      ['24AAA11', 'SAMPLE THEORY COURSE', ' 3                            ', '0 ', '0', 'AB'],
      ['24CCCL13', 'SAMPLE LABORATORY', ' 1                            ', '0 ', '0', 'F'],
      // Audited, and still graded.
      ['24INT410', 'INTER/ INTRA INSTITUTIONAL INTERNSHIP', ' Audit', 'Audit ', '0', 'PP'],
    ],
  },
];

/** The whole page. */
function examHistoryPage({
  cards = [
    ['Credits Earned\n                So Far', '32'],
    ['Credits to be\n                Earned', '128'],
    ['CGPA', '5.50'],
  ],
  backlogs = BACKLOGS,
  backlogTotal = '8',
  sessions = SESSIONS,
  lastUpdated = '01/01/2026',
} = {}) {
  return `<!doctype html><html><body>
    <p class="uk-text-right cn-last-update">Last Updated On: ${lastUpdated}</p>
    <div class="uk-section attendance-sec"><div class="uk-container ">
      <h3 class="att uk-text-left">Cumulative History</h3>
      <div class="detail3"><div class="uk-grid">${cards.map(([l, v]) => card(l, v)).join('')}</div></div>
      <div class="result-table">${backlogs ? backlogTable(backlogs, backlogTotal) : ''}</div>
      ${sessions.map((s) => `<div class="result-table">${sessionTable(s)}</div>`).join('')}
    </div></div>
  </body></html>`;
}

module.exports = { examHistoryPage, BACKLOGS, SESSIONS };
