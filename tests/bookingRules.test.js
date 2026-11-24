import test from 'node:test';
import assert from 'node:assert/strict';
import { schoolDate, transitionAllowed, returnsLesson, normalizeName, slotTime } from '../utils/bookingRules.js';

test('booking window rolls over at South African midnight, including year boundaries', () => {
  const before = new Date('2026-12-31T21:59:59Z');
  const after = new Date('2026-12-31T22:00:00Z');
  assert.equal(schoolDate(0, before), '2026-12-31');
  assert.equal(schoolDate(1, before), '2027-01-01');
  assert.equal(schoolDate(0, after), '2027-01-01');
  assert.equal(schoolDate(1, after), '2027-01-02');
});
test('accept and reject are independent pending decisions and mutually exclusive', () => {
  assert.ok(transitionAllowed('booked', 'accepted'));
  assert.ok(transitionAllowed('booked', 'rejected'));
  assert.equal(transitionAllowed('accepted', 'rejected'), false);
  assert.equal(transitionAllowed('rejected', 'accepted'), false);
});
test('refund transitions cannot be replayed or applied to completed lessons', () => {
  for (const from of ['rejected', 'cancelled', 'completed']) {
    for (const to of ['cancelled', 'rejected', 'accepted']) assert.equal(transitionAllowed(from, to), false);
  }
  assert.ok(transitionAllowed('accepted', 'cancelled'));
  assert.ok(returnsLesson('rejected'));
  assert.ok(returnsLesson('cancelled'));
  assert.equal(returnsLesson('accepted'), false);
});
test('name normalization catches casing, whitespace and Unicode spelling equivalents', () => {
  assert.equal(normalizeName('  Jane   DOE  '), normalizeName('jane doe'));
  assert.equal(normalizeName('Jose\u0301 Smith'), normalizeName('José Smith'));
});
test('only valid half-hour business slots are accepted', () => {
  assert.deepEqual(slotTime('12:30 PM'), { start: '12:30', end: '13:00' });
  assert.deepEqual(slotTime('05:00 PM'), { start: '17:00', end: '17:30' });
  for (const invalid of ['05:30 PM', '06:30 AM', '12:00 AM', '13:00 PM', '09:15 AM', null]) assert.equal(slotTime(invalid), null);
});
