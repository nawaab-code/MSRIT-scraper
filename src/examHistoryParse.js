/**
 * Pure parsing for the portal's Exam History page — no `page`, no network, so
 * every rule here is exercised against a synthetic fixture rather than a live
 * portal (see test/examHistoryParse.test.js).
 *
 * The page is `index.php?option=com_history&task=getResult`.
 * It carries, in order:
 *
 *   1. three cumulative cards — credits earned so far, credits to be earned,
 *      and CGPA;
 *   2. a `Back-Log Courses` table — code, name, credits, attempts;
 *   3. one table per exam session, captioned with the session and four
 *      badges: credits registered, credits earned, SGPA and the running CGPA.
 *
 * Four things a parser written only from a description would get wrong:
 *
 * **The CGPA badge states its own label twice.** The markup is literally
 * `<span> CGPA: CGPA : N.NN</span>`, with a space before the second colon and
 * none before the first. Taking the text after the *last* colon handles that,
 * the single-label badges, and the first session's empty `CGPA: ` — which is
 * empty because there is no running average before the first result.
 *
 * **`Audit` appears where a number is expected.** An internship row reads
 * `Audit` for both credit columns and still carries a grade (`PP`). It is a
 * real value, not a failure, so it is kept as a flag and the numbers go null
 * rather than `NaN`.
 *
 * **The back-log table ends in a row that is not a course** — four cells,
 * three empty, the fourth holding a `Total Credits : N` badge. A loop over
 * `tbody tr` picks it up as a course with no code.
 *
 * **A course repeats across sessions.** `24AAA11` is failed, re-attempted and
 * failed again in three different tables. Per-session rows are therefore not
 * unique by course code, and nothing here de-duplicates them: the repetition
 * *is* the backlog history.
 *
 * A fifth thing worth stating: a `Supplementary` session is an exam sitting,
 * not a semester. It is flagged rather than folded in, because averaging it
 * into "per-semester scores" would invent a semester the student never had.
 */

/** Session captions the portal writes: `ODD Feb 2025`, `Even Supplementary 2025`. */
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

function cleanText(value) {
  return String(value == null ? '' : value).replace(/\s+/g, ' ').trim();
}

/**
 * A badge's label and value: `Credits Registered : 20 ` -> `['Credits
 * Registered', '20']`.
 *
 * The value is what follows the **last** colon, which is what makes
 * `CGPA: CGPA : N.NN` readable at all. The label is what precedes the first,
 * so a doubled label still names itself correctly.
 */
function badgeParts(text) {
  const cell = cleanText(text);
  if (!cell.includes(':')) return { label: cell, value: null };
  const label = cell.slice(0, cell.indexOf(':')).trim();
  const value = cell.slice(cell.lastIndexOf(':') + 1).trim();
  return { label, value: value || null };
}

/** A number, or null — never `NaN`, and never a number made from `Audit`. */
function numberOrNull(value) {
  const cell = cleanText(value);
  if (!cell) return null;
  const parsed = Number(cell);
  return Number.isFinite(parsed) ? parsed : null;
}

/** Whether a credits cell says the course was audited rather than graded. */
function isAudit(value) {
  return /^audit$/i.test(cleanText(value));
}

/**
 * `24AAA11 (T)` -> `{ code: '24AAA11', kind: 'theory' }`.
 *
 * The suffix appears only in the back-log table; the session tables write the
 * bare code. Both are kept in the same field so a back-log row can be matched
 * against the session row it came from.
 */
function backlogCourseCode(text) {
  const cell = cleanText(text);
  const m = cell.match(/^(\S+)\s*\(([TP])\)$/i);
  if (!m) return { code: cell || null, kind: null };
  return { code: m[1], kind: m[2].toUpperCase() === 'T' ? 'theory' : 'practical' };
}

/**
 * `ODD Feb 2025` / `Even Supplementary 2025` -> what can be said about it.
 *
 * The caption is kept verbatim as `term` whatever happens here, so a surface
 * always has something true to show even when the shape below stops matching.
 */
function termParts(caption) {
  const term = cleanText(caption);
  const lower = term.toLowerCase();
  const supplementary = lower.includes('supplementary');
  const parity = /\bodd\b/.test(lower) ? 'odd' : /\beven\b/.test(lower) ? 'even' : null;
  const yearMatch = term.match(/\b(19|20)\d{2}\b/);
  const monthIndex = MONTHS.findIndex((m) => new RegExp(`\\b${m}`, 'i').test(term));
  return {
    term,
    parity,
    supplementary,
    year: yearMatch ? Number(yearMatch[0]) : null,
    month: monthIndex >= 0 ? monthIndex + 1 : null,
  };
}

/** `01/01/2026` (dd/mm/yyyy, as the portal writes it) -> `2026-01-01`. */
function portalStamp(text) {
  const m = cleanText(text).match(/(\d{2})\/(\d{2})\/(\d{4})/);
  if (!m) return null;
  const [, dd, mm, yyyy] = m;
  const at = new Date(`${yyyy}-${mm}-${dd}T00:00:00Z`);
  if (Number.isNaN(at.getTime()) || at.getUTCDate() !== Number(dd)) return null;
  return `${yyyy}-${mm}-${dd}`;
}

/** The three cards at the top, matched by their own headings. */
function cumulativeFromCards(cards, warnings) {
  const find = (pattern) => {
    const card = (cards || []).find((c) => pattern.test(cleanText(c.label)));
    return card ? numberOrNull(card.value) : null;
  };
  const cumulative = {
    credits_earned: find(/credits\s+earned/i),
    credits_remaining: find(/credits\s+to\s+be\s+earned/i),
    cgpa: find(/^cgpa$/i),
  };
  for (const [key, value] of Object.entries(cumulative)) {
    if (value == null) warnings.push(`Cumulative ${key.replace(/_/g, ' ')} was not on the page`);
  }
  return cumulative;
}

/**
 * The back-log table. Rows whose first cell is empty are the total-credits
 * footer, not courses — see the header.
 */
function backlogsFromTable(table, warnings) {
  const backlogs = [];
  let creditsTotal = null;

  for (const row of table?.rows || []) {
    const first = cleanText(row[0]);
    if (!first) {
      // The footer row. Its badge sits in whichever cell the portal put it in.
      for (const cell of row) {
        const { label, value } = badgeParts(cell);
        if (/total\s+credits/i.test(label)) creditsTotal = numberOrNull(value);
      }
      continue;
    }
    const { code, kind } = backlogCourseCode(first);
    backlogs.push({
      course_code: code,
      course_kind: kind,
      course_name: cleanText(row[1]) || null,
      credits: numberOrNull(row[2]),
      attempts: numberOrNull(row[3]),
    });
  }

  if (backlogs.length && creditsTotal == null) {
    warnings.push('The back-log table listed courses but no total-credits row');
  }
  return { backlogs, backlog_credits: creditsTotal };
}

/** One exam session's table: its caption badges and its course rows. */
function sessionFromTable(table, warnings) {
  const parts = termParts(table.caption);
  const badges = {};
  for (const badge of table.badges || []) {
    const { label, value } = badgeParts(badge);
    if (label) badges[label.toLowerCase()] = value;
  }

  const courses = [];
  for (const row of table.rows || []) {
    const code = cleanText(row[0]);
    if (!code) continue; // The same non-course footer shape as the back-log table.
    const audited = isAudit(row[2]) || isAudit(row[3]);
    courses.push({
      course_code: code,
      course_name: cleanText(row[1]) || null,
      credits_registered: audited ? null : numberOrNull(row[2]),
      credits_earned: audited ? null : numberOrNull(row[3]),
      gpa: numberOrNull(row[4]),
      grade: cleanText(row[5]) || null,
      audited,
    });
  }

  if (!parts.year) warnings.push(`Unreadable year in the session caption ${JSON.stringify(parts.term)}`);

  return {
    ...parts,
    credits_registered: numberOrNull(badges['credits registered']),
    credits_earned: numberOrNull(badges['credits earned']),
    sgpa: numberOrNull(badges['sgpa']),
    // Empty on the first session — there is no running average before the
    // first result, and that is a fact rather than a missing field.
    cgpa: numberOrNull(badges['cgpa']),
    courses,
  };
}

/**
 * The whole page, as `getExamHistory` reads it off the DOM, turned into what
 * the academic history document (`academic-history.schema.json`, plus `warnings`).
 *
 * Sessions keep the page's own order, which is oldest first. Nothing here
 * sorts them by the year and month it parsed: a supplementary sitting and the
 * semester it belongs to share a year, and the portal's order already knows
 * which came first.
 */
function academicHistoryFromPage(view) {
  const warnings = [];
  const tables = view?.tables || [];

  const backlogTable = tables.find((t) => /back-?log/i.test(cleanText(t.caption)));
  const sessionTables = tables.filter((t) => t !== backlogTable && (t.badges || []).length > 0);

  if (!backlogTable) warnings.push('No back-log table on the page');
  if (!sessionTables.length) warnings.push('No exam-session tables on the page');

  const { backlogs, backlog_credits } = backlogsFromTable(backlogTable, warnings);
  const semesters = sessionTables.map((table) => sessionFromTable(table, warnings));

  return {
    cumulative: cumulativeFromCards(view?.cards, warnings),
    backlogs,
    backlog_credits,
    semesters,
    portal_updated_on: portalStamp(view?.lastUpdatedText),
    warnings,
  };
}

module.exports = {
  badgeParts,
  numberOrNull,
  isAudit,
  backlogCourseCode,
  termParts,
  portalStamp,
  academicHistoryFromPage,
};
