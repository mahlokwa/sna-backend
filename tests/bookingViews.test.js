import test from 'node:test';
import assert from 'node:assert/strict';
import { availabilityDates, bookingViewRange, lessonSlots } from '../utils/bookingRules.js';
test('South African midnight rolls week choices and archive month/year boundaries', () => {
  const before=new Date('2026-12-31T21:59:59Z'), after=new Date('2026-12-31T22:00:00Z');
  assert.deepEqual(availabilityDates(before),['2027-01-01','2027-01-02','2027-01-03','2027-01-04','2027-01-05','2027-01-06','2027-01-07']);
  assert.equal(availabilityDates(after)[0],'2027-01-02');
  assert.deepEqual(bookingViewRange('past',after),{from:'2027-01-01',before:'2027-01-01'});
  assert.deepEqual(bookingViewRange('archive',after),{before:'2027-01-01'});
  assert.deepEqual(bookingViewRange('archive',before),{before:'2026-12-01'});
  assert.deepEqual(bookingViewRange('today',after),{from:'2027-01-01',through:'2027-01-01'});
  assert.equal(bookingViewRange('invalid',after),undefined);
  assert.equal(bookingViewRange('__proto__',after),undefined);
  assert.equal(lessonSlots().length,21);
});
