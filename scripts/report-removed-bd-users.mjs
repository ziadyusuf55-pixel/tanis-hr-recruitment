#!/usr/bin/env node
/**
 * Batch 6 item 7 — READ-ONLY report. Migration 0026 demotes users the old 0017 re-promoted to BD
 * when the audit log proves they had been removed. Removals that happened before the audit log
 * existed cannot be proven; this lists every current BD user with no "set to bd" audit event,
 * for the owner to review by hand. Writes nothing.
 */
import mysql from "mysql2/promise";
import * as dotenv from "dotenv";
dotenv.config();
if (!process.env.DATABASE_URL) { console.error("DATABASE_URL is not set"); process.exit(1); }
const conn = await mysql.createConnection({ uri: process.env.DATABASE_URL });
const [rows] = await conn.query(`
  SELECT u.openId, u.name, u.email, u.lastSignedIn
    FROM users u
   WHERE u.role = 'bd'
     AND NOT EXISTS (
       SELECT 1 FROM audit_log a
        WHERE a.targetType = 'user' AND a.targetId = u.openId AND a.action = 'set_user_role'
          AND REPLACE(a.detail, ' ', '') LIKE '%"to":"bd"%')
   ORDER BY u.lastSignedIn DESC`);
if (!rows.length) console.log("Every BD user has an explicit 'set to bd' audit event.");
else { console.table(rows); console.log(`${rows.length} BD user(s) with no recorded grant — review in Settings → Users.`); }
await conn.end();
