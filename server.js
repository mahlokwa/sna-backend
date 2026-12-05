import dns from "dns";
import express from "express";
import cors from "cors";
import customersRoute from "./routes/customers.js";
import staffRoutes from "./routes/staff.js";
import paymentRoutes from "./routes/payments.js"; 
import bookingsRoutes from "./routes/bookings.js";

dns.setDefaultResultOrder("ipv4first");
import db from "./db/connection.js";
import { maintenance } from "./services/maintenance.js";

const app = express();
app.get("/healthz", (req, res) => res.set("Cache-Control", "no-store").json({ ok: true, maintenance: maintenance.status().maintenance }));
app.use(cors());
app.use("/api", maintenance.middleware);
app.use(express.json());

// Routes
app.use("/api/customers", customersRoute);
app.use("/api/staff", staffRoutes);
app.use("/api/payments", paymentRoutes);
app.use("/api/bookings", bookingsRoutes);

const PORT = process.env.PORT || 5000;
const server = app.listen(PORT, "0.0.0.0", () => {
  console.log(`Server running on port ${PORT}`);
});
let stopping = false;
async function shutdown() {
  if (stopping) return;
  stopping = true;
  maintenance.pause();
  console.log('Maintenance drain started');
  // Keep serving 503 until all admitted requests and detached work finish.
  await maintenance.drained();
  await new Promise((resolve, reject) => db.end(error => error ? reject(error) : resolve()));
  await new Promise(resolve => server.close(resolve));
  console.log('Maintenance drain complete; database pool closed');
}
for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => {
  shutdown().catch(() => { console.error('Maintenance drain failed; do not proceed with migration'); process.exitCode = 1; });
});
