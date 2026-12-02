// Synthetic portal-shaped pages only; no student data or portal responses.
module.exports = {
  attendance: `<table class="layout"><tr><td>
    <table><thead><tr><th>No</th><th>Date</th><th>Time</th><th>Status</th></tr></thead>
      <tbody><tr><td>1</td><td>01-10-2026</td><td>09:00 TO 09:55</td><td>Present</td></tr>
      <tr><td>2</td><td>02-10-2026</td><td>09:00 TO 09:55</td><td>Absent</td></tr></tbody>
    </table>
  </td></tr></table>`,
  cie: `<table class="layout"><tr><td>
    <table><thead><tr><th>IA1</th><th>IA2</th><th>Eligibility</th></tr></thead>
      <tbody><tr><td>21</td><td>24</td><td>Eligible</td></tr></tbody>
    </table>
    <table><tr><th>Assignment 1</th><th>Assignment 2</th></tr>
      <tr><td>8</td><td>9</td></tr>
    </table>
  </td></tr></table>`,
  unrelatedHeadings: `<table class="layout"><tr><td>
    <table><tr><th>Date</th></tr></table>
    <table><tr><th>Status</th></tr></table>
  </td></tr></table>`,
};
