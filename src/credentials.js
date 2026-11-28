/**
 * Validation of the credentials a caller passes to `createSession`.
 *
 * Credentials live only in the objects the caller hands over. The library
 * never reads them from the environment or a file, never logs them and never
 * writes them anywhere.
 */
const SECOND_FACTOR_TYPES = ['father_mobile', 'mother_mobile', 'abc_id'];
const USN_PATTERN = /^\d[A-Z]{2}\d{2}[A-Z]+\d+(-T)?$/;

/**
 * @param {{usn: string, dob: {dd: string, mm: string, yyyy: string}, secondFactor: {type: string, value: string}}} credentials
 * @returns {{usn: string, dob: {dd: string, mm: string, yyyy: string}, secondFactor: {type: string, value: string}}} a normalised copy
 * @throws {TypeError} when a field is missing or malformed. The message names the field, never its value.
 */
function validateCredentials(credentials) {
  if (!credentials || typeof credentials !== 'object') throw new TypeError('credentials is required');
  const { usn, dob, secondFactor } = credentials;
  if (typeof usn !== 'string' || !USN_PATTERN.test(usn.trim().toUpperCase())) throw new TypeError('credentials.usn must be a USN such as 1MS00XX000');
  if (!dob || typeof dob !== 'object') throw new TypeError('credentials.dob must be { dd, mm, yyyy }');
  const dd = String(dob.dd ?? '').padStart(2, '0');
  const mm = String(dob.mm ?? '').padStart(2, '0');
  const yyyy = String(dob.yyyy ?? '');
  if (!/^\d{2}$/.test(dd) || !/^\d{2}$/.test(mm) || !/^\d{4}$/.test(yyyy)) throw new TypeError('credentials.dob must be { dd: "01", mm: "01", yyyy: "2000" }');
  if (!secondFactor || typeof secondFactor !== 'object') throw new TypeError('credentials.secondFactor must be { type, value }');
  if (!SECOND_FACTOR_TYPES.includes(secondFactor.type)) throw new TypeError(`credentials.secondFactor.type must be one of ${SECOND_FACTOR_TYPES.join(', ')}`);
  if (typeof secondFactor.value !== 'string' || !/^\d+$/.test(secondFactor.value)) throw new TypeError('credentials.secondFactor.value must be a string of digits');
  return {
    usn: usn.trim().toUpperCase(),
    dob: { dd, mm, yyyy },
    secondFactor: { type: secondFactor.type, value: secondFactor.value },
  };
}

module.exports = { validateCredentials, SECOND_FACTOR_TYPES };
