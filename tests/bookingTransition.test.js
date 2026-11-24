import test from 'node:test';
import assert from 'node:assert/strict';
import { applyBookingTransition } from '../services/bookingTransition.js';

function database() {
  const booking = { bookingId: 1, customerId: 2, instructorId: 3, status: 'booked' };
  let refunds = 0;
  const connection = { async query(sql, params) {
    if (sql.startsWith('SELECT')) {
      assert.match(sql, /FOR UPDATE$/);
      return [[{ ...booking }]];
    }
    if (sql.startsWith('UPDATE bookings')) booking.status = params[0];
    if (sql.startsWith('UPDATE customers')) refunds += 1;
    return [{ affectedRows: 1 }];
  } };
  return { connection, booking, get refunds() { return refunds; } };
}
test('rejection returns exactly one lesson and blocks a retry', async () => {
  const db = database();
  await applyBookingTransition(db.connection, 1, 'rejected', { instructorId: 3 });
  assert.equal(db.booking.status, 'rejected');
  assert.equal(db.refunds, 1);
  await assert.rejects(applyBookingTransition(db.connection, 1, 'rejected', { instructorId: 3 }), { status: 409 });
  assert.equal(db.refunds, 1);
});
test('a competing decision cannot change an accepted booking; cancellation refunds it once', async () => {
  const db = database();
  await applyBookingTransition(db.connection, 1, 'accepted', { instructorId: 3 });
  assert.equal(db.refunds, 0);
  await assert.rejects(applyBookingTransition(db.connection, 1, 'rejected', { instructorId: 3 }), { status: 409 });
  await applyBookingTransition(db.connection, 1, 'cancelled', { customerId: 2 });
  await assert.rejects(applyBookingTransition(db.connection, 1, 'cancelled', { customerId: 2 }), { status: 409 });
  assert.equal(db.refunds, 1);
});
test('a different instructor or learner cannot act on a booking', async () => {
  const db = database();
  await assert.rejects(applyBookingTransition(db.connection, 1, 'accepted', { instructorId: 4 }), { status: 403 });
  await assert.rejects(applyBookingTransition(db.connection, 1, 'cancelled', { customerId: 4 }), { status: 403 });
  assert.equal(db.booking.status, 'booked');
  assert.equal(db.refunds, 0);
});
