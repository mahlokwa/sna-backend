import express from "express";
import defaultDb from "../db/connection.js";

import { staffAuth, learnerAuth, createAccess } from '../auth/index.js';
export function createPaymentsRouter({ db = defaultDb, auth = staffAuth, learners = learnerAuth } = {}) {
const router = express.Router();
const access = createAccess(auth, learners);
const learnerPayment = ({ notes, recordedBy, ...payment }) => payment;
router.use((req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });

// ========================
// Record Payment
// ========================
router.post("/record", auth.authenticate, (req, res) => {
  const {
    customerId,
    packageDescription,
    amountPaid,
    amountTowardLessons,    // ← ADD THIS
    amountTowardLearners,   // ← ADD THIS
    amountOwing,
    notes,
  } = req.body;

  const recordedBy = req.staff.fullName;
  const amounts = [amountPaid, amountTowardLessons ?? 0, amountTowardLearners ?? 0].map(Number);
  if (amounts.some(value => !Number.isFinite(value) || value < 0) || amounts[0] <= 0 || Math.round(amounts[0] * 100) !== Math.round(amounts[1] * 100) + Math.round(amounts[2] * 100)) return res.status(400).json({ message: 'Payment must be positive and allocations must equal the amount paid.' });

  // Validation
  if (!customerId || !packageDescription || !amountPaid || !recordedBy) {
    return res.status(400).json({ 
      message: "Missing required fields: customerId, packageDescription, amountPaid, recordedBy" 
    });
  }

  const sql = `
    INSERT INTO payments 
    (customerId, packageDescription, amountPaid, amountTowardLessons, amountTowardLearners, amountOwing, notes, recordedBy, paymentDate)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, NOW())
  `;  // ← ADDED amountTowardLessons and amountTowardLearners

  db.query(
    sql,
    [
      customerId,
      packageDescription,
      parseFloat(amountPaid),
      parseFloat(amountTowardLessons) || 0,    // ← ADD THIS
      parseFloat(amountTowardLearners) || 0,   // ← ADD THIS
      parseFloat(amountOwing) || 0,
      notes || null,
      recordedBy
    ],
    (err, result) => {
      if (err) {
        console.error("Database error:", err);
        return res.status(500).json({ 
          message: "Error recording payment", 
          error: err.message 
        });
      }

      res.status(201).json({
        message: "Payment recorded successfully",
        paymentId: result.insertId
      });
    }
  );
});

// ========================
// Get Recent Payments
// ========================
router.get("/recent", auth.authenticate, (req, res) => {
  const sql = `
    SELECT 
      p.paymentId,
      p.packageDescription,
      p.amountPaid,
      p.amountOwing,
      p.paymentDate,
      p.recordedBy,
      p.notes,
      c.fullName as customerName,
      c.phoneNumber
    FROM payments p
    JOIN customers c ON p.customerId = c.customerId
    ORDER BY p.paymentDate DESC
    LIMIT 10
  `;

  db.query(sql, (err, results) => {
    if (err) {
      console.error("Database error:", err);
      return res.status(500).json({ 
        message: "Error fetching payments", 
        error: err.message 
      });
    }

    res.json(req.learner ? results.map(learnerPayment) : results);
  });
});

// ========================
// Get Payments by Customer
// ========================
router.get("/customer/:customerId", access.authenticate, access.customer(req => req.params.customerId), (req, res) => {
  const { customerId } = req.params;

  const sql = `
    SELECT 
      p.*,
      c.fullName as customerName
    FROM payments p
    JOIN customers c ON p.customerId = c.customerId
    WHERE p.customerId = ?
    ORDER BY p.paymentDate DESC
  `;

  db.query(sql, [customerId], (err, results) => {
    if (err) {
      console.error("Database error:", err);
      return res.status(500).json({ 
        message: "Error fetching customer payments", 
        error: err.message 
      });
    }

    res.json(req.learner ? results.map(learnerPayment) : results);
  });
});

// Get all payments (for employer dashboard)
router.get("/all", auth.authenticate, auth.roles('employer'), (req, res) => {
  const sql = `
    SELECT 
      p.*,
      c.fullName as customerName
    FROM payments p
    JOIN customers c ON p.customerId = c.customerId
    ORDER BY p.paymentDate DESC
    LIMIT 500
  `;

  db.query(sql, (err, results) => {
    if (err) {
      return res.status(500).json({ message: "Database error" });
    }
    res.json(req.learner ? results.map(learnerPayment) : results);
  });
});

// ========================
// Get Payment by ID
// ========================
router.get("/:paymentId", access.authenticate, (req, res) => {
  const { paymentId } = req.params;

  const sql = `
    SELECT 
      p.*,
      c.fullName as customerName,
      c.phoneNumber,
      c.email
    FROM payments p
    JOIN customers c ON p.customerId = c.customerId
    WHERE p.paymentId = ?
  `;

  db.query(sql, [paymentId], (err, results) => {
    if (err) {
      console.error("Database error:", err);
      return res.status(500).json({ 
        message: "Error fetching payment", 
        error: err.message 
      });
    }

    if (results.length === 0) {
      return res.status(404).json({ message: "Payment not found" });
    }

    if (req.learner && Number(results[0].customerId) !== Number(req.learner.customerId)) return res.status(403).json({ message: 'You can only access your own payments.' });
    res.json(req.learner ? learnerPayment(results[0]) : results[0]);
  });
});



return router;
}
export default createPaymentsRouter();