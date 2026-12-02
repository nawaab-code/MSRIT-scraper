const { test } = require('node:test');
const assert = require('node:assert/strict');
const { parseDashboardIdentity } = require('../src/dashboardIdentity');
const enrollmentFixtures = require('./fixtures/dashboardEnrollment');

for (const name of ['T. S. EXAMPLE', "D'EXAMPLE", 'Test-Student D’Example', 'परीक्षण छात्र']) {
  test(`dashboard preserves punctuation and Unicode in ${name}`, () => {
    assert.deepEqual(parseDashboardIdentity(`Dashboard\n${name}\n1MS00XX001\nB.E-CY, SEM 5, SEC B`, '1MS00XX001'),
      { studentName: name, program: 'B.E-CY', semester: 5, section: 'B' });
  });
}
test('missing name or enrollment stays absent instead of fabricating a profile', () => {
  assert.deepEqual(parseDashboardIdentity('Dashboard\n1MS00XX001', '1MS00XX001'),
    { studentName: null, program: null, semester: null, section: null });
});

for (const { enrollment, program, semester, section } of enrollmentFixtures) {
  test(`dashboard reads labelled enrollment: ${enrollment}`, () => {
    assert.deepEqual(parseDashboardIdentity(`Dashboard\nTEST STUDENT B\n1MS00XX001\n${enrollment}`, '1MS00XX001'),
      { studentName: 'TEST STUDENT B', program, semester, section });
  });
}
