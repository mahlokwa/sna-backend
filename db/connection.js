import mysql from 'mysql2';
import dotenv from 'dotenv';
import { trackCallbackQueries } from '../services/maintenance.js';
import { databaseOptions } from './options.js';
dotenv.config();
// Lazy connection: no database is contacted when importing routes for isolated tests.
export default trackCallbackQueries(mysql.createPool(databaseOptions(process.env)));
