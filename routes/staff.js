import { availabilityDates, lessonSlots } from '../utils/bookingRules.js';
import { withTransaction } from '../auth/mysqlStores.js';
import express from "express";
import defaultBcrypt from "bcrypt";
import defaultDb from "../db/connection.js";

import { endpoint, fail } from '../services/bookingService.js';
import { createRateLimit, normalized } from '../auth/rateLimit.js';
import { sharedRateLimit, staffAuth } from '../auth/index.js';
export function createStaffRouter({ rateLimit = createRateLimit, db = defaultDb, bcrypt = defaultBcrypt, auth = staffAuth } = {}) {
const router = express.Router();
router.use((req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
// Login is public; every other staff endpoint requires a verified session.
router.use((req, res, next) => req.method === 'POST' && req.path === '/login' ? next() : auth.authenticate(req, res, next));
router.post('/logout', auth.logout);
router.get('/me', (req, res) => res.json(req.staff));
router.put('/:staffId/booking-enabled', auth.roles('instructor'), auth.own(req => req.params.staffId), endpoint(async (req, res) => {
  if (typeof req.body.enabled !== 'boolean') fail(400, 'Choose ON or OFF.');
  await withTransaction(db.promise(), async connection => {
    const [rows] = await connection.query('SELECT staffId FROM staff WHERE staffId = ? FOR UPDATE', [req.staff.staffId]);
    if (!rows.length) fail(404, 'Instructor not found.');
    await connection.query('UPDATE staff SET booking_enabled = ? WHERE staffId = ?', [req.body.enabled, req.staff.staffId]);
  });
  res.json({ bookingEnabled: req.body.enabled });
}));
router.get('/:staffId/booking-availability', auth.roles('instructor'), auth.own(req => req.params.staffId), endpoint(async (req, res) => {
  const dates = availabilityDates();
  const date = req.query.date || dates[0];
  if (!dates.includes(date)) fail(400, 'Choose one of the next seven dates, starting tomorrow.');
  const [rows] = await db.promise().query('SELECT start_time, enabled FROM instructor_slot_availability WHERE instructor_id = ? AND lesson_date = ?', [req.staff.staffId, date]);
  const [[staff]] = await db.promise().query('SELECT booking_enabled FROM staff WHERE staffId = ?', [req.staff.staffId]);
  res.json({ bookingEnabled: Boolean(staff.booking_enabled), dates, date, slots: lessonSlots().map(time => ({ time, enabled: !rows.some(row => row.start_time.slice(0, 5) === time && !row.enabled) })) });
}));
router.put('/:staffId/booking-availability', auth.roles('instructor'), auth.own(req => req.params.staffId), endpoint(async (req, res) => {
  const { date, time, enabled } = req.body;
  if (!availabilityDates().includes(date) || !lessonSlots().includes(time) || typeof enabled !== 'boolean') fail(400, 'Select a date in the next seven days, a lesson slot, and ON or OFF.');
  await withTransaction(db.promise(), async connection => {
    // Same lock as booking creation: closure and reservation cannot bypass each other.
    await connection.query('SELECT staffId FROM staff WHERE staffId = ? FOR UPDATE', [req.staff.staffId]);
    await connection.query(`INSERT INTO instructor_slot_availability (instructor_id, lesson_date, start_time, enabled) VALUES (?, ?, ?, ?)
      ON DUPLICATE KEY UPDATE enabled = ?`, [req.staff.staffId, date, time, enabled, enabled]);
  });
  res.json({ date, time, enabled });
}));

// ========================
// Staff Registration
// ========================
router.post("/register", auth.roles('employer'), async (req, res) => {
  const { fullName, role, email, phoneNumber, username, password } = req.body;

  if (!['instructor', 'employer'].includes(role) || typeof username !== 'string' || !username.trim() || typeof password !== 'string' || password.length < 10 || !fullName || !email) {
    return res.status(400).json({ message: 'Provide valid staff details and a password of at least 10 characters.' });
  }

  // ✅ Extra validation for employer role
  if (role === 'employer') {
    const checkSql = `SELECT COUNT(*) as count FROM staff WHERE role = 'employer'`;
    
    const employerCheck = await new Promise((resolve, reject) => {
      db.query(checkSql, (err, results) => {
        if (err) reject(err);
        else resolve(results);
      });
    });

    // Optional: Limit to only 2 employers
    if (employerCheck[0].count >= 2) {
      return res.status(403).json({ 
        message: "Maximum number of employers reached. Contact system administrator." 
      });
    }
  }

  // Check if username already exists
  const checkUserSql = `SELECT * FROM staff WHERE username = ?`;
  db.query(checkUserSql, [username], async (err, results) => {
    if (err) {
      return res.status(500).json({ message: "Database error", error: err });
    }

    if (results.length > 0) {
      return res.status(400).json({ message: "Username already exists" });
    }

    // Check if email already exists
    const checkEmailSql = `SELECT * FROM staff WHERE email = ?`;
    db.query(checkEmailSql, [email], async (err, emailResults) => {
      if (err) {
        return res.status(500).json({ message: "Database error", error: err });
      }

      if (emailResults.length > 0) {
        return res.status(400).json({ message: "Email already registered" });
      }

      try {
        // Hash the password
        const saltRounds = 10;
        const passwordHash = await bcrypt.hash(password, saltRounds);

        // Insert new staff member
        const insertSql = `
          INSERT INTO staff (fullName, role, email, phoneNumber, username, passwordHash)
          VALUES (?, ?, ?, ?, ?, ?)
        `;

        db.query(
          insertSql,
          [fullName, role, email, phoneNumber, username, passwordHash],
          (err, result) => {
            if (err) {
              return res.status(500).json({ message: "Registration failed", error: err });
            }

            res.status(201).json({
              message: "Employee registered successfully",
              staffId: result.insertId
            });
          }
        );
      } catch (error) {
        res.status(500).json({ message: "Error hashing password", error });
      }
    });
  });
});

// ========================
// Staff Login
// ========================
router.post("/login", rateLimit({ namespace: 'staff-login-ip', limit: 20, windowMs: 15 * 60000 }), rateLimit({ namespace: 'staff-login-name', limit: 10, windowMs: 15 * 60000, key: req => normalized(req.body?.username) }), (req, res) => {
  const { username, password } = req.body;
  if (typeof username !== 'string' || typeof password !== 'string' || !username || !password) return res.status(400).json({ message: 'Username and password required.' });

  const sql = `SELECT * FROM staff WHERE username = ?`;
  db.query(sql, [username], async (err, results) => {
    if (err) {
      return res.status(500).json({ message: "Database error", error: err });
    }

    if (results.length === 0) {
      return res.status(401).json({ message: "Invalid username or password" });
    }

    const staff = results[0];

    try {
      const match = await bcrypt.compare(password, staff.passwordHash);
      if (!match || !Number(staff.is_active) || !['instructor', 'employer'].includes(staff.role)) {
        return res.status(401).json({ message: "Invalid username or password" });
      }

      // Login successful
      res.json({
        message: "Login successful",
        token: await auth.issue(staff.staffId),
        staffId: staff.staffId,
        fullName: staff.fullName,
        role: staff.role,
        email: staff.email,
        phoneNumber: staff.phoneNumber
      });
    } catch (error) {
      res.status(500).json({ message: "Error verifying password", error });
    }
  });
});

// ========================
// Get all staff members (for employer dashboard)
// ========================
router.get("/all", auth.roles('employer'), (req, res) => {
  const sql = `
    SELECT 
      staffId,
      fullName,
      username,
      phoneNumber,
      email,
      role,
      createdAt
    FROM staff
    ORDER BY createdAt DESC
  `;

  db.query(sql, (err, results) => {
    if (err) {
      return res.status(500).json({ message: "Database error" });
    }
    res.json(results);
  });
});

// ========================
// Update staff role
// ========================
router.put("/update-role/:staffId", auth.roles('employer'), (req, res) => {
  const { staffId } = req.params;
  const { role } = req.body;

  if (!['instructor', 'employer'].includes(role)) {
    return res.status(400).json({ message: "Invalid role" });
  }

  const sql = `UPDATE staff SET role = ? WHERE staffId = ?`;

  db.query(sql, [role, staffId], (err, result) => {
    if (err) {
      return res.status(500).json({ message: "Database error" });
    }

    if (result.affectedRows === 0) {
      return res.status(404).json({ message: "Staff member not found" });
    }

    res.json({ message: "Role updated successfully" });
  });
});

// ========================
// Delete staff member
// ========================
router.delete("/delete/:staffId", auth.roles('employer'), (req, res) => {
  const { staffId } = req.params;

  // Check if staff has any bookings or payments
  const checkSql = `
    SELECT COUNT(*) as count
    FROM bookings
    WHERE instructorId = ?
  `;

  db.query(checkSql, [staffId], (err, results) => {
    if (err) {
      return res.status(500).json({ message: "Database error" });
    }

    if (results[0].count > 0) {
      return res.status(400).json({ 
        message: "Cannot delete staff member with existing bookings" 
      });
    }

    // Delete staff
    const deleteSql = `DELETE FROM staff WHERE staffId = ?`;

    db.query(deleteSql, [staffId], (deleteErr, result) => {
      if (deleteErr) {
        return res.status(500).json({ message: "Database error" });
      }

      if (result.affectedRows === 0) {
        return res.status(404).json({ message: "Staff member not found" });
      }

      res.json({ message: "Staff member deleted successfully" });
    });
  });
});

return router;
}
export default createStaffRouter({ rateLimit: sharedRateLimit });