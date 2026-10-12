#!/usr/bin/env node
/**
 * Prepare a THROWAWAY MySQL database for the Batch 6 integration tests.
 *   IT_DATABASE_URL=mysql://user:pass@127.0.0.1:3306/tanis_it node scripts/it-setup.mjs
 * Refuses any database whose name does not end in "_it". Drops and recreates it, builds the current
 * schema from drizzle/schema.ts, then records every migration as applied (like production).
 * To test the migrations themselves, build the PRE-change schema instead and run `pnpm db:migrate`
 * on top (see the Batch 6 report).
 */
import { execSync } from "node:child_process";
import mysql from "mysql2/promise";

const url = process.env.IT_DATABASE_URL || process.env.TEST_DATABASE_URL;
if (!url) { console.error("Set IT_DATABASE_URL"); process.exit(1); }
const u = new URL(url);
const dbName = u.pathname.replace(/^\//, "");
if (!/_it$/.test(dbName)) { console.error(`Refusing: database "${dbName}" does not end in _it`); process.exit(1); }
const admin = new URL(url); admin.pathname = "/";
const conn = await mysql.createConnection({ uri: admin.toString() });
await conn.query(`DROP DATABASE IF EXISTS \`${dbName}\``);
await conn.query(`CREATE DATABASE \`${dbName}\``);
await conn.end();
const env = { ...process.env, DATABASE_URL: url };
execSync("npx drizzle-kit push --force", { stdio: "inherit", env });
execSync("node scripts/migrate.mjs --baseline", { stdio: "inherit", env });
console.log(`Ready: ${dbName}. Run: TEST_DATABASE_URL=${url.replace(/:[^:@/]+@/, ":***@")} pnpm vitest run server/integration`);
