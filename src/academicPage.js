/** Shared browser validation for detail tabs and navigation fallback. */
function readAcademicPage({ kind }) {
  const doc = document;
  if (doc.querySelector('#dd, #id-type-select, input.digit-input')) return { recognized: false, reason: 'auth_form' };
  const cellsOf = (row, tag) => Array.from(row.children).filter(cell => cell.localName === tag).map(cell => cell.innerText.trim());
  const ownRows = table => Array.from(table.rows).filter(row => row.closest('table') === table);
  if (kind === 'attendance') {
    const text = doc.body?.innerText || '';
    const grab = re => { const m = text.match(re); return m ? Number(m[1]) : null; };
    const records = [];
    let invalidRows = false;
    for (const row of doc.querySelectorAll('table tr')) {
      const cells = cellsOf(row, 'td');
      if (cells.length >= 4 && /^\d{2}-\d{2}-\d{4}$/.test(cells[1])) {
        if (!/^(?:present|absent)$/i.test(cells[3])) invalidRows = true;
        records.push({ date: cells[1], timeSlot: cells[2], status: cells[3] });
      }
    }
    const data = {
      records, totalPresent: grab(/PRESENT\s*\[(\d+)\]/),
      totalAbsent: grab(/ABSENT\s*\[(\d+)\]/), stillToGo: grab(/STILL\s*TO\s*GO\s*\[(\d+)\]/),
    };
    // Some courses omit STILL TO GO. Historical rows still prove this is
    // attendance; dashboard/login/maintenance tables do not have these rows.
    const hasRecords = records.length > 0 && !invalidRows;
    const hasSummary = data.totalPresent !== null && data.totalAbsent !== null;
    let hasEmptyTable = false;
    for (const table of doc.querySelectorAll('table')) {
      const rows = ownRows(table);
      const headings = rows.flatMap(row => cellsOf(row, 'th')).map(h => h.toUpperCase());
      if (!headings.some(h => /\bDATE\b/.test(h)) || !headings.some(h => /\bSTATUS\b/.test(h))) continue;
      const bodyRows = rows.map(row => cellsOf(row, 'td')).filter(cells => cells.some(Boolean));
      hasEmptyTable ||= bodyRows.length === 0;
      invalidRows ||= bodyRows.some(cells => cells.length < 4 || !/^\d{2}-\d{2}-\d{4}$/.test(cells[1]) || !/^(?:present|absent)$/i.test(cells[3]));
    }
    // A summary with nonzero totals proves classes exist, not that a missing
    // history table is empty. Never replace history on a partial/loading page.
    const missingHistory = records.length === 0 && ((data.totalPresent || 0) > 0 || (data.totalAbsent || 0) > 0);
    return { recognized: !invalidRows && !missingHistory && (hasRecords || hasSummary || hasEmptyTable), reason: 'attendance_shape_missing', data };
  }
  const data = [];
  let recognized = false;
  const hasAssessment = headers => headers.some(h => h.toUpperCase() !== 'FINAL CIE' && /\b(?:CIE(?:\s*\d+)?|IA\s*\d+|ASSIGNMENT(?:\s*\d+)?|T\s*\d+|A\s*\/\s*Q\s*\d+)\b/i.test(h));
  // Scope headers to their own table so dashboard/decorative tables cannot become CIE marks.
  for (const table of doc.querySelectorAll('table')) {
    let headers = [];
    for (const row of ownRows(table)) {
      const ths = cellsOf(row, 'th');
      if (ths.length) {
        headers = ths;
        recognized ||= hasAssessment(headers);
        continue;
      }
      const cells = cellsOf(row, 'td');
      if (hasAssessment(headers) && cells.some(Boolean)) {
        data.push(Object.fromEntries(headers.map((h, i) => [h, cells[i] ?? ''])));
      }
    }
  }
  return { recognized, data };
}

module.exports = { readAcademicPage };
