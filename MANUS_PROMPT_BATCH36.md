# Batch 36 — "My Payslip" on My Profile (owner decision 23 Nov 2026)

Base: `main` with Batch 35 **v2** applied ("Batch 35: attendance and leave fixes"), unchanged from the supplied
archive. If Batch 35 is not on `main`, or was corrected in `server/routers.ts`, STOP and report — this archive
replaces that file whole.
No migration. No production data is changed.

## Apply
1. Unzip this archive over the repo root. It replaces 3 files and adds 2:
   - replaced: `server/routers.ts`, `client/src/pages/MyProfile.tsx`, `shared/procedurePages.generated.ts`
   - added: `server/batch36MyPayslip.test.ts`, `MANUS_PROMPT_BATCH36.md`
2. Delete `MANUS_PROMPT_BATCH35.md`.
3. Do not edit the replaced files. If TypeScript or a test complains, STOP and report the exact text instead of fixing it.

## What changes
- Two new read-only calls, `payrollV2.getMyStaffMonths` and `payrollV2.getMyStaffRecord({ month })`. A staff login
  reads ITS OWN payroll row. The employee is the single `workforce_agents` row whose `openId` equals the login's;
  the request carries no person identifier. No linked record, or two linked records, returns nothing.
  Lookup rules are the same as the agent-portal payslip (by dialer number when there is one, else by staff code).
- My Profile shows a "My Payslip" card: month picker, base, overtime, coaching bonus, deductions, commission,
  manual adjustments, total (`finalPay` from `shared/pay`), and paid / part paid / not paid yet.
- Who enters management pay is unchanged: HR and the owner only (Payroll → Manual Entry).

## Rules that must survive (do not "fix" these back)
- Everything under "Rules that must survive" in Batches 30–35.
- The two calls must never accept an employee id, staff code, dialer number or openId as input.
- Do not widen them to `roleProcedure` or add a management-pay check: every employee may read their own payslip,
  and only their own.

## Verify
`pnpm check && pnpm test && pnpm build`
- TypeScript: 0 errors.
- Tests: 0 failed. The passed count is the Batch 35 count **plus 11** (the new file has 11 tests); skipped is unchanged.
- Build succeeds.

## Read-only production check to include in the report (no writes)
1. Logins linked to more than one employee record:
   `SELECT openId, COUNT(*) c FROM workforce_agents WHERE openId IS NOT NULL GROUP BY openId HAVING c > 1;`
2. Non-agent employees with no linked login (they will see "No payslips yet" until linked) — count only:
   `SELECT COUNT(*) FROM workforce_agents WHERE employeeType <> 'agent' AND openId IS NULL AND agentStatus = 'active';`
Report the results; change nothing.

## Finish
Commit as "Batch 36: My Payslip on My Profile", push to `main` (never force-push), save a checkpoint and STOP.
The owner presses Publish.

## Report back
The commit SHA, the test totals, and the two read-only results.
