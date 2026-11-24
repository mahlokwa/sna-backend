import db from '../db/connection.js';
import { applyBookingTransition } from './bookingTransition.js';
export function fail(status, message) { throw Object.assign(new Error(message), { status }); }
export async function transaction(work) {
  const connection = await db.promise().getConnection();
  try {
    await connection.beginTransaction();
    const result = await work(connection);
    await connection.commit();
    return result;
  } catch (error) { await connection.rollback(); throw error; }
  finally { connection.release(); }
}
export const endpoint = work => async (req, res) => {
  try { await work(req, res); }
  catch (error) {
    console.error(error);
    res.status(error.status || 500).json({ message: error.status ? error.message : 'Unable to complete request. Please try again.' });
  }
};
export async function changeBooking(bookingId, status, actor = {}) {
  return transaction(connection => applyBookingTransition(connection, bookingId, status, actor));
}
