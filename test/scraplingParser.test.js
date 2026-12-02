const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const fixtures = require('./fixtures/portalPages');
const nestedTables = require('./fixtures/scraplingNestedTables');

function parse(inputs) {
  const result = spawnSync(process.env.SCRAPLING_PYTHON, [path.join(__dirname, '../src/scrapling_reader.py'), '--parse'], { input: inputs.map(i => JSON.stringify(i)).join('\n') + '\n', encoding: 'utf8', timeout: 10_000, windowsHide: true });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim().split('\n').map(s => JSON.parse(s));
}

test('static parser visits nested attendance records only once', { skip: !process.env.SCRAPLING_PYTHON }, () => {
  const [result] = parse([{ kind: 'attendance', html: nestedTables.attendance }]);
  assert.equal(result.recognized, true);
  assert.deepEqual(result.data.records, [
    { date: '01-10-2026', timeSlot: '09:00 TO 09:55', status: 'Present' },
    { date: '02-10-2026', timeSlot: '09:00 TO 09:55', status: 'Absent' },
  ]);
});

test('static parser keeps nested CIE headers in their owning table and reads each row once', { skip: !process.env.SCRAPLING_PYTHON }, () => {
  const [result] = parse([{ kind: 'cie', html: nestedTables.cie }]);
  assert.equal(result.recognized, true);
  assert.deepEqual(result.data, [
    { IA1: '21', IA2: '24', ELIGIBILITY: 'Eligible' },
    { 'ASSIGNMENT 1': '8', 'ASSIGNMENT 2': '9' },
  ]);
});

test('static parser does not combine unrelated nested headings into an empty attendance table', { skip: !process.env.SCRAPLING_PYTHON }, () => {
  const [result] = parse([{ kind: 'attendance', html: nestedTables.unrelatedHeadings }]);
  assert.equal(result.recognized, false);
});

test('static attendance parser rejects unread history rather than proving an empty section', { skip: !process.env.SCRAPLING_PYTHON }, () => {
  const heading = '<table><tr><th>#</th><th>Date</th><th>Time</th><th>Status</th></tr>';
  const rows = parse([
    { kind: 'attendance', html: `${heading}</table><p>Present [4] Absent [2]</p>` },
    { kind: 'attendance', html: `${heading}<tr><td>1</td><td>pending</td><td>09:00</td><td>Present</td></tr></table>` },
    { kind: 'attendance', html: `${heading}<tr><td>1</td><td>01-10-2026</td><td>09:00</td><td>Loading</td></tr></table>` },
    { kind: 'attendance', html: `${heading}<tr><td colspan="4">Service unavailable</td></tr></table><p>Present [0] Absent [0]</p>` },
    { kind: 'attendance', html: `${heading}</table>` },
    { kind: 'attendance', html: '<p>Present [0] Absent [0]</p>' },
  ]);
  assert.deepEqual(rows.map(row => row.recognized), [false, false, false, false, true, true]);
});

test('static CIE parser needs an assessment header that persists as marks', { skip: !process.env.SCRAPLING_PYTHON }, () => {
  const rows = parse([
    { kind: 'cie', html: '<table><tr><th>Eligibility</th></tr></table>' },
    { kind: 'cie', html: '<table><tr><th>FINAL CIE</th><th>Eligibility</th></tr></table>' },
    { kind: 'cie', html: '<table><tr><th>IA1</th><th>Eligibility</th></tr></table>' },
  ]);
  assert.deepEqual(rows.map(row => row.recognized), [false, false, true]);
});

test('static CIE parser recognizes portal test and assignment schema plus compact assessment labels', { skip: !process.env.SCRAPLING_PYTHON }, () => {
  const headers = ['T 1', 'T 2', 'T 3', 'T 4', 'A/Q 1', 'A/Q 2', 'A/Q 3', 'FINAL CIE', 'ATTENDANCE', 'ELIGIBILITY'];
  const values = ['21/30', '24/30', '0/30', '0/30', '8/10', '9/10', '0/10', '33/50', '80%', 'Eligible'];
  const html = `<table><tr>${headers.map(h => `<th>${h}</th>`).join('')}</tr><tr>${values.map(v => `<td>${v}</td>`).join('')}</tr></table>`;
  const rows = parse([
    { kind: 'cie', html },
    ...['CIE1', 'IA1', 'ASSIGNMENT1'].map(h => ({ kind: 'cie', html: `<table><tr><th>${h}</th></tr></table>` })),
  ]);
  assert.deepEqual(rows.map(row => row.recognized), [true, true, true, true]);
  assert.deepEqual(rows[0].data, [Object.fromEntries(headers.map((h, i) => [h, values[i]]))]);
});

test('static parser rejects login/dashboard/maintenance and recognizes real empty academic tables', { skip: !process.env.SCRAPLING_PYTHON }, () => {
  const inputs = [
    { kind: 'attendance', html: fixtures.loginForm },
    { kind: 'cie', html: fixtures.secondFactorForm },
    { kind: 'attendance', html: fixtures.dashboard },
    { kind: 'cie', html: fixtures.unrecognizedPage },
    { kind: 'attendance', html: '<table><tr><th>Date</th><th>Status</th></tr></table><p>Present [0] Absent [0] Still to go [20]</p>' },
    { kind: 'cie', html: '<table><tr><th>IA1</th><th>Eligibility</th></tr></table>' },
    { kind: 'attendance', html: fixtures.attendanceDetail.replace('STILL TO GO [0]', 'STILL TO GO [N/A]') },
  ];
  const result = spawnSync(process.env.SCRAPLING_PYTHON, [path.join(__dirname, '../src/scrapling_reader.py'), '--parse'], { input: inputs.map(i => JSON.stringify(i)).join('\n') + '\n', encoding: 'utf8', timeout: 10_000, windowsHide: true });
  assert.equal(result.status, 0, result.stderr);
  const rows = result.stdout.trim().split('\n').map(s => JSON.parse(s));
  assert.deepEqual(rows.slice(0, 4).map(r => r.recognized), [false, false, false, false]);
  assert.deepEqual(rows[4], { recognized: true, data: { records: [], totalPresent: 0, totalAbsent: 0, stillToGo: 20 } });
  assert.deepEqual(rows[5], { recognized: true, data: [] });
  assert.equal(rows[6].recognized, true);
  assert.equal(rows[6].data.stillToGo, null);
  assert.equal(rows[6].data.records.length, 3);
});
