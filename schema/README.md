# Output schemas

JSON Schema (draft 2020-12) for every data set the library returns. The
schemas are the contract between the library and whatever consumes its output,
in any language: a `scrape()` result validates against `result.schema.json`,
and each stage's value validates against its own schema.

They describe what the code produces today and are checked against the
synthetic fixtures in `test/fixtures/` by `test/schemas.test.js`. If the
library's output changes, that test fails until the schema and the code agree
again.

## The data sets

| File | Data set | Result key | Kind |
| --- | --- | --- | --- |
| `dashboard.schema.json` | the student (USN, name, programme, semester, section) and their courses | `student`, `courses` | identity |
| `fee-profile.schema.json` | email, mobile, quota, categories, full course name, batch | `fee_profile` | identity, personal data |
| `photo.schema.json` | the portal photo's hash, size and type (never the bytes) | `photo` | identity |
| `academics.schema.json` | attendance and CIE marks, per course | `academics` | academic |
| `academic-history.schema.json` | exam history, SGPA, CGPA, backlogs | `academic_history` | academic |
| `timetable.schema.json` | the section's weekly timetable | `timetable` | section data |
| `coe.schema.json` | the Calendar of Events, with the cohorts it covers | `coe` | cohort data |
| `result.schema.json` | the combined document a scrape returns | | all of the above |
| `common.schema.json` | shared definitions (`usn`, `plainDate`, `timeOfDay`) | | none |

### Identity, academic and shared data

The split matters to anything that stores what the library returns.

- **Identity** data says who a student is: name, USN, email, mobile, photo,
  the courses they are registered for. A consumer that does not trust a
  client to say who it is should not accept identity data from one.
- **Academic** data is the student's own record: attendance, CIE marks, exam
  history. Both academic schemas are **closed** (`additionalProperties: false`
  on every object) so a consumer can refuse unknown fields, and neither has a
  property that names a student, a course's catalogue details or a USN.
  `test/schemas.test.js` fails if either schema stops being closed or gains an
  identity field.
- **Section and cohort data** (`timetable`, `coe`) is shared: one read serves a
  whole section or cohort. It is not the student's own and not identity, but
  it is stored for other students too, so a consumer should treat it
  differently.

The combined result keeps these under separate keys. A consumer that takes
only a student's academic data validates the `academics` and
`academic_history` values against their own schemas and ignores the rest of
the document.

## Versioning

`schema_version` in `result.schema.json` is the integer `1`. It describes every
schema in this directory as one set, and changes only on a breaking change to
any of them.
