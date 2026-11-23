# Batch 34 (v2) — payroll rules (audit of 23 Nov 2026: A03, A05, A11) — owner decisions of 23 Nov

This is version 2. If you were given an earlier `tanis-batch34.zip`, discard it; do not apply both.

Base: `main` with Batch 33 applied ("Batch 33: server-side page permissions + security fixes"), unchanged from the
supplied archive. If Batch 33 is not on `main`, or was corrected in `server/routers.ts`, `server/db.ts` or
`shared/procedurePages.generated.ts`, STOP and report — this archive replaces those files whole.
No migration. No production data is changed. No table is dropped.

## Apply
1. Unzip this archive over the repo root. It replaces 6 files and adds 2:
   - replaced: `server/routers.ts`, `server/db.ts`, `shared/procedurePages.generated.ts`,
     `client/src/pages/Payroll.tsx`, `client/src/pages/MyProfile.tsx`, `client/src/pages/Advances.tsx`
   - added: `server/batch34PayrollRules.test.ts`, `MANUS_PROMPT_BATCH34.md`
2. Delete `MANUS_PROMPT_BATCH33.md`.
3. Do not edit the replaced files. If TypeScript or a test complains, STOP and report the exact text instead of fixing it.

## What changes
- **A03 — net pay must match its parts** (`payrollV2.updateRecord`). net = base + overtime pay + coaching bonus −
  deductions. If a part changed, or the net itself changed, a supplied net that differs from the formula is REFUSED.
  A net that is left out is calculated. If nothing that feeds the net changed, the stored net is left exactly as it
  is (an uploaded file's own net survives a commission-only edit).
- **A05 — salary advances: "deducted" is a TAG ONLY** (`deductAdvance`, owner decision 23 Nov). Marking an advance
  deducted no longer inserts a payroll adjustment and never changes what anyone is owed or paid. It only sets the
  advance to `deducted` with the chosen month. A pending advance keeps showing as an alarm on the employee's Payroll
  row ("Took salary advance"); the person running payroll makes the deduction by hand, then tags the advance, which
  clears the alarm. No payroll row is required. Tagging a management employee's advance stays HR / owner only. The
  Advances screen says so in the dialog.
- **A11 — trainer salaries are REMOVED** (owner decision 23 Nov). The `trainerSalaries` router is gone, the
  "Trainee Salaries" tab is gone from Payroll, and the "My Salary" card (which only read that table) is gone from
  My Profile. The `trainer_salaries` table, its rows and the schema definition are KEPT. The page map was
  regenerated (`pnpm gen:procedures`) and no longer lists those calls.

## Rules that must survive (do not "fix" these back)
- Everything under "Rules that must survive" in Batches 30–33.
- Net pay: do NOT recalculate a stored net when no net part changed, and do NOT accept a mismatched net "because the
  client sent it".
- Advances: tagging an advance must NEVER write to `payroll_adjustments` or `payroll_records`. Nothing about money
  is applied automatically.
- Do not restore the trainer-salary router or screens. Do not drop the table.

## Verify
`pnpm check && pnpm test && pnpm build`
- TypeScript: 0 errors.
- Tests: 0 failed. The passed count is the Batch 33 count **plus 15** (the new file has 15 tests); skipped is unchanged.
- Build succeeds.

## Read-only production check to include in the report (no writes)
1. Advances by status: `SELECT status, COUNT(*) n, SUM(amountEgp) total FROM agent_advances GROUP BY status;`
2. Deductions the old "deduct" button created automatically (they stay as they are):
   `SELECT id, crdts, month, amount, label FROM payroll_adjustments WHERE label LIKE 'Salary advance #%' ORDER BY month DESC;`
3. `SELECT COUNT(*) FROM trainer_salaries;`
Report the rows; change nothing.

## Finish
Commit as "Batch 34: payroll rules — net pay, advances, trainer salaries", push to `main` (never force-push), save a
checkpoint and STOP. The owner presses Publish.

## Report back
The commit SHA, the test totals, and the three read-only results.
