# Batch 31 (replacement, v2) — management pay privacy on every path + two payroll guards

This replaces the first Batch 31 archive. It already contains the three corrections from your preflight review of
19 Nov, each with a regression test in `server/batch31ManagementPay.test.ts`:
1. Payroll list: a row is classified on its STORED identity; an inferred current holder of the number can only add
   protection (`payrollListRowIsManagement` in `server/db.ts`).
2. Upload: management authorisation is checked again per row INSIDE the upload transaction, after the dialer number
   is resolved to its archived label and owner, and against the row that would be written (`skipManagement`).
3. Upload: every amount is rounded to two decimals once, before the part-paid floor, and those same values are stored.
Discard the earlier isolated copy and preflight this archive from a clean `42a350bf`.

Base: `main` at `42a350bf` (Batch 30). If `main` has moved, STOP and report the new SHA; do not merge by hand.
This closes the three items in `BATCH31_OPEN.md`. No migration. No production data is changed.

## Apply
1. Unzip this archive over the repo root. It replaces 2 files and adds 3:
   - replaced: `server/db.ts`, `server/routers.ts`
   - added: `server/managementPayAudit.ts`, `server/batch31ManagementPay.test.ts`, `MANUS_PROMPT_BATCH31.md`
2. Delete `BATCH31_OPEN.md` and `MANUS_PROMPT_BATCH30.md` (both are finished).
3. Do not edit the replaced files. If TypeScript or a test complains, STOP and report the exact text instead of fixing it.

## What changes (owner decision 18 Nov: management salaries are for HR and the owner only)
"Management" means every employee whose type is not `agent` (team leads included), recognised by owner id, staff
code, or — for older rows — dialer number. One rule, in `server/db.ts` (`isManagementPayrollRow`).
- Reads: `agent.getPayroll` (candidate number), `workforce.getAgentFullProfile`, `employees.profileFull`,
  `clients.getDashboard`, adjustments list, and the audit log (`auditLog.list` blanks pay details, keeps the entry).
- Writes: adjustments add / edit / delete, manual payroll entry, month delete (an admin deletes only the rows an
  admin can see), payroll upload (management rows are skipped and listed as a warning for non-HR/owner uploaders).
- Portal logins: issuing or resetting a portal password for a management employee is HR / owner only.
- Payroll re-upload can no longer lower a PART-paid row below what was already paid; the row is left unchanged
  and listed as a warning. The edit dialog now stores the same two-decimal amounts it checks.
- Permanent delete: adjustments and commission filed under a staff code now count as money history.

## Rules that must survive (do not "fix" these back)
- Everything listed under "Rules that must survive" in Batch 30 still holds.
- `canSeeManagementPay` is `hr` and `owner` only. Admin, finance and manager are NOT included.
- An owned payroll row (`workforceAgentId` set) is judged by its owner, never by who holds the dialer number today.

## Verify
`pnpm check && pnpm test && pnpm build`
- TypeScript: 0 errors.
- Tests: 0 failed. The passed count is the Batch 30 count **plus 26** (the new file has 26 tests); skipped is unchanged.
- Build succeeds.
- The four known `pnpm audit --prod` advisories are NOT part of this batch — report, do not upgrade.

## Finish
Commit as "Batch 31: management pay privacy + payroll guards", push to `main` (never force-push), save a checkpoint
and STOP. The owner presses Publish.

## Report back
The commit SHA and the test totals.
