/** Parse only identity fields present on the dashboard; never invent enrollment. */
function parseDashboardIdentity(text, expectedUsn) {
  const dashboardText = String(text || '');
  // innerText joins table cells with tabs; enrollment may share a row with Batch.
  const lines = dashboardText.split(/\r?\n|\t/).map(line => line.trim()).filter(Boolean);
  const usnIndex = lines.findIndex(line => line.toUpperCase() === expectedUsn.trim().toUpperCase());
  const candidate = usnIndex > 0 ? lines[usnIndex - 1] : '';
  // Names may contain initials, apostrophes, hyphens and non-Latin letters.
  const studentName = /\p{L}/u.test(candidate) && /^[\p{L}\p{M}\s.'’\-]+$/u.test(candidate)
    && !/^(?:USN|Student Name|Dashboard|Welcome)$/i.test(candidate) ? candidate : null;
  // Read labelled enrollment rather than requiring a B.E-style program-code hyphen.
  const enrollment = lines.map(line => line.match(/^(?:Program\s*:\s*)?([A-Z][A-Za-z0-9.()&/ +\-]*?)\s*[,|·]\s*SEM(?:ESTER)?\s*:?\s*(\d+)\s*[,|·]\s*SEC(?:TION)?\s*:?\s*([A-Z])$/i)).find(Boolean)
    // Preserve the previous portal format when surrounding text prevents a line match.
    || dashboardText.match(/([A-Z][A-Za-z.]*-[A-Za-z]+),\s*SEM\s+(\d+),\s*SEC\s+([A-Z])/i);
  return { studentName, program: enrollment?.[1].trim() || null,
    semester: enrollment ? Number(enrollment[2]) : null, section: enrollment?.[3] || null };
}

module.exports = { parseDashboardIdentity };
