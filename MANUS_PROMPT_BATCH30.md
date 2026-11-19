# Batch 30 — audit fixes + owner decisions of 18 Nov 2026

Base: `main` at `e2f6fb44` (Batch 29). If `main` has moved, STOP and report the new SHA; do not merge by hand.

## Apply
1. Unzip this archive over the repo root. It replaces 8 files and adds 4:
   - replaced: `server/db.ts`, `server/routers.ts`, `server/_core/context.ts`, `server/_core/agentAuth.ts`,
     `client/src/pages/Payroll.tsx`, `server/integration/batch7.int.test.ts`,
     `server/integration/batch9.int.test.ts`, `server/integration/batch10.int.test.ts`
   - added: `drizzle/0036_payroll_owner_backfill.sql`, `drizzle/0037_commission_rekey.sql`,
     `server/integration/audit-2026-11-18.int.test.ts`, `MANUS_PROMPT_BATCH30.md`
2. Do not edit the replaced files. If TypeScript complains, STOP and report the error text instead of fixing it.

## Rules that must survive (owner decisions — do not "fix" these back)
- Commission is reference data. NOTHING in the commission router writes to `payroll_records`. Do not re-add
  `writeCommissionToPayroll` calls. Commission is typed on the payroll row; the Payroll page shows an alarm.
- `batchResolveCrdtsForWrite` returns a dialer number (CRDTS), never a trainee code.
- A paid payroll row cannot be edited; a part-paid row cannot be lowered below what was paid.
- Agent portal logins last 24 hours from sign-in and are not renewed. Frozen agents have no portal access.
- Management salaries (payroll rows of non-agent employees) are visible to `hr` and `owner` only.
- `deleteCandidate` refuses a candidate id ≤ 0 unless a single staff code is given.

## Before migrating
Take rollback snapshots of `payroll_records` and `commissions` (row counts must match).

## Migrate
`pnpm db:migrate` — expect exactly two new files to run: `0036_payroll_owner_backfill.sql` and
`0037_commission_rekey.sql`. Report how many rows each UPDATE changed. Neither changes any amount or status.

## Verify
`pnpm check && pnpm test && pnpm build`
- TypeScript: 0 errors.
- Tests: **877 passed, 80 skipped, 0 failed** (the skipped ones are real-database tests).
- Build succeeds.
- `pnpm audit --prod` currently reports 4 advisories (zod, body-parser, follow-redirects, qs). That is
  known and is NOT part of this batch — report it, do not upgrade anything.

## Finish
Commit as "Batch 30: audit fixes + owner decisions (18 Nov)", push to `main` (never force-push), save a
checkpoint and STOP. The owner presses Publish.

## Report back
The commit SHA, the two migration row counts, and the test totals.
