/** The portal readers: a logged-in session in, plain data out. */
const { readDashboard, readFeeProfile, readPhoto } = require('./dashboard');
const { readAcademics } = require('./academics');
const { readTimetable } = require('./timetable');
const { readCoeCalendar } = require('./coeCalendar');
const { readAcademicHistory } = require('./academicHistory');

module.exports = { readDashboard, readFeeProfile, readPhoto, readAcademics, readTimetable, readCoeCalendar, readAcademicHistory };
