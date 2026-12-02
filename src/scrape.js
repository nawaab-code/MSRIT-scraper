/**
 * `scrape()`: one login, the stages you ask for, one result document
 * (`schema/result.schema.json`).
 */
const { createSession, STAGES } = require('./session');
const { ERROR_CODES } = require('./errors');

const DEFAULT_STAGES = Object.freeze(['dashboard', 'academics']);

/** A message safe to put in the result: first line only, no query strings (they can carry the portal's signed tokens). */
function safeMessage(err) {
  const first = String((err && err.message) || err).split('\n')[0];
  return first.replace(/\?[^\s"')]*/g, '?…').slice(0, 300);
}

function errorEntry(stage, err) {
  return { stage, code: typeof err.code === 'string' && /^[a-z][a-z0-9_]*$/.test(err.code) ? err.code : 'unknown', message: safeMessage(err) };
}

/**
 * Logs in once and reads the requested stages in one browser session.
 *
 * Portal failures do not throw: they are collected in `errors[]`, and the data
 * sets that were read are still returned. A failed login ends the run with
 * only `errors`. A rate limit ends it after the stage that hit it. Passing a
 * bad option (an unknown stage, malformed credentials) throws a `TypeError`.
 *
 * @param {object} options  everything `createSession` accepts, plus:
 * @param {string[]} [options.stages]  any of dashboard, fee_profile, academics, timetable, coe, academic_history, photo (default: dashboard and academics)
 * @param {{windowWeeks?: number, stopAfterEmptyWeeks?: number}} [options.timetable]
 * @param {(stage: string) => void} [options.onStage]  called as each stage starts (`login` first)
 * @param {(progress: {stage: string, done: number, total: number}) => void} [options.onProgress]  academics courses and timetable weeks
 * @param {(photo: {bytes: Buffer, content_type: string}) => void|Promise<void>} [options.onPhoto]  the photo bytes; the result only carries their hash, size and type
 * @returns {Promise<object>} the result document
 */
async function scrape(options = {}) {
  const { stages = DEFAULT_STAGES, timetable = {}, onStage = () => {}, onProgress = () => {}, onPhoto, ...sessionOptions } = options;
  if (!Array.isArray(stages) || stages.length === 0) throw new TypeError('stages must be a non-empty array');
  for (const stage of stages) {
    if (!STAGES.includes(stage)) throw new TypeError(`Unknown stage "${stage}". Stages are: ${STAGES.join(', ')}`);
  }
  const wanted = STAGES.filter((stage) => stages.includes(stage));
  const result = { schema_version: 1, errors: [] };

  let session;
  onStage('login');
  try {
    session = await createSession(sessionOptions);
    await session.login();
  } catch (err) {
    if (err instanceof TypeError) throw err;
    result.errors.push(errorEntry('login', err));
    await session?.close().catch(() => {});
    return result;
  }

  try {
    await readStages(session, wanted, result, { timetable, onStage, onProgress, onPhoto });
  } finally {
    await session.close().catch(() => {});
  }
  return result;
}

/**
 * Reads `stages` from a logged-in `session` into `result`, in order. A failing
 * stage adds to `result.errors` and the next one still runs, unless the
 * failure says the portal is turning requests away.
 */
async function readStages(session, stages, result, { timetable = {}, onStage = () => {}, onProgress = () => {}, onPhoto } = {}) {
  for (const stage of stages) {
    onStage(stage);
    try {
      await runStage(session, stage, result, { timetable, onProgress, onPhoto });
    } catch (err) {
      if (err.partial) result.academics = err.partial;
      result.errors.push(errorEntry(stage, err));
      // The portal is turning requests away: more of them would only make it worse.
      if (err.rateLimited || session.rateLimited || err.code === ERROR_CODES.PORTAL_UNREACHABLE) break;
    }
  }
  return result;
}

async function runStage(session, stage, result, { timetable, onProgress, onPhoto }) {
  switch (stage) {
    case 'dashboard': {
      const { student, courses } = await session.readDashboard();
      result.student = student;
      result.courses = courses;
      break;
    }
    case 'fee_profile':
      result.fee_profile = await session.readFeeProfile();
      break;
    case 'academics':
      result.academics = await session.readAcademics({
        onCourse: (done, total) => onProgress({ stage, done, total }),
        onCourseError: (course, err) => result.errors.push({ ...errorEntry('academics', err), message: `${course.code}: ${safeMessage(err)}` }),
      });
      break;
    case 'timetable':
      result.timetable = await session.readTimetable({
        windowWeeks: timetable.windowWeeks,
        stopAfterEmptyWeeks: timetable.stopAfterEmptyWeeks,
        onWeek: (done, total) => onProgress({ stage, done, total }),
      });
      break;
    case 'coe':
      result.coe = await session.readCoeCalendar();
      break;
    case 'academic_history':
      result.academic_history = await session.readAcademicHistory();
      break;
    case 'photo': {
      const found = await session.readPhoto();
      if (found) {
        result.photo = found.photo;
        if (onPhoto) await onPhoto({ bytes: found.bytes, content_type: found.photo.content_type });
      }
      break;
    }
    default:
      throw new TypeError(`Unknown stage "${stage}"`);
  }
}

module.exports = { scrape, readStages, STAGES, DEFAULT_STAGES };
