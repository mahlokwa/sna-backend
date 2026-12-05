import { maintenance } from './services/maintenance.js';
import db from './db/connection.js';
import { createRecoveryQueue } from './services/recoveryQueue.js';
import { startRecoveryWorker, installShutdown } from './services/recoveryWorker.js';
import { sendTokenEmail } from './mailer.js';
import { integerOption } from './db/options.js';
import { createHealthRouter } from './routes/health.js';
import dns from "dns";
import express from "express";
import cors from "cors";
import customersRoute from "./routes/customers.js";
import staffRoutes from "./routes/staff.js";
import paymentRoutes from "./routes/payments.js"; 
import bookingsRoutes from "./routes/bookings.js";

dns.setDefaultResultOrder("ipv4first");
const app = express();
app.get("/healthz", (req, res) => res.set("Cache-Control", "no-store").json({ ok: true, maintenance: maintenance.enabled }));
// Set only after verifying the actual trusted proxy topology in staging.
if (process.env.TRUST_PROXY_HOPS) app.set('trust proxy', integerOption(process.env.TRUST_PROXY_HOPS, 0, 'TRUST_PROXY_HOPS', 0, 10));
app.use(cors({ origin: process.env.FRONTEND_ORIGIN || 'http://localhost:3000' }));
app.use(express.json());

app.use('/health', createHealthRouter(db.promise()));

// Block every API method before authentication/session writes. Health stays read-only.
app.use('/api', maintenance.middleware);

// Routes
app.use("/api/customers", customersRoute);
app.use("/api/staff", staffRoutes);
app.use("/api/payments", paymentRoutes);
app.use("/api/bookings", bookingsRoutes);

const PORT = process.env.PORT || 5000;
const server = app.listen(PORT, '0.0.0.0', () => {
  if (process.send) process.send({ port: server.address().port });
  console.log(`Server running on port ${PORT}`);
});
installShutdown(maintenance.startWorker(() => startRecoveryWorker(createRecoveryQueue(db.promise()), sendTokenEmail)), db.promise(), server, maintenance);
