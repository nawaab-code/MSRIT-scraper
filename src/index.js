/**
 * msrit-scraper: read a student's own records from the MSRIT parents portal
 * with their own credentials, using their installed Google Chrome.
 *
 * Main entry points: `createSession` (one login, many reads) and `scrape`
 * (one login, chosen stages, one result document). Everything else is a
 * building block: the readers a logged-in session exposes, the pure parsers
 * (no browser, no network) and the error classes.
 */
const { createSession, Session, STAGES } = require('./session');
const { scrape, DEFAULT_STAGES } = require('./scrape');
const errors = require('./errors');
const readers = require('./readers');
const results = require('./results');
const { validateCredentials, SECOND_FACTOR_TYPES } = require('./credentials');
const { checkPortalIdentity } = require('./identityCheck');
const { createOcrClient, DEFAULT_OCR_ENDPOINT } = require('./ocr');
const { weeksFromDayTables } = require('./timetableParse');
const { eventsFromMonths } = require('./coeParse');
const { academicHistoryFromPage } = require('./examHistoryParse');
const { parseDashboardIdentity } = require('./dashboardIdentity');
const { readAcademicPage } = require('./academicPage');
const { isIdentityBlockPage, isNetworkBlockPage } = require('./identityBlock');
const { deptCodeFromUsn, normalizeCieMarks, normalizeAttendanceRecords } = require('./normalize');
const { normalizeCourseAcademics } = results;

module.exports = {
  // Main API
  createSession,
  scrape,
  Session,
  STAGES,
  DEFAULT_STAGES,
  SECOND_FACTOR_TYPES,
  validateCredentials,
  checkPortalIdentity,
  createOcrClient,
  DEFAULT_OCR_ENDPOINT,
  // Readers (take a logged-in `session.raw`)
  readers,
  // Errors
  ...errors,
  // Pure parsers and normalisers
  weeksFromDayTables,
  eventsFromMonths,
  academicHistoryFromPage,
  parseDashboardIdentity,
  readAcademicPage,
  isIdentityBlockPage,
  isNetworkBlockPage,
  deptCodeFromUsn,
  normalizeCieMarks,
  normalizeAttendanceRecords,
  normalizeCourseAcademics,
  photoDocument: results.photoDocument,
};
