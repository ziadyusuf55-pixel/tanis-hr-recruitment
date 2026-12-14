# Batch 70 — overtime decided by anyone with the Requests page, plus nine audit fixes

Base: `main` whose latest commit is "Batch 69: CTO re-audit fixes (export, team match, rehire note, atomic approvals)".
If the latest commit on `main` has any other title, STOP and report.

## Apply
1. Unzip over the repo root. Replaces 13 files, adds 2:
   - replaced: `server/routers.ts`, `server/_core/index.ts`, `shared/procedureRoles.generated.ts`,
     `client/src/components/OvertimeRequestsPanel.tsx`, `client/src/pages/AgentPortal.tsx`,
     `client/src/pages/ChangePasswordPage.tsx`, `client/src/pages/LeaveManagement.tsx`,
     `client/src/pages/TimeTrackingAdmin.tsx`, `server/accessMatrix.test.ts`, `server/batch63.test.ts`,
     `server/batch67.test.ts`, `server/batch69.test.ts`, `server/roleMatrix.test.ts`
   - added: `server/batch70.test.ts`, `BATCH70_APPLY.md`
2. Delete `BATCH69_APPLY.md` and `server/batch68.test.ts` (it tested the team matching this batch removes).
3. Do not edit the supplied files. There is NO database change in this batch.
4. If TypeScript or a test complains, STOP and report the exact text. Do NOT regenerate
   `shared/procedureRoles.generated.ts` — it is supplied and must already match.

## What changes (owner decision 14 Dec 2026)
"Should be anyone approving it as long as he has access to the Requests page."
- `overtimeRequests.decide` is open to every role that reads the list (HR, Manager, Ops Manager, Team Lead,
  Finance; owner and system admin as before), and additionally requires that the login may open `/requests`
  (`canDecideOvertime`). It is for any employee — the team matching of Batches 67–69 (`overtimeTeamOf`, the
  team-leader list e-mail) is removed. Nobody decides their own request.
- The list shows every request to everyone who may read it and marks the reader's own. The number on the Requests
  menu counts waiting requests for a login that can decide, minus its own.
- Wording on the staff panel and the portal follows.
- Unchanged: overtime = working on a day off; an approval changes the operation plan and never payroll; refusing
  and withdrawing need a reason; cancel / decide are still locked against each other.

## Add-ons from the whole-Hub audit of 14 Dec 2026 (main `e19d362`)
- **F11 (owner decision: allow, with a warning).** Approved leave and approved overtime may exist for the same
  person and day. The employee may ask for overtime on a leave day (told about the leave). Whoever approves the
  second one gets a warning that stays on screen: on `overtimeRequests.decide`, `leave.decide`,
  `employees.decideMyLeave`, `employees.decideLeave` and the Requests-page leave decision. Nothing is changed in
  leave balance, the operation plan or payroll by the warning.
- **F06.** `candidates.bulkImport` with a client column needs the candidate-assignment role (HR, Manager, owner,
  admin) and an existing, active client; otherwise the whole file is refused. A file without the column imports
  as before.
- **F12 / F28.** `timeTracking.timeExport` refuses more than 366 days and a backwards range (it used to stop
  quietly after 400 days); an unreachable database is an error, not an empty file. The page shows the reason.
- **F27.** Every time-tracking date input must be a real calendar day (`DAY_KEY`), not only date-shaped.
- **F26.** `payrollV2.uploadPayrollV2` refuses a month that is not 01–12.
- **F34.** Change-password hint says 8 characters (the rule that was already enforced).
- **F36.** `/healthz` and `/api/healthz` answer `{ ok: false }` on failure; the reason goes to the server log.
- Not in this batch (owner has not chosen): F25, the forgotten-shift grace period — left exactly as it was.

## Rules that must survive
- Everything under "Rules that must survive" in Batches 30–69, except the Batch 63 / 67 rule that only the team
  lead decides overtime, which this batch replaces by the owner's decision.
- Nobody decides their own overtime request. No overtime-request code reads or writes a salary table.
- A leave/overtime overlap is never refused and never silent; the warning never edits a record.

## Verify
`pnpm install && pnpm check && pnpm test && pnpm build`
- TypeScript: 0 errors. Tests: 0 failed; passed = the Batch 69 count **plus 23** (14 team-matching tests removed,
  37 added); skipped unchanged. Build succeeds.
- `pnpm gen:procedures` must leave `shared/procedurePages.generated.ts` unchanged (it is not in this zip).

## Finish
Commit as "Batch 70: overtime by Requests access + audit fixes (leave/overtime warning, import, export, dates)". Push to branch `batch-70`, never
force-push, report the commit SHA and test totals, then merge into `main`.
