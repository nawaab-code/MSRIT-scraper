/**
 * The JSON Schemas in schema/ against what the library really produces.
 *
 * Every stage's output is produced the way the library produces it: the DOM
 * readers run in a real browser against a local HTTP server that serves the
 * synthetic fixtures, and the pure parsers are called directly. The results go
 * through the library's own shaping functions (`src/results.js`) and are
 * validated. Each schema also has negative tests, and the two academic schemas
 * are tested for being closed and for carrying no identity field.
 *
 * Run with: node --test
 */
const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { URL } = require('node:url');
const Ajv2020 = require('ajv/dist/2020');
const addFormats = require('ajv-formats');
const { PlaywrightPortalSession } = require('../src/playwrightSession');
const { Session } = require('../src/session');
const { readStages } = require('../src/scrape');
const { weeksFromDayTables } = require('../src/timetableParse');
const results = require('../src/results');
const portal = require('./fixtures/portalPages');
const timetableFixtures = require('./fixtures/timetablePages');
const coeFixtures = require('./fixtures/coePages');
const examHistoryFixtures = require('./fixtures/examHistoryPages');

// ------------------------------------------------------------------ schemas

const SCHEMA_DIR = path.join(__dirname, '..', 'schema');
const schemaFiles = fs.readdirSync(SCHEMA_DIR).filter((name) => name.endsWith('.schema.json'));
const schemas = Object.fromEntries(
  schemaFiles.map((name) => [name.replace('.schema.json', ''), JSON.parse(fs.readFileSync(path.join(SCHEMA_DIR, name), 'utf8'))]),
);

const ajv = new Ajv2020({ strict: true, allErrors: true });
addFormats(ajv);
for (const schema of Object.values(schemas)) ajv.addSchema(schema);
const validator = (name) => ajv.getSchema(schemas[name].$id);

function check(name, document) {
  const validate = validator(name);
  const ok = validate(document);
  assert.equal(ok, true, `${name} should validate: ${ajv.errorsText(validate.errors)}`);
}

function rejects(name, document, message) {
  const validate = validator(name);
  assert.equal(validate(document), false, message || `${name} should have refused this document`);
}

const clone = (value) => JSON.parse(JSON.stringify(value));

test('every stage output has a schema, and they all compile in strict mode', () => {
  assert.deepEqual(
    Object.keys(schemas).sort(),
    ['academic-history', 'academics', 'coe', 'common', 'dashboard', 'fee-profile', 'photo', 'result', 'timetable'],
  );
  for (const name of Object.keys(schemas)) assert.ok(ajv.getSchema(schemas[name].$id) || name === 'common', name);
  for (const name of Object.keys(schemas)) {
    assert.equal(schemas[name].$schema, 'https://json-schema.org/draft/2020-12/schema', name);
  }
});

// ------------------------------------------------- the local fake portal

const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFUlEQVR42mP8z8BQz0AEYBxVSF+FABJADveWkH6oAAAAAElFTkSuQmCC',
  'base64',
);
const USN = '1MS00XX000';

const NAV = `
  <a href="index.php?option=com_studentdashboard&controller=studentdashboard&task=timetable">TIME TABLE</a>
  <a href="index.php?option=com_bvbsims&controller=academiccal&task=calenderdisplay&yearId=">EVENTS</a>
  <a href="index.php?option=com_history&task=getResult">EXAM HISTORY</a>
  <img src="student-photo.png">`;

let server;
let baseUrl;

before(async () => {
  server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const task = url.searchParams.get('task');
    res.setHeader('Content-Type', url.pathname.endsWith('.png') ? 'image/png' : 'text/html');
    if (url.pathname.endsWith('student-photo.png')) return res.end(TINY_PNG);
    if (task === 'attendencelist') return res.end(portal.attendanceDetail);
    if (task === 'ciedetails') return res.end(portal.cieDetail);
    if (task === 'studFee') return res.end(portal.feeProfile);
    if (task === 'calenderdisplay') return res.end(coeFixtures.fullCoe);
    if (task === 'getResult') return res.end(examHistoryFixtures.examHistoryPage());
    if (task === 'timetable') {
      const start = url.searchParams.get('nextstart') || url.searchParams.get('prevstart');
      if (start === '2026-09-14') return res.end(timetableFixtures.weekMissingAHoliday);
      if (start === '2026-09-21') return res.end(timetableFixtures.lastWeekOfSemester);
      if (start === '2026-08-31') {
        return res.end(timetableFixtures.timetablePage({
          days: [timetableFixtures.dayTable('Monday', '31-08-2026', [['09:00 - 09:55', '24CY51 - FOUNDATIONS OF AI &amp; ML', 'A. EXAMPLE', 'CRD 407', '']])],
          next: { start: '2026-09-07', end: '2026-09-12' },
          prev: null,
        }));
      }
      return res.end(timetableFixtures.weekWithEveryShape);
    }
    return res.end(portal.dashboard.replace('</body>', `${NAV}</body>`));
  });
  await new Promise((resolve) => server.listen(0, resolve));
  baseUrl = `http://localhost:${server.address().port}`;
});

after(async () => {
  await new Promise((resolve) => server.close(resolve));
});

async function withRawSession(fn) {
  const session = new PlaywrightPortalSession({
    usn: USN,
    dob: { dd: '01', mm: '01', yyyy: '2000' },
    secondFactor: { type: 'father_mobile', value: '1234' },
    log: () => {},
  });
  await session.open();
  try {
    await session.page.goto(`${baseUrl}/index.php`);
    return await fn(session);
  } finally {
    await session.close();
  }
}

/** A public Session over the fixture portal. "Logging in" just loads the fixture dashboard, like returning to it. */
async function withSession(fn) {
  return withRawSession(async (raw) => {
    raw.login = async () => { await raw.page.goto(`${baseUrl}/index.php`); };
    return fn(new Session(raw, USN));
  });
}

// ------------------------------------------- stage outputs, public shapes

const readDashboard = () => withSession((session) => session.readDashboard());
const readFeeProfile = () => withSession((session) => session.readFeeProfile());
const readAcademics = () => withSession((session) => session.readAcademics());
const readTimetable = () => withSession((session) => session.readTimetable());
const readCoe = () => withSession((session) => session.readCoeCalendar());
const readAcademicHistory = () => withSession((session) => session.readAcademicHistory());
async function readPhoto() {
  const found = await withSession((session) => session.readPhoto());
  assert.ok(Buffer.isBuffer(found.bytes));
  assert.equal(found.photo.sha256, crypto.createHash('sha256').update(found.bytes).digest('hex'));
  return found.photo;
}

// ---------------------------------------------------------- positive tests

describe('stage outputs validate against their schemas', () => {
  const out = {};

  before(async () => {
    out.dashboard = await readDashboard();
    out.feeProfile = await readFeeProfile();
    out.academics = await readAcademics();
    out.timetable = await readTimetable();
    out.coe = await readCoe();
    out.academicHistory = await readAcademicHistory();
    out.photo = await readPhoto();
  });

  test('dashboard identity and courses', () => {
    assert.equal(out.dashboard.courses.length, 2, 'the fixture registers two courses');
    check('dashboard', out.dashboard);
    // The fixture writes `SEM 04`; the parser makes that a number.
    assert.equal(out.dashboard.student.semester, 4);
  });

  test('dashboard with registration cleared: no courses is valid', () => {
    check('dashboard', { ...out.dashboard, courses: [] });
  });

  test('fee profile', () => {
    assert.equal(out.feeProfile.email, 'student@example.com');
    check('fee-profile', out.feeProfile);
  });

  test('fee profile where the portal left fields blank', () => {
    check('fee-profile', { ...out.feeProfile, quota: null, batch: null });
  });

  test('academics: attendance and CIE for every course', () => {
    assert.equal(out.academics.courses.length, 2);
    const [first] = out.academics.courses;
    assert.equal(first.attendance.records.length, 3);
    assert.equal(first.attendance.records[0].date, '2026-07-01', 'the portal dd-mm-yyyy is converted');
    assert.deepEqual(first.cie.map((mark) => mark.component), ['IA1', 'IA2']);
    check('academics', out.academics);
  });

  test('academics: a section that was not read is simply absent, and an empty one is valid', () => {
    const [first] = out.academics.courses;
    check('academics', { courses: [{ course_code: first.course_code, sem_id: first.sem_id }] });
    check('academics', { courses: [{ ...clone(first), attendance: { ...first.attendance, records: [] }, cie: [] }] });
    check('academics', { courses: [] });
  });

  test('timetable', () => {
    assert.ok(out.timetable.weeks.length >= 4);
    check('timetable', out.timetable);
  });

  test('timetable from the pure parser, with unreadable rows dropped', () => {
    const { weeks } = weeksFromDayTables([
      { dayName: 'Wednesday', dateText: '09-09-2026', rows: [
        { time: '09:00 - 09:55', course: 'A COURSE WITH NO CODE', faculty: 'F. EXAMPLE', room: '', batch: '' },
        { time: 'from nine to ten', course: '24CY51 - X', faculty: '', room: '', batch: '' },
      ] },
      { dayName: 'Thursday', dateText: '31-02-2026', rows: [] },
    ]);
    assert.equal(weeks.length, 1);
    assert.equal(weeks[0].slots[0].course_code, null);
    check('timetable', { weeks });
  });

  test('CoE calendar', () => {
    assert.ok(out.coe.events.length > 0);
    check('coe', out.coe);
  });

  test('academic history: sessions, backlogs, SGPA and CGPA', () => {
    assert.ok(out.academicHistory.semesters.length > 1);
    assert.equal(out.academicHistory.semesters[0].cgpa, null, 'the first session has no running average');
    assert.ok(out.academicHistory.semesters.some((s) => s.courses.some((c) => c.audited)), 'an audited course is covered');
    check('academic-history', out.academicHistory);
  });

  test('photo metadata', () => {
    assert.equal(out.photo.size_bytes, TINY_PNG.length);
    check('photo', out.photo);
    check('photo', { ...out.photo, file: 'photo.jpg' });
  });

  test('the combined result, with every stage', () => {
    check('result', {
      schema_version: 1,
      student: out.dashboard.student,
      courses: out.dashboard.courses,
      fee_profile: out.feeProfile,
      academics: out.academics,
      timetable: out.timetable,
      coe: out.coe,
      academic_history: out.academicHistory,
      photo: out.photo,
      errors: [],
    });
  });

  test('the combined result is valid when a stage failed and the others survived', () => {
    check('result', {
      schema_version: 1,
      student: out.dashboard.student,
      courses: out.dashboard.courses,
      academics: out.academics,
      errors: [{ stage: 'timetable', code: 'portal_compatibility', message: 'Time Table link not found on the dashboard' }],
    });
    check('result', { schema_version: 1, errors: [{ stage: 'login', code: 'portal_auth', message: 'Login failed' }] });
  });

  // ---------------------------------------------------------- negative tests

  describe('negative: each schema refuses a malformed document', () => {
    test('dashboard', () => {
      const bad = (mutate) => { const doc = clone(out.dashboard); mutate(doc); return doc; };
      rejects('dashboard', bad((d) => { delete d.student.usn; }), 'a student without a USN');
      rejects('dashboard', bad((d) => { d.student.usn = 'not a usn'; }), 'a malformed USN');
      rejects('dashboard', bad((d) => { d.student.semester = 0; }), 'semester 0');
      rejects('dashboard', bad((d) => { d.student.semester = '4'; }), 'semester as text');
      rejects('dashboard', bad((d) => { d.courses[0].code = ''; }), 'a course with no code');
      rejects('dashboard', bad((d) => { delete d.courses; }), 'no courses array');
    });

    test('fee profile', () => {
      const bad = (mutate) => { const doc = clone(out.feeProfile); mutate(doc); return doc; };
      rejects('fee-profile', bad((d) => { delete d.email; }), 'a missing key');
      rejects('fee-profile', bad((d) => { d.mobile = ''; }), 'blank is null, not an empty string');
      rejects('fee-profile', bad((d) => { d.batch = 2024; }), 'a number where text is expected');
    });

    test('academics', () => {
      const bad = (mutate) => { const doc = clone(out.academics); mutate(doc); return doc; };
      rejects('academics', bad((d) => { d.usn = USN; }), 'a USN at the top level');
      rejects('academics', bad((d) => { d.student = { name: 'X' }; }), 'identity at the top level');
      rejects('academics', bad((d) => { d.courses[0].course_name = 'Data Structures'; }), 'a course name');
      rejects('academics', bad((d) => { d.courses[0].course_id = 101; }), 'a portal course id');
      rejects('academics', bad((d) => { d.courses[0].attendance.email = 'a@b.c'; }), 'an unknown attendance field');
      rejects('academics', bad((d) => { d.courses[0].cie[0].extra = 1; }), 'an unknown CIE field');
      rejects('academics', bad((d) => { d.courses[0].attendance.records[0].status = 'Leave'; }), 'an unknown status');
      rejects('academics', bad((d) => { d.courses[0].attendance.records[0].date = '01-07-2026'; }), 'the portal date form');
      rejects('academics', bad((d) => { d.courses[0].attendance.percentage = 101; }), 'a percentage over 100');
      rejects('academics', bad((d) => { delete d.courses[0].sem_id; }), 'a course with no sem_id');
    });

    test('timetable', () => {
      const bad = (mutate) => { const doc = clone(out.timetable); mutate(doc); return doc; };
      rejects('timetable', bad((d) => { d.weeks = []; }), 'no weeks');
      rejects('timetable', bad((d) => { d.weeks[0].week_start = '31-08-2026'; }), 'the portal date form');
      rejects('timetable', bad((d) => { d.weeks[0].week_start = '2026-02-31'; }), 'an impossible date');
      const withSlot = (mutate) => bad((d) => mutate(d.weeks.find((w) => w.slots.length).slots[0]));
      rejects('timetable', withSlot((s) => { s.day = 8; }), 'day 8');
      rejects('timetable', withSlot((s) => { s.start = '9:00'; }), 'an unpadded time');
      rejects('timetable', withSlot((s) => { delete s.room; }), 'a slot with no room key');
    });

    test('CoE calendar', () => {
      const bad = (mutate) => { const doc = clone(out.coe); mutate(doc); return doc; };
      rejects('coe', bad((d) => { d.coe.title = null; }), 'a CoE with no title');
      rejects('coe', bad((d) => { d.events[0].kind = 'party'; }), 'an unknown event kind');
      rejects('coe', bad((d) => { d.marked_days[0].kind = null; }), 'a marked day with no kind');
      rejects('coe', bad((d) => { d.events[0].start_date = '24-08-2026'; }), 'the portal date form');
      rejects('coe', bad((d) => { delete d.marked_days; }), 'no marked_days');
    });

    test('academic history', () => {
      const bad = (mutate) => { const doc = clone(out.academicHistory); mutate(doc); return doc; };
      rejects('academic-history', bad((d) => { d.usn = USN; }), 'a USN');
      rejects('academic-history', bad((d) => { d.warnings = []; }), 'the parser\'s warnings');
      rejects('academic-history', bad((d) => { d.semesters = []; }), 'no sessions: a page that was not understood');
      rejects('academic-history', bad((d) => { d.semesters[0].student_name = 'X'; }), 'an unknown session field');
      rejects('academic-history', bad((d) => { d.semesters[0].courses[0].faculty = 'X'; }), 'an unknown course field');
      rejects('academic-history', bad((d) => { d.backlogs[0].course_kind = 'lab'; }), 'an unknown course kind');
      rejects('academic-history', bad((d) => { d.cumulative.cgpa = 'N/A'; }), 'a CGPA as text');
      rejects('academic-history', bad((d) => { d.semesters[0].sgpa = -1; }), 'a negative SGPA');
      rejects('academic-history', bad((d) => { d.portal_updated_on = '01/01/2026'; }), 'the portal date form');
      rejects('academic-history', bad((d) => { delete d.cumulative; }), 'no cumulative block');
    });

    test('photo', () => {
      const bad = (mutate) => { const doc = clone(out.photo); mutate(doc); return doc; };
      rejects('photo', bad((d) => { d.sha256 = 'ABC'; }), 'a malformed hash');
      rejects('photo', bad((d) => { d.content_type = 'text/html'; }), 'a non-image type');
      rejects('photo', bad((d) => { d.size_bytes = 0; }), 'an empty image');
      rejects('photo', bad((d) => { delete d.size_bytes; }), 'no size');
    });

    test('combined result', () => {
      const ok = { schema_version: 1, student: out.dashboard.student, errors: [] };
      check('result', ok);
      rejects('result', { student: ok.student, errors: [] }, 'no schema_version');
      rejects('result', { ...ok, schema_version: 2 }, 'a version this schema does not describe');
      rejects('result', { ...ok, errors: undefined }, 'no errors array');
      rejects('result', { ...ok, errors: [{ stage: 'login', code: 'Portal Auth', message: 'x' }] }, 'a code that is not snake case');
      rejects('result', { ...ok, errors: [{ stage: 'mugshot', code: 'x', message: 'x' }] }, 'an unknown stage');
      rejects('result', { ...ok, academics: { courses: [{ course_code: 'CS301', sem_id: 4, usn: USN }] } }, 'identity inside the nested academics');
      rejects('result', { ...ok, academic_history: { ...out.academicHistory, semesters: [] } }, 'an invalid nested history');
    });
  });
});

// ----------------------------------------- the two academic schemas

describe('the academic schemas are closed and name no student', () => {
  const academicSchemas = ['academics', 'academic-history'];
  const IDENTITY_KEYS = [
    'usn', 'name', 'student_name', 'studentName', 'email', 'mobile', 'phone', 'dob', 'date_of_birth',
    'dob_dd', 'dob_mm', 'dob_yyyy', 'second_factor', 'second_factor_type', 'second_factor_value',
    'photo', 'mugshot', 'student', 'program', 'section', 'batch',
  ];

  /** Every schema object in a document, with the path to it. */
  function* subschemas(node, at = '#') {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const [index, item] of node.entries()) yield* subschemas(item, `${at}/${index}`);
      return;
    }
    yield [at, node];
    for (const [key, value] of Object.entries(node)) yield* subschemas(value, `${at}/${key}`);
  }

  for (const name of academicSchemas) {
    test(`${name}: every object is closed with additionalProperties false`, () => {
      const open = [];
      for (const [at, node] of subschemas(schemas[name])) {
        const isObjectSchema = node.type === 'object' || (node.properties && typeof node.properties === 'object' && !Array.isArray(node.properties) && node.type !== undefined);
        if (isObjectSchema && node.additionalProperties !== false) open.push(at);
      }
      assert.deepEqual(open, [], `these object schemas accept unknown properties: ${open.join(', ')}`);
    });

    test(`${name}: no property is an identity field`, () => {
      const found = [];
      for (const [at, node] of subschemas(schemas[name])) {
        if (!node.properties || typeof node.properties !== 'object' || Array.isArray(node.properties)) continue;
        for (const key of Object.keys(node.properties)) {
          if (IDENTITY_KEYS.includes(key)) found.push(`${at}/properties/${key}`);
        }
      }
      assert.deepEqual(found, []);
    });

    test(`${name}: does not $ref the identity schemas`, () => {
      const refs = [];
      for (const [, node] of subschemas(schemas[name])) {
        if (typeof node.$ref === 'string' && !node.$ref.startsWith('#') && !node.$ref.startsWith('common.schema.json')) refs.push(node.$ref);
      }
      assert.deepEqual(refs, []);
    });
  }

  test('the identity keys are caught if one is ever added', () => {
    // Proves the walker above is looking: the identity schema does carry them.
    const names = [];
    for (const [, node] of subschemas(schemas.dashboard)) {
      if (node.properties && !Array.isArray(node.properties)) names.push(...Object.keys(node.properties));
    }
    assert.ok(names.includes('usn') && names.includes('name'));
    const feeKeys = Object.keys(schemas['fee-profile'].properties);
    assert.ok(feeKeys.includes('email') && feeKeys.includes('mobile'));
  });
});

// ----------------------------------------- scrape(): the combined document

describe('readStages builds a result document that validates', () => {
  test('every stage in one session, with the photo handed over separately', async () => {
    const photos = [];
    const done = [];
    const result = await withSession(async (session) => {
      const doc = { schema_version: 1, errors: [] };
      await readStages(session, ['dashboard', 'fee_profile', 'academics', 'timetable', 'coe', 'academic_history', 'photo'], doc, {
        onStage: (stage) => done.push(stage),
        onPhoto: (photo) => photos.push(photo),
      });
      return doc;
    });
    assert.deepEqual(done, ['dashboard', 'fee_profile', 'academics', 'timetable', 'coe', 'academic_history', 'photo']);
    assert.deepEqual(result.errors, []);
    check('result', result);
    assert.equal(photos.length, 1);
    assert.equal(photos[0].content_type, 'image/png');
    assert.equal(photos[0].bytes.length, result.photo.size_bytes);
    assert.equal(result.student.usn, USN);
    assert.equal(result.courses.length, 2);
  });

  test('a stage that fails is an error entry, and the other stages are still returned', async () => {
    const doc = await withSession(async (session) => {
      const out = { schema_version: 1, errors: [] };
      session.readFeeProfile = async () => { throw Object.assign(new Error('Student Basic Details not found'), { code: 'portal_changed' }); };
      await readStages(session, ['dashboard', 'fee_profile', 'coe'], out);
      return out;
    });
    assert.ok(doc.student && doc.coe, 'the stages around the failure were read');
    assert.equal(doc.fee_profile, undefined);
    assert.deepEqual(doc.errors, [{ stage: 'fee_profile', code: 'portal_changed', message: 'Student Basic Details not found' }]);
    check('result', doc);
  });

  test('an error without a usable code is reported as unknown, with no query strings in the message', async () => {
    const doc = await withSession(async (session) => {
      const out = { schema_version: 1, errors: [] };
      session.readCoeCalendar = async () => { throw new Error('page.goto: net::ERR_FAILED at https://example.test/index.php?ksign=SECRET&x=1\nstack line'); };
      await readStages(session, ['coe'], out);
      return out;
    });
    assert.equal(doc.errors[0].code, 'unknown');
    assert.ok(!doc.errors[0].message.includes('SECRET'), doc.errors[0].message);
    assert.ok(!doc.errors[0].message.includes('stack line'));
    check('result', doc);
  });

  test('a rate limit stops the run after the stage that hit it, keeping what was read', async () => {
    const { RateLimitedError } = require('../src/errors');
    const doc = await withSession(async (session) => {
      const out = { schema_version: 1, errors: [] };
      session.readAcademics = async () => { throw Object.assign(new RateLimitedError(), { partial: { courses: [] } }); };
      await readStages(session, ['dashboard', 'academics', 'timetable'], out);
      return out;
    });
    assert.ok(doc.student);
    assert.deepEqual(doc.academics, { courses: [] });
    assert.equal(doc.timetable, undefined, 'no more requests once the portal asked for fewer');
    assert.deepEqual(doc.errors.map((e) => [e.stage, e.code]), [['academics', 'rate_limited']]);
    check('result', doc);
  });
});

test('scrape() refuses what it cannot run before touching a browser', async () => {
  const { scrape } = require('../src/scrape');
  await assert.rejects(scrape({ credentials: {}, stages: ['nope'] }), /Unknown stage/);
  await assert.rejects(scrape({ credentials: {}, stages: [] }), TypeError);
  await assert.rejects(scrape({ credentials: { usn: 'x' } }), /credentials/);
});
