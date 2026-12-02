/**
 * Pure parsing for the portal's Calendar of Events page — no `page`, no
 * network, so every rule here is exercised against a synthetic fixture rather
 * than a live portal (see test/coeParse.test.js).
 *
 * The page (`com_bvbsims&controller=academiccal&task=calenderdisplay`) is:
 *
 *   <h4 class="cn-coe-head">COE For COE FOR THE B.E and B.ARCH 5th SEMESTER 2026-2027</h4>
 *   <h3 class="cn-coe-head">Start Date : 2026-08-24</h3>
 *   <h3 class="cn-coe-head">End Date : 2026-12-17</h3>
 *
 *   Other CoE's   -> a dropdown of every CoE, each an anchor carrying `yearId=N`
 *   Associated To -> the cohorts THIS CoE covers: "BE-CY-Semester 5, ..."
 *
 *   per month: <table class="cn-coe-table"><caption>August-2026</caption>
 *              cells are bare (`<td>24</td>`) or marked
 *              (`<td><div class="cn-holiday">26</div></td>`)
 *              beside it: <p class="events-lists">Oct 14th to Oct 16th - Minor Exam 1</p>
 *
 * **Two sources, joined on the date.** The grid says *which kind* a day is; the
 * events list says *what it is called*. Neither alone is enough: the grid marks
 * every Sunday a holiday with no title, and the list gives titles with no kind.
 * Both are returned rather than merged here, so nothing is discarded before the
 * consumer decides what becomes a calendar entry.
 *
 * Dates are already ISO in the header, but the events list writes `Oct 14th`
 * with no year — the year comes from the month table the list sits beside,
 * which is why events are parsed per month block rather than page-wide.
 */

const MONTH_NAMES = [
  'january', 'february', 'march', 'april', 'may', 'june',
  'july', 'august', 'september', 'october', 'november', 'december',
];

/**
 * A month name to its number, or null. Accepts the full name (the month
 * captions say `August-2026`) and the three-letter abbreviation (the events
 * list says `Aug 26th`) — and nothing else. Matching on a bare three-letter
 * *prefix* would quietly read `Augmented` as August.
 */
function monthNumber(name) {
  const text = String(name || '').trim().toLowerCase();
  if (!text) return null;
  const index = MONTH_NAMES.findIndex((month) => month === text || month.slice(0, 3) === text);
  return index === -1 ? null : index + 1;
}

/**
 * The portal's marker classes to the calendar's own kinds. `cn-holiday` and
 * `cn-minor-exam` are observed; the legend also declares "Marks / Attendance
 * Display" and "Feedback", whose classes this CoE happens not to use. Those are
 * matched by keyword rather than by a guessed spelling, and anything still
 * unrecognised is reported rather than silently mis-kinded.
 */
function kindFromClass(className) {
  const name = String(className || '').toLowerCase();
  if (name.includes('holiday')) return 'holiday';
  if (name.includes('exam')) return 'exam';
  if (name.includes('feedback')) return 'feedback';
  if (name.includes('marks') || name.includes('attendance') || name.includes('display')) return 'display';
  return null;
}

/** Same idea for a titled event with no marker to join against. */
function kindFromTitle(title) {
  const text = String(title || '').toLowerCase();
  if (text.includes('exam')) return 'exam';
  if (text.includes('feedback')) return 'feedback';
  if (text.includes('marks') || text.includes('attendance')) return 'display';
  return null;
}

/** `August-2026` -> `{ month: 8, year: 2026 }`, or null. */
function parseMonthCaption(caption) {
  const m = String(caption || '').trim().match(/^([A-Za-z]+)\s*[-\s]\s*(\d{4})$/);
  if (!m) return null;
  const month = monthNumber(m[1]);
  return month ? { month, year: Number(m[2]) } : null;
}

function isoDate(year, month, day) {
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/**
 * One events-list line into a dated entry.
 *
 * Real lines, with the portal's own inconsistent spacing around the dash:
 *   "Aug 26th-Ed-Milad"                      single day, and a title containing a dash
 *   "Oct 14th to Oct 16th - Minor Exam 1"    a range
 *   "Dec 14th-Last Date for Withdrawal from the course"
 *
 * The leading date is matched explicitly and everything after it is the title,
 * which is what keeps `Ed-Milad` intact — splitting on the first dash would
 * truncate it.
 */
function parseEventLine(line, { month, year }) {
  const text = String(line || '').replace(/\s+/g, ' ').trim();
  if (!text) return null;

  const day = '(\\d{1,2})(?:st|nd|rd|th)?';
  const mon = '([A-Za-z]{3,9})';
  const range = new RegExp(`^${mon}\\s*${day}\\s*(?:to|-|–)\\s*${mon}\\s*${day}\\s*[-–]\\s*(.+)$`, 'i');
  const single = new RegExp(`^${mon}\\s*${day}\\s*[-–]\\s*(.+)$`, 'i');

  // A month name the line states wins; an unreadable one falls back to the
  // block this line was found in, which is the month it belongs to anyway.
  const monthOf = (name) => monthNumber(name) ?? month;

  const asRange = text.match(range);
  if (asRange) {
    const [, m1, d1, m2, d2, title] = asRange;
    return {
      start_date: isoDate(year, monthOf(m1), Number(d1)),
      end_date: isoDate(year, monthOf(m2), Number(d2)),
      title: title.trim(),
    };
  }

  const asSingle = text.match(single);
  if (asSingle) {
    const [, m1, d1, title] = asSingle;
    const date = isoDate(year, monthOf(m1), Number(d1));
    return { start_date: date, end_date: date, title: title.trim() };
  }
  return null;
}

/**
 * Month blocks — as `getCoeCalendar` reads them off the page — into the events
 * and marked days of `coe.schema.json`.
 *
 * A titled event takes its kind from whatever the grid marks its start date as,
 * falling back to the title's own wording. "Last Working Day" matches neither
 * and stays `null`: it is a real entry on the calendar, and inventing a kind
 * for it would be worse than admitting we do not know.
 */
function eventsFromMonths(months) {
  const markedDays = [];
  const warnings = [];
  const kindByDate = new Map();

  for (const block of months || []) {
    const period = parseMonthCaption(block.caption);
    if (!period) {
      warnings.push(`Unreadable month caption: ${JSON.stringify(block.caption)}`);
      continue;
    }
    for (const cell of block.markedDays || []) {
      const day = Number(cell.day);
      if (!Number.isInteger(day) || day < 1 || day > 31) continue;
      const kind = kindFromClass(cell.className);
      if (!kind) {
        warnings.push(`Unrecognised day marker "${cell.className}" in ${block.caption}`);
        continue;
      }
      const date = isoDate(period.year, period.month, day);
      markedDays.push({ date, kind });
      kindByDate.set(date, kind);
    }
  }

  const events = [];
  for (const block of months || []) {
    const period = parseMonthCaption(block.caption);
    if (!period) continue;
    for (const line of block.eventLines || []) {
      const parsed = parseEventLine(line, period);
      if (!parsed) {
        if (String(line || '').trim()) warnings.push(`Unreadable event line: ${JSON.stringify(line)}`);
        continue;
      }
      events.push({
        ...parsed,
        kind: kindByDate.get(parsed.start_date) ?? kindFromTitle(parsed.title),
      });
    }
  }

  events.sort((a, b) => a.start_date.localeCompare(b.start_date));
  markedDays.sort((a, b) => a.date.localeCompare(b.date));
  return { events, markedDays, warnings };
}

/** `COE For COE FOR THE B.E ...` — the heading says "COE For" and then the title. */
function cleanCoeTitle(heading) {
  return String(heading || '')
    .replace(/\s+/g, ' ')
    .replace(/^\s*COE\s+For\s+/i, '')
    .trim() || null;
}

/** `Start Date : 2026-08-24` -> `2026-08-24`. Already ISO on the real page. */
function dateFromHeading(heading) {
  const m = String(heading || '').match(/(\d{4}-\d{2}-\d{2})/);
  return m ? m[1] : null;
}

/** `...&yearId=3` -> `3`. The portal's own id for a CoE. */
function yearIdFromHref(href) {
  const m = String(href || '').match(/[?&]yearId=(\d+)/);
  return m ? m[1] : null;
}

module.exports = {
  monthNumber,
  kindFromClass,
  kindFromTitle,
  parseMonthCaption,
  parseEventLine,
  eventsFromMonths,
  cleanCoeTitle,
  dateFromHeading,
  yearIdFromHref,
};
