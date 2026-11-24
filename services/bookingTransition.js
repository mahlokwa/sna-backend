import { transitionAllowed, returnsLesson } from '../utils/bookingRules.js';
function fail(status, message) { throw Object.assign(new Error(message), { status }); }
export async function applyBookingTransition(connection, bookingId, status, actor = {}) {
    const [rows] = await connection.query('SELECT * FROM bookings WHERE bookingId = ? FOR UPDATE', [bookingId]);
    const booking = rows[0];
    if (!booking) fail(404, 'Booking not found');
    if (actor.instructorId && Number(actor.instructorId) !== Number(booking.instructorId)) fail(403, 'This booking belongs to another instructor');
    if (actor.customerId && Number(actor.customerId) !== Number(booking.customerId)) fail(403, 'This booking belongs to another learner');
    if (!transitionAllowed(booking.status, status)) fail(409, `Booking is already ${booking.status}. Refresh your bookings.`);
    if (actor.assignedInstructorId && Number(actor.assignedInstructorId) !== Number(booking.instructorId)) fail(409, 'The instructor must match the instructor assigned to this vehicle.');
    await connection.query('UPDATE bookings SET status = ? WHERE bookingId = ?', [status, bookingId]);
    if (returnsLesson(status)) await connection.query('UPDATE customers SET lessonsUsed = GREATEST(0, lessonsUsed - 1) WHERE customerId = ?', [booking.customerId]);
    return { message: `Booking ${status}${returnsLesson(status) ? '. One lesson returned to the learner' : ''}.`, status };
}
