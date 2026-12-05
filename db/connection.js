import mysql from "mysql2";
import dotenv from "dotenv";
import { trackCallbackQueries } from "../services/maintenance.js";

dotenv.config();

const db = trackCallbackQueries(mysql.createPool({
  host: process.env.DB_HOST,
  socketPath: process.env.DB_SOCKET || undefined,
  user: process.env.DB_USER,
  password: process.env.DB_PASSWORD,
  database: process.env.DB_NAME,
  port: process.env.DB_PORT || 3306
}));

// Test the connection
db.getConnection((err, connection) => {
  if (err) {
    console.error("Error connecting to MySQL:", err);
  } else {
    console.log("Connected to MySQL!");
    connection.release();
  }
});

export default db;

