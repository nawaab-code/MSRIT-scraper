const { test } = require('node:test');
const assert = require('node:assert/strict');
const { validateCredentials, SECOND_FACTOR_TYPES } = require('../src/credentials');

const good = { usn: '1ms00xx000', dob: { dd: '1', mm: '2', yyyy: '2000' }, secondFactor: { type: 'father_mobile', value: '1234' } };

test('credentials are normalised: USN upper case, day and month zero padded', () => {
  assert.deepEqual(validateCredentials(good), {
    usn: '1MS00XX000',
    dob: { dd: '01', mm: '02', yyyy: '2000' },
    secondFactor: { type: 'father_mobile', value: '1234' },
  });
  assert.deepEqual(SECOND_FACTOR_TYPES, ['father_mobile', 'mother_mobile', 'abc_id']);
});

test('the caller\'s object is not changed', () => {
  const input = JSON.parse(JSON.stringify(good));
  validateCredentials(input);
  assert.deepEqual(input, good);
});

test('bad credentials are refused with a message that never repeats the value', () => {
  const cases = [
    undefined, null, 'text', {},
    { ...good, usn: 'nonsense-usn' },
    { ...good, usn: 12345 },
    { ...good, dob: undefined },
    { ...good, dob: { dd: '99x', mm: '01', yyyy: '2000' } },
    { ...good, dob: { dd: '01', mm: '01', yyyy: '20' } },
    { ...good, secondFactor: undefined },
    { ...good, secondFactor: { type: 'pet_name', value: '1234' } },
    { ...good, secondFactor: { type: 'abc_id', value: 'secret-value' } },
    { ...good, secondFactor: { type: 'abc_id', value: 1234 } },
  ];
  for (const input of cases) {
    assert.throws(() => validateCredentials(input), (err) => {
      assert.ok(err instanceof TypeError);
      assert.ok(!/nonsense-usn|secret-value|99x/.test(err.message), err.message);
      return true;
    });
  }
});
