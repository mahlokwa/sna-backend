import express from "express";
import defaultDb from "../db/connection.js";

import { schoolDate, slotTime, bookingViewRange } from '../utils/bookingRules.js';
import { transaction as defaultTransaction, endpoint, fail, changeBooking as defaultChangeBooking } from '../services/bookingService.js';
import { createRateLimit } from '../auth/rateLimit.js';
import { sharedRateLimit, staffAuth, learnerAuth, createAccess } from '../auth/index.js';
export function createBookingsRouter({ rateLimit = createRateLimit, auth = staffAuth, learners = learnerAuth, db = defaultDb, transaction = defaultTransaction, changeBooking = defaultChangeBooking } = {}) {
const router = express.Router();
const access = createAccess(auth, learners);
router.use((req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
router.post('/logout', learners.authenticate, learners.logout);
router.get('/booking-window', (req, res) => res.json({ today: schoolDate(), bookingDate: schoolDate(1) }));

// ========================
// Verify Customer Token
// ========================
router.post("/verify-token", rateLimit({ namespace: 'learner-login-ip', limit: 10, windowMs: 15 * 60000 }), (req, res) => {
  const { token } = req.body;

  if (typeof token !== 'string' || !/^CUST-[A-Z2-9]{8}$/.test(token.trim().toUpperCase())) {
    return res.status(400).json({ message: "Token is required" });
  }

  const sql = `
    SELECT 
      c.customerId,
      c.booking_token,
      c.fullName,
      c.phoneNumber,
      c.email,
      c.package_type,
      c.packagePrice,
      c.drivingLessonsPrice,
      c.learnersFee,
      c.totalLessons,
      c.pricePerLesson,
      c.lessonsUsed,
      COALESCE(SUM(p.amountPaid), 0) AS totalPaid,
      COALESCE(SUM(p.amountTowardLessons), 0) AS totalTowardLessons,
      COALESCE(SUM(p.amountTowardLearners), 0) AS totalTowardLearners
    FROM customers c
    LEFT JOIN payments p ON c.customerId = p.customerId
    WHERE c.booking_token = ? AND COALESCE(c.archived, 0) = 0
    GROUP BY c.customerId
  `;

  db.query(sql, [token.trim().toUpperCase()], async (err, results) => {
    if (err) {
      console.error("Database error:", err);
      return res.status(500).json({ 
        message: "Error verifying token", 
        error: err.message 
      });
    }

    if (results.length === 0) {
      return res.status(404).json({ 
        message: "Invalid token. Please check and try again." 
      });
    }

    const customer = results[0];

    // Calculate correctly
    const balanceOwing = parseFloat(customer.packagePrice) - parseFloat(customer.totalPaid);
    const lessonsUnlocked = Math.min(customer.totalLessons, Math.floor(customer.totalTowardLessons / customer.pricePerLesson));
    const lessonsRemaining = Math.max(0, lessonsUnlocked - customer.lessonsUsed);

    let sessionToken;
    try { sessionToken = await learners.issue(customer.customerId); }
    catch { return res.status(503).json({ message: 'Unable to create session.' }); }
    res.json({
      message: "Token verified successfully",
      token: sessionToken,
      customer: {
        customerId: customer.customerId,
        fullName: customer.fullName,
        phoneNumber: customer.phoneNumber,
        email: customer.email,
        packageType: customer.package_type,
        packagePrice: parseFloat(customer.packagePrice),
        totalLessons: customer.totalLessons,
        pricePerLesson: parseFloat(customer.pricePerLesson),
        totalPaid: parseFloat(customer.totalPaid),
        totalTowardLessons: parseFloat(customer.totalTowardLessons),
        totalTowardLearners: parseFloat(customer.totalTowardLearners),
        balanceOwing: balanceOwing > 0 ? balanceOwing : 0,  // Never negative
        lessonsUnlocked: lessonsUnlocked,
        lessonsUsed: customer.lessonsUsed,
        lessonsRemaining: lessonsRemaining
      }
    });
  });
});

// ========================
// Create Booking
// ========================
router.post('/create', access.authenticate, access.learnerOnly, access.customer(req => req.body.customerId ?? req.learner.customerId), endpoint(async (req, res) => {
  const { bookingDate, bookingTime, truckId } = req.body;
  const customerId = req.learner.customerId;
  const time = slotTime(bookingTime);
  if (!customerId || !truckId || !time) fail(400, 'Select a valid learner, vehicle and lesson time.');
  if (bookingDate !== schoolDate(1)) fail(400, 'Only tomorrow is open for new bookings.');
  const bookingId = await transaction(async connection => {
    // Serialize bookings and switch changes for the assigned instructor.
    const [vehicles] = await connection.query('SELECT instructor_id FROM trucks WHERE id = ?', [truckId]);
    if (!vehicles[0]?.instructor_id) fail(409, 'Vehicle has no instructor.');
    const instructorId = vehicles[0].instructor_id;
    const [staff] = await connection.query('SELECT is_active, booking_enabled FROM staff WHERE staffId = ? FOR UPDATE', [instructorId]);
    if (!staff[0]?.is_active || !staff[0]?.booking_enabled) fail(409, 'Instructor is unavailable.');
    const [closed] = await connection.query('SELECT enabled FROM instructor_slot_availability WHERE instructor_id = ? AND lesson_date = ? AND start_time = ? FOR UPDATE', [instructorId, bookingDate, time.start]);
    if (closed[0] && !closed[0].enabled) fail(409, 'This lesson slot is closed. Choose another time.');
    const [trucks] = await connection.query('SELECT * FROM trucks WHERE id = ? FOR UPDATE', [truckId]);
    if (!trucks[0]?.is_active || Number(trucks[0].instructor_id) !== Number(instructorId)) fail(409, 'Vehicle is unavailable. Refresh and try again.');
    const [customers] = await connection.query('SELECT * FROM customers WHERE customerId = ? FOR UPDATE', [customerId]);
    const customer = customers[0];
    if (!customer || customer.archived) fail(404, 'Active learner not found.');
    const [paid] = await connection.query('SELECT COALESCE(SUM(amountTowardLessons), 0) AS total FROM payments WHERE customerId = ?', [customerId]);
    if (!(Number(customer.pricePerLesson) > 0) || Math.min(customer.totalLessons, Math.floor(paid[0].total / customer.pricePerLesson)) <= customer.lessonsUsed) fail(403, 'No lessons remaining.');
    const [existing] = await connection.query(`SELECT bookingId FROM bookings WHERE lessonDate = ? AND status NOT IN ('cancelled', 'rejected') AND (customerId = ? OR ((truck_id = ? OR instructorId = ?) AND startTime < ? AND endTime > ?)) FOR UPDATE`, [bookingDate, customerId, truckId, instructorId, time.end, time.start]);
    if (existing.length) fail(409, 'You already have a booking that day, or this slot is no longer available.');
    const [result] = await connection.query("INSERT INTO bookings (customerId, lessonDate, startTime, endTime, status, truck_id, instructorId) VALUES (?, ?, ?, ?, 'booked', ?, ?)", [customerId, bookingDate, time.start, time.end, truckId, instructorId]);
    await connection.query('UPDATE customers SET lessonsUsed = lessonsUsed + 1 WHERE customerId = ?', [customerId]);
    return result.insertId;
  });
  res.status(201).json({ message: 'Booking requested', bookingId, status: 'booked' });
}));

// ========================
// Get Day Availability + Customer Booking Check
// ========================
router.get('/day-availability', access.authenticate, access.learnerOnly, access.customer(req => req.query.customerId ?? req.learner.customerId), endpoint(async (req, res) => {
  const { lessonDate } = req.query;
  const customerId = req.learner.customerId;
  const slotAvailability = {};
  const open = lessonDate === schoolDate(1);
  const [trucks] = await db.promise().query(`SELECT t.id, t.instructor_id FROM trucks t JOIN staff s ON s.staffId = t.instructor_id WHERE t.is_active = 1 AND s.is_active = 1 AND s.booking_enabled = 1`);
  const [bookings] = await db.promise().query("SELECT customerId, truck_id, instructorId, startTime, endTime FROM bookings WHERE lessonDate = ? AND status NOT IN ('cancelled', 'rejected')", [lessonDate || '']);
  const [closed] = await db.promise().query('SELECT instructor_id, start_time FROM instructor_slot_availability WHERE lesson_date = ? AND enabled = 0', [lessonDate || '']);
  for (let minutes = 420; minutes <= 1020; minutes += 30) {
    const start = `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}:00`;
    const end = `${String(Math.floor((minutes + 30) / 60)).padStart(2, '0')}:${String((minutes + 30) % 60).padStart(2, '0')}:00`;
    slotAvailability[start.slice(0, 5)] = open && trucks.some(t => !closed.some(c => Number(c.instructor_id) === Number(t.instructor_id) && c.start_time === start) && !bookings.some(b => (b.truck_id === t.id || b.instructorId === t.instructor_id) && b.startTime < end && b.endTime > start));
  }
  res.json({ slotAvailability, customerHasBooking: bookings.some(b => Number(b.customerId) === Number(customerId)) });
}));
router.get('/available-trucks', endpoint(async (req, res) => {
  const { lessonDate, startTime } = req.query;
  if (lessonDate !== schoolDate(1)) return res.json([]);
  if (!/^(0[7-9]|1[0-7]):(00|30)$/.test(startTime || '') || startTime > '17:00') fail(400, 'Invalid time');
  const [rows] = await db.promise().query(`SELECT t.id AS truckId, t.number_plate,
    NOT EXISTS (SELECT 1 FROM instructor_slot_availability a WHERE a.instructor_id = t.instructor_id AND a.lesson_date = ? AND a.start_time = ? AND a.enabled = 0) AND NOT EXISTS (SELECT 1 FROM bookings b WHERE b.lessonDate = ? AND b.status NOT IN ('cancelled', 'rejected') AND (b.truck_id = t.id OR b.instructorId = t.instructor_id) AND b.startTime < ADDTIME(?, '00:30:00') AND b.endTime > ?) AS isAvailable
    FROM trucks t JOIN staff s ON s.staffId = t.instructor_id WHERE t.is_active = 1 AND s.is_active = 1 AND s.booking_enabled = 1`, [lessonDate, startTime, lessonDate, startTime, startTime]);
  res.json(rows);
}));

// ========================
// Get All Bookings (for staff)
// ========================
router.get("/all", auth.authenticate, auth.roles('employer'), (req, res) => {
  const sql = `
    SELECT 
      b.bookingId,
      b.customerId,
      b.lessonDate,
      b.startTime,
      b.endTime,
      b.status,
      b.instructorId,
      b.createdAt,
      c.fullName as customerName,
      c.phoneNumber as customerPhone,
      c.email as customerEmail,
      s.fullName as instructorName,
      s.phoneNumber as instructorPhone
    FROM bookings b
    JOIN customers c ON b.customerId = c.customerId
    LEFT JOIN staff s ON b.instructorId = s.staffId
    ORDER BY b.lessonDate DESC, b.startTime DESC
    LIMIT 100
  `;

  db.query(sql, (err, results) => {
    if (err) {
      console.error("Database error:", err);
      return res.status(500).json({ 
        message: "Error fetching bookings", 
        error: err.message 
      });
    }

    res.json(results);
  });
});

// ========================
// Get Available Instructors (for staff)
// ========================
router.get("/instructors", auth.authenticate, auth.roles('employer'), (req, res) => {
  const sql = `SELECT staffId, fullName, phoneNumber FROM staff ORDER BY fullName`;

  db.query(sql, (err, results) => {
    if (err) {
      console.error("Database error:", err);
      return res.status(500).json({ 
        message: "Error fetching instructors", 
        error: err.message 
      });
    }

    res.json(results);
  });
});

// ========================
// Update Booking Status & Assign Instructor (for staff)
// ========================
router.put('/update-status/:bookingId', auth.authenticate, auth.roles('employer'), endpoint(async (req, res) => {
  const status = req.body.status === 'confirmed' ? 'accepted' : req.body.status;
  res.json(await changeBooking(req.params.bookingId, status, { assignedInstructorId: req.body.instructorId }));
}));

// ========================
// Get Customer's Bookings
// ========================
router.get("/customer/:customerId", access.authenticate, access.customer(req => req.params.customerId), (req, res) => {
  const { customerId } = req.params;

  const sql = `
    SELECT 
      b.*,
      s.fullName as instructorName,
      s.phoneNumber as instructorPhone
    FROM bookings b
    LEFT JOIN staff s ON b.instructorId = s.staffId
    WHERE b.customerId = ?
    ORDER BY b.lessonDate DESC, b.startTime DESC
  `;

  db.query(sql, [customerId], (err, results) => {
    if (err) {
      console.error("Database error:", err);
      return res.status(500).json({ 
        message: "Error fetching bookings", 
        error: err.message 
      });
    }

    res.json(results);
  });
});

// ========================
// Cancel Booking (for customers)
// ========================
router.put('/cancel/:bookingId', access.authenticate, access.learnerOnly, access.customer(req => req.body.customerId ?? req.learner.customerId), endpoint(async (req, res) => {
  res.json(await changeBooking(req.params.bookingId, 'cancelled', { customerId: req.learner.customerId }));
}));
for (const [action, status] of [['accept', 'accepted'], ['reject', 'rejected']]) {
  router.put(`/${action}/:bookingId`, auth.authenticate, auth.roles('instructor'), endpoint(async (req, res) => {
    if (req.body.instructorId !== undefined && Number(req.body.instructorId) !== Number(req.staff.staffId)) fail(403, 'You can only act as yourself.');
    res.json(await changeBooking(req.params.bookingId, status, { instructorId: req.staff.staffId }));
  }));
}



// ========================
// Get Available Bookings (for the assigned instructor)
// ========================
router.get("/available", auth.authenticate, auth.roles('instructor'), auth.own(req => req.query.instructorId), (req, res) => {
  const { instructorId } = req.query;

  if (!instructorId) {
    return res.status(400).json({ message: "instructorId is required" });
  }

  const sql = `
    SELECT 
      b.bookingId,
      b.customerId,
      b.lessonDate,
      b.startTime,
      b.endTime,
      b.createdAt,
      c.fullName as customerName,
      c.phoneNumber as customerPhone,
      TIMESTAMPDIFF(HOUR, b.createdAt, NOW()) as hoursAgo
    FROM bookings b
    JOIN customers c ON b.customerId = c.customerId
    WHERE b.status = 'booked' AND b.instructorId = ? AND b.lessonDate = ?
    ORDER BY b.lessonDate ASC, b.startTime ASC
  `;

  db.query(sql, [instructorId, schoolDate()], (err, results) => {
    if (err) {
      return res.status(500).json({ message: "Database error" });
    }

    res.json(results);
  });
});

// ========================
// Get Instructor's Confirmed Bookings
// ========================
router.get("/instructor/:instructorId", auth.authenticate, auth.roles('instructor'), auth.own(req => req.params.instructorId), (req, res) => {
  const { instructorId } = req.params;

  const range = bookingViewRange(req.query.view || 'today');
  if (!range) return res.status(400).json({ message: 'Choose Today, Upcoming, Past or Archive.' });
  const conditions = ['b.instructorId = ?'];
  const values = [instructorId];
  for (const [key, operator] of [['from', '>='], ['through', '<='], ['before', '<']]) {
    if (range[key]) { conditions.push(`b.lessonDate ${operator} ?`); values.push(range[key]); }
  }
  db.query(`SELECT b.*, c.fullName as customerName, c.phoneNumber as customerPhone, c.email as customerEmail
    FROM bookings b JOIN customers c ON b.customerId = c.customerId
    WHERE ${conditions.join(' AND ')} ORDER BY b.lessonDate ${req.query.view === 'upcoming' ? 'ASC' : 'DESC'}, b.startTime ASC`, values, (err, results) => {
    if (err) return res.status(500).json({ message: 'Database error' });
    res.json(results);
  });
});

// ========================
// Get Instructor's Payments (payments they recorded)
// ========================
router.get("/instructor-payments/:staffId", auth.authenticate, auth.roles('instructor'), auth.own(req => req.params.staffId), (req, res) => {
  const { staffId } = req.params;

  const sql = `
    SELECT 
      p.*,
      c.fullName as customerName,
      c.phoneNumber as customerPhone
    FROM payments p
    JOIN customers c ON p.customerId = c.customerId
    JOIN staff s ON p.recordedBy = s.fullName
    WHERE s.staffId = ?
    ORDER BY p.paymentDate DESC
    LIMIT 50
  `;

  db.query(sql, [staffId], (err, results) => {
    if (err) {
      return res.status(500).json({ message: "Database error" });
    }

    res.json(results);
  });
});

// ========================
// Instructor Cancel Their Own Booking
// ========================
router.put('/instructor-cancel/:bookingId', auth.authenticate, auth.roles('instructor'), endpoint(async (req, res) => {
  if (req.body.instructorId !== undefined && Number(req.body.instructorId) !== Number(req.staff.staffId)) fail(403, 'You can only act as yourself.');
  res.json(await changeBooking(req.params.bookingId, 'cancelled', { instructorId: req.staff.staffId }));
}));
router.get('/balance/:customerId', access.authenticate, access.customer(req => req.params.customerId), endpoint(async (req, res) => {
  const [rows] = await db.promise().query(`SELECT c.totalLessons, c.lessonsUsed, c.packagePrice, c.pricePerLesson, COALESCE(SUM(p.amountPaid), 0) totalPaid, COALESCE(SUM(p.amountTowardLessons), 0) totalTowardLessons FROM customers c LEFT JOIN payments p ON p.customerId = c.customerId WHERE c.customerId = ? GROUP BY c.customerId`, [req.params.customerId]);
  if (!rows[0]) fail(404, 'Learner not found');
  const c = rows[0];
  res.json({ lessonsUsed: c.lessonsUsed, lessonsRemaining: Math.max(0, Math.min(c.totalLessons, Math.floor(c.totalTowardLessons / c.pricePerLesson)) - c.lessonsUsed), balanceOwing: Math.max(0, c.packagePrice - c.totalPaid) });
}));

return router;
}
export default createBookingsRouter({ rateLimit: sharedRateLimit });