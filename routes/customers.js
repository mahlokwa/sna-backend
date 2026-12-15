import { requireLearnerNameRegistry } from '../services/learnerNameRegistry.js';
import { createHash } from 'node:crypto';
import { createRecoveryQueue } from '../services/recoveryQueue.js';
import express from "express";
import defaultDb from "../db/connection.js";
import { generateCustomerToken } from "../utils/tokenGenerator.js";
import { sendTokenEmail as defaultSendEmail } from '../mailer.js';

import { transaction as defaultTransaction, endpoint, fail } from '../services/bookingService.js';
import { normalizeName } from '../utils/bookingRules.js';
import { sharedRateLimit, staffAuth, learnerAuth, createAccess } from '../auth/index.js';
import { createRateLimit, normalized } from '../auth/rateLimit.js';
export function createCustomersRouter({ rateLimit = createRateLimit, db = defaultDb, transaction = defaultTransaction, sendTokenEmail = defaultSendEmail, auth = staffAuth, learners = learnerAuth, enqueueRecovery = createRecoveryQueue(db.promise()).enqueue } = {}) {
const router = express.Router();
const access = createAccess(auth, learners);
const optionalStaff = (req, res, next) => req.headers.authorization ? auth.authenticate(req, res, next) : next();
const publicCustomer = ({ booking_token, registration_name_key, ...customer }) => customer;
router.use((req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });

// ========================
// CREATE CUSTOMER
// ========================
router.post('/', rateLimit({ namespace: 'registration-ip', limit: 10, windowMs: 15 * 60000 }), optionalStaff, endpoint(async (req, res) => {
  const data = { ...req.body };
  const requestId = data.requestId;
  if (typeof requestId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(requestId)) fail(400, 'A valid registration request ID is required.');
  // Bind retries to their original details AND staff identity, never to a name/contact.
  const canonical = value => Array.isArray(value) ? value.map(canonical) : value && typeof value === 'object'
    ? Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])])) : value;
  const { requestId: ignored, ...details } = data;
  const payloadHash = createHash('sha256').update(JSON.stringify(canonical({ details, staffId: req.staff?.staffId ?? null }))).digest('hex');
  // Public registration cannot mint payment credit or choose its own prices.
  if (!req.staff && data.paymentStatus === 'paid') fail(403, 'A staff member must record payments.');
  if (!['code8', 'code10', 'code14', 'code8_learners', 'code10_learners', 'code14_learners'].includes(data.package_type)) fail(400, 'Select a valid package.');
  const special = Boolean(req.staff) && [2000, 2500].includes(Number(data.packagePrice));
  data.drivingLessonsPrice = special ? 2000 : 3000;
  data.learnersFee = data.package_type.endsWith('_learners') ? 500 : 0;
  data.packagePrice = data.drivingLessonsPrice + data.learnersFee;
  data.totalLessons = 20;
  data.pricePerLesson = data.drivingLessonsPrice / data.totalLessons;
  if (typeof data.fullName !== 'string' || !normalizeName(data.fullName) || !data.phoneNumber) fail(400, 'Name and phone number are required.');
  const nameKey = normalizeName(data.fullName);
  const bookingToken = generateCustomerToken();
  const duplicateMessage = 'A learner with this name is already registered. Use token recovery on the booking sign-in page, or contact the office for help.';
  const result = await transaction(async connection => {
      // INSERT waits for an in-flight transaction with this ID. Rolled-back attempts
      // leave no reservation; committed attempts return the saved original response.
      await connection.query(`INSERT INTO registration_requests (request_id, payload_hash) VALUES (?, ?)
        ON DUPLICATE KEY UPDATE request_id = request_id`, [requestId.toLowerCase(), payloadHash]);
      const [[saved]] = await connection.query('SELECT payload_hash, response_json FROM registration_requests WHERE request_id = ? FOR UPDATE', [requestId.toLowerCase()]);
      if (saved.payload_hash !== payloadHash) fail(409, 'This request ID was already used with different registration details.');
      if (saved.response_json) return { response: typeof saved.response_json === 'string' ? JSON.parse(saved.response_json) : saved.response_json, created: false };
      await requireLearnerNameRegistry(connection);
      // This unique insert serializes competing names across API processes.
      // Reservation, customer, initial payment and request receipt commit together.
      try { await connection.query('INSERT INTO registration_name_registry (normalized_name) VALUES (?)', [nameKey]); }
      catch (error) { if (error.code === 'ER_DUP_ENTRY') fail(409, duplicateMessage); throw error; }
      const [insert] = await connection.query(`INSERT INTO customers (fullName, registration_name_key, phoneNumber, email, address, package_type, packagePrice, drivingLessonsPrice, learnersFee, totalLessons, pricePerLesson, lessonsUsed, emergency_contact_name, emergency_contact_phone, booking_token) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?)`,
        [data.fullName.trim(), nameKey, data.phoneNumber, data.email || null, data.address || null, data.package_type, data.packagePrice, data.drivingLessonsPrice, data.learnersFee, data.totalLessons, data.pricePerLesson, data.emergency_contact_name || null, data.emergency_contact_phone || null, bookingToken]);
      if (data.paymentStatus === 'paid') await connection.query("INSERT INTO payments (customerId, amountPaid, amountTowardLessons, amountTowardLearners, paymentDate, recordedBy) VALUES (?, ?, ?, ?, CURDATE(), 'System - Paid in Full')", [insert.insertId, data.packagePrice, data.drivingLessonsPrice, data.learnersFee]);
      const response = { message: 'Customer added successfully', customerId: insert.insertId, bookingToken };
      await connection.query('UPDATE registration_requests SET customer_id = ?, response_json = ? WHERE request_id = ?', [insert.insertId, JSON.stringify(response), requestId.toLowerCase()]);
      return { response, created: true };
  });
  if (result.created && data.email) sendTokenEmail(data.email, data.fullName, bookingToken).catch(() => console.error('Registration token email failed'));
  res.status(201).json(result.response);
}));
// Recovery sends only to the stored address and never exposes a token in the response.
router.post('/recover-token',
  rateLimit({ namespace: 'recovery-ip', limit: 5, windowMs: 15 * 60000 }),
  rateLimit({ namespace: 'recovery-email', limit: 1, windowMs: 60000, key: req => normalized(req.body?.email) }),
  endpoint(async (req, res) => {
    const email = normalized(req.body?.email);
    if (!email || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) fail(400, 'Enter a valid email address.');
    // Persist before acknowledgement, without looking up the customer.
    try { await enqueueRecovery(email); }
    catch { return res.status(503).json({ message: 'Unable to process recovery. Please try again later.' }); }
    res.status(202).json({ message: 'If this email is registered, recovery instructions will be sent. If you cannot access that email, contact the office.' });
  }));

// ========================
// SEARCH CUSTOMERS BY NAME
// ========================
router.get("/search", auth.authenticate,  (req, res) => {
  const { name } = req.query;

  if (!name) {
    return res.status(400).json({ message: "Please provide a name to search" });
  }

  const sql = `
    SELECT 
      customerId,
      fullName,
      phoneNumber,
      email,
      address,
      package_type,
      emergency_contact_name,
      emergency_contact_phone
    FROM customers
    WHERE fullName LIKE ?
    ORDER BY fullName
    LIMIT 20
  `;

  const searchTerm = `%${name}%`;

  db.query(sql, [searchTerm], (err, results) => {
    if (err) {
      console.error("Database error:", err);
      return res.status(500).json({ 
        message: "Error searching customers", 
        error: err.message 
      });
    }

    res.json(results.map(publicCustomer));
  });
});
// Get all customers (for employer dashboard)
router.get("/all", auth.authenticate, auth.roles('employer'),  (req, res) => {
  const sql = `
    SELECT 
      c.customerId,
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
      c.archived,
      EXISTS(SELECT 1 FROM customers other WHERE other.registration_name_key = c.registration_name_key AND other.customerId <> c.customerId) AS matchingNameReview,
      COALESCE(SUM(p.amountPaid), 0) AS totalPaid,
      COALESCE(SUM(p.amountTowardLessons), 0) AS totalTowardLessons,
      COALESCE(SUM(p.amountTowardLearners), 0) AS totalTowardLearners
    FROM customers c
    LEFT JOIN payments p ON c.customerId = p.customerId
    GROUP BY c.customerId
    ORDER BY c.fullName ASC
  `;

  db.query(sql, (err, results) => {
    if (err) {
      return res.status(500).json({ message: "Database error" });
    }
    res.json(results.map(publicCustomer));
  });
});

// Archive customer
router.put("/archive/:customerId", auth.authenticate, auth.roles('employer'),  (req, res) => {
  const { customerId } = req.params;

  const sql = `UPDATE customers SET archived = 1 WHERE customerId = ?`;

  db.query(sql, [customerId], (err, result) => {
    if (err) {
      return res.status(500).json({ message: "Database error" });
    }

    if (result.affectedRows === 0) {
      return res.status(404).json({ message: "Customer not found" });
    }

    res.json({ message: "Customer archived successfully" });
  });
});

// Delete customer. Names remain permanently reserved in registration_name_registry.
// Do not delete a reservation here, including when the last matching customer is removed.
router.delete("/delete/:customerId", auth.authenticate, auth.roles('employer'),  (req, res) => {
  const { customerId } = req.params;

  db.getConnection((err, connection) => {
    if (err) return res.status(500).json({ message: "Database error" });

    connection.beginTransaction((err) => {
      if (err) {
        connection.release();
        return res.status(500).json({ message: "Database error" });
      }

      connection.query("DELETE FROM payments WHERE customerId = ?", [customerId], (err1) => {
        if (err1) {
          return connection.rollback(() => {
            connection.release();
            res.status(500).json({ message: "Error deleting payments" });
          });
        }

        connection.query("DELETE FROM bookings WHERE customerId = ?", [customerId], (err2) => {
          if (err2) {
            return connection.rollback(() => {
              connection.release();
              res.status(500).json({ message: "Error deleting bookings" });
            });
          }

          connection.query("DELETE FROM customers WHERE customerId = ?", [customerId], (err3, result) => {
            if (err3) {
              return connection.rollback(() => {
                connection.release();
                res.status(500).json({ message: "Error deleting customer" });
              });
            }

            if (result.affectedRows === 0) {
              return connection.rollback(() => {
                connection.release();
                res.status(404).json({ message: "Customer not found" });
              });
            }

            connection.commit((commitErr) => {
              if (commitErr) {
                return connection.rollback(() => {
                  connection.release();
                  res.status(500).json({ message: "Error committing transaction" });
                });
              }

              connection.release();
              res.json({ message: "Customer and all related data deleted successfully" });
            });
          });
        });
      });
    });
  });
});
// ========================
// GET ALL CUSTOMERS
// ========================
router.get("/", auth.authenticate, auth.roles('employer'),  (req, res) => {
  const sql = `
    SELECT * FROM customers
    ORDER BY fullName
  `;

  db.query(sql, (err, results) => {
    if (err) {
      console.error("Database error:", err);
      return res.status(500).json({ 
        message: "Error fetching customers", 
        error: err.message 
      });
    }

    res.json(results.map(publicCustomer));
  });
});


// ========================
// GET CUSTOMER BY ID
// ========================
router.get("/:customerId", access.authenticate, access.customer(req => req.params.customerId), (req, res) => {
  const { customerId } = req.params;

  const sql = `SELECT * FROM customers WHERE customerId = ?`;

  db.query(sql, [customerId], (err, results) => {
    if (err) {
      console.error("Database error:", err);
      return res.status(500).json({ 
        message: "Error fetching customer", 
        error: err.message 
      });
    }

    if (results.length === 0) {
      return res.status(404).json({ message: "Customer not found" });
    }

    res.json(publicCustomer(results[0]));
  });
});


return router;
}
export default createCustomersRouter({ rateLimit: sharedRateLimit });