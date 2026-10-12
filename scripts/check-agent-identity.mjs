#!/usr/bin/env node
/**
 * Batch 6 item 8 — READ-ONLY pre-deploy check.
 * After this deploy an agent session is refused when the token's candidateId does not match the
 * agent's credential AND workforce identity. This lists agents whose credential and workforce rows
 * disagree today, so HR can fix them (or reset the password) BEFORE they get logged out.
 * Usage: node scripts/check-agent-identity.mjs   (needs DATABASE_URL). Writes nothing.
 */
import mysql from "mysql2/promise";
import * as dotenv from "dotenv";
dotenv.config();
if (!process.env.DATABASE_URL) { console.error("DATABASE_URL is not set"); process.exit(1); }
const conn = await mysql.createConnection({ uri: process.env.DATABASE_URL });
const [rows] = await conn.query(`
  SELECT c.traineeCode, c.candidateId AS credentialCandidateId, w.candidateId AS workforceCandidateId, w.agentStatus
    FROM agent_credentials c
    JOIN workforce_agents w ON w.traineeCode = c.traineeCode
   WHERE w.candidateId <> c.candidateId
   ORDER BY c.traineeCode`);
if (!rows.length) console.log("OK — every credential matches its workforce identity.");
else { console.table(rows); console.log(`${rows.length} agent(s) will be logged out after deploy until fixed. Fix: HR → Reset password for each one (the reset now realigns the credential to the workforce record).`); }
await conn.end();
