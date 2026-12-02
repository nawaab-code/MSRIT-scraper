/**
 * Synthetic, hand-built HTML mimicking the portal's page shapes: never
 * captured from a live response, no student data. Every name, USN, number and
 * date here is made up. Exists so the parsing logic in src/playwrightSession.js
 * has test coverage that does not depend on live portal access. Matches
 * the exact selectors and regexes that code uses.
 */

const ATT_LINK = 'index.php?option=com_studentdashboard&controller=studentdashboard&task=attendencelist&courseId=101&secId=1&semId=4';
const CIE_LINK = 'index.php?option=com_studentdashboard&controller=studentdashboard&task=ciedetails&courseId=101&secId=1&semId=4';
const ATT_LINK_2 = 'index.php?option=com_studentdashboard&controller=studentdashboard&task=attendencelist&courseId=102&secId=1&semId=4';
const CIE_LINK_2 = 'index.php?option=com_studentdashboard&controller=studentdashboard&task=ciedetails&courseId=102&secId=1&semId=4';
const FEE_LINK = 'index.php?option=com_studentdashboard&controller=studentdashboard&task=studFee';

const dashboard = `<!doctype html><html><body>
<div>TEST STUDENT A</div>
<div>1MS00XX000</div>
<div>B.E-CY, SEM 04, SEC A</div>
<table>
<tr><th>Code</th><th>Name</th><th>Total</th><th>Attended</th><th>%</th><th>Links</th></tr>
<tr>
  <td>CS301</td><td>Data Structures</td><td>40</td><td>34</td><td>85</td>
  <td><a href="${ATT_LINK}">Attendance</a> <a href="${CIE_LINK}">CIE</a></td>
</tr>
<tr>
  <td>CS302</td><td>Operating Systems</td><td>40</td><td>36</td><td>90</td>
  <td><a href="${ATT_LINK_2}">Attendance</a> <a href="${CIE_LINK_2}">CIE</a></td>
</tr>
</table>
<a href="${FEE_LINK}" target="_blank">FEE</a>
</body></html>`;

const attendanceDetail = `<!doctype html><html><body>
<table>
<tr><th>#</th><th>Date</th><th>Slot</th><th>Status</th></tr>
<tr><td>1</td><td>01-07-2026</td><td>1</td><td>Present</td></tr>
<tr><td>2</td><td>02-07-2026</td><td>1</td><td>Absent</td></tr>
<tr><td>3</td><td>03-07-2026</td><td>1</td><td>Present</td></tr>
</table>
<p>PRESENT [34] ABSENT [6] STILL TO GO [0]</p>
</body></html>`;

const cieDetail = `<!doctype html><html><body>
<table>
<tr><th>ATTENDANCE</th><th>IA1</th><th>IA2</th><th>ELIGIBILITY</th><th>FINAL CIE</th></tr>
<tr><td>34/40</td><td>18/20</td><td>17/20</td><td>Eligible</td><td>35/40</td></tr>
</table>
</body></html>`;

// Each field on its own block element: innerText reliably inserts a line
// break at block boundaries (spec-defined), unlike inter-<td> spacing
// within one table row, which is comparatively browser-rendering-dependent
// — a <div>-per-line fixture is what's actually verifiable in a test.
const feeProfile = `<!doctype html><html><body>
<table><tr><td>decorative — real content is read from innerText below, not this cell</td></tr></table>
<div>Email Id : student@example.com</div>
<div>MOBILE : 9999999999</div>
<div>Quota : General</div>
<div>Category Claimed : GM</div>
<div>Category Alloted : GM</div>
<div>Course : Computer Science and Engineering (Cyber Security)</div>
<div>BATCH : 2024</div>
</body></html>`;

// The same dashboard once the college has cleared course registration for the
// coming semester: the header band, nav (FEE included), theme switcher and
// the "Course registration" table are all still rendered, but the table has
// no data rows, so no `task=attendencelist` link exists anywhere on the page.
// dashboardReady.js must still recognise it as a logged-in dashboard.
const dashboardNoCourses = `<!doctype html><html><body>
<nav><a href="index.php">HOME</a> <a href="${FEE_LINK}" target="_blank">FEE</a></nav>
<button>Switch Theme</button>
<div>TEST STUDENT A</div>
<div>1MS00XX000</div>
<div>B.E-CY, SEM 05, SEC A</div>
<div>Credits 32 CREDITS EARNED 128 CREDITS TO GO</div>
<h3>Course registration - CIE and attendance status</h3>
<table>
<tr><th>COURSE CODE</th><th>COURSE NAME</th><th>LESSON PLAN</th><th>COURSE MATERIALS</th><th>ATTENDANCE</th><th>CIE</th></tr>
</table>
</body></html>`;

// USN + DOB entry. `#dd` is the marker that says we are still here.
const loginForm = `<!doctype html><html><body>
<form>
<input type="text" name="username" placeholder="USN">
<select id="dd"><option>01</option></select>
<select id="mm"><option>01</option></select>
<select id="yyyy"><option>2000</option></select>
<button>Login</button>
</form>
</body></html>`;

// The post-DOB second factor. Note it carries the USN in a hidden field and
// can render the theme switcher — which is exactly why the dashboard check
// requires the auth-form markers to be *absent*, not just a signal present.
const secondFactorForm = `<!doctype html><html><body>
<button>Switch Theme</button>
<form>
<input type="hidden" name="username" value="1MS00XX000">
<select id="id-type-select"><option value="1">Father Mobile</option></select>
<input class="digit-input"><input class="digit-input"><input class="digit-input"><input class="digit-input">
<button id="btn-submit">Submit</button>
</form>
</body></html>`;

// Portal error/maintenance interstitial: no auth form, no dashboard chrome.
const unrecognizedPage = `<!doctype html><html><body>
<h1>Service temporarily unavailable</h1>
</body></html>`;

// The portal's browser-identity block page: served for a browser it
// takes for a third-party app, after a login submit or as a 403 on index.php.
const identityBlockPage = `<!doctype html><html><head><title>Login not allowed</title></head><body>
<h1>Login not allowed</h1>
<p>This portal cannot be used from third-party apps. Please open it in Chrome or Safari.</p>
<a href="index.php">Back to login</a>
</body></html>`;

module.exports = {
  ATT_LINK, CIE_LINK, ATT_LINK_2, CIE_LINK_2, FEE_LINK,
  dashboard, attendanceDetail, cieDetail, feeProfile,
  dashboardNoCourses, loginForm, secondFactorForm, unrecognizedPage, identityBlockPage,
};
