# Batch 63 — re-audit of 6 Dec (F01–F08), overtime requests, dialer attendance check

Base: `main` whose latest commit is "Batch 62: office support login in Arabic, access fixes".
If the latest commit on `main` has any other title, STOP and report.

## Apply
1. Unzip over the repo root. Replaces 22 files, adds 8:
   - replaced: `drizzle/schema.ts`, `server/routers.ts`, `server/db.ts`, `shared/headcount.ts`,
     `shared/procedurePages.generated.ts`, `client/src/lib/i18n.ts`, `client/src/components/HeadcountCard.tsx`,
     `client/src/components/ManualPayrollEntry.tsx`, `client/src/components/QuantumKpiMonth.tsx`,
     `client/src/pages/AgentPortal.tsx`, `client/src/pages/Dashboard.tsx`, `client/src/pages/LeaveManagement.tsx`,
     `client/src/pages/OTLog.tsx`, `client/src/pages/Payroll.tsx`, `client/src/pages/TimeTrackingAdmin.tsx`,
     `client/src/pages/Requests.tsx`, `client/src/pages/MyProfile.tsx`, `client/src/pages/Operations.tsx`, `client/src/components/DashboardLayout.tsx`,
     `server/batch27ManualPayroll.test.ts`, `server/batch47.test.ts`, `server/batch59.test.ts`
   - added: `shared/realDay.ts`, `shared/dialerCheck.ts`, `client/src/lib/requestColors.ts`, `client/src/components/DialerCheckPanel.tsx`,
     `client/src/components/OvertimeRequestsPanel.tsx`, `drizzle/0048_overtime_requests.sql`,
     `server/batch63.test.ts`, `BATCH63_APPLY.md`
2. Delete `BATCH62_APPLY.md`.
3. Do not edit the supplied files. Do NOT run the SQL file — the owner runs it by hand in Manus.
4. If TypeScript or a test complains, STOP and report the exact text.

## What changes
### Re-audit of 6 Dec 2026
- **F01 carried leave days**: "Reset all balances" (`hr.massSetBalances`) and "Seed balances" (`leave.seedBalances`)
  leave a balance alone when the new figure would break days carried in or out, and return it in `blocked`
  (shown as a sticky warning). Lowering a carry-over is refused when next year already carried those days onward.
- **F02** a staff leave request is checked for overlap against the person's old `STAFF-` code too.
- **F03 manual payroll**: when the month already has a salary row with the employee's dialer number and NO owner,
  nothing is saved; the form asks. "That row is someone else's" resends with `unownedRowIsSomeoneElse` (audited).
  The Hub never merges the rows itself.
- **F04** dashboard rates with nothing to divide by show "—", not 0%.
- **F05** merging an old staff leave balance is refused while a request spans the year end.
- **F06 warnings**: deleting a warning and its KPI deduction is one transaction; a deduction whose warning is gone
  is never counted, and the month's KPI box names it.
- **F07 headcount** is built from employment spells (exits from applied separations, returns from the audit log);
  planned starters are listed as "starting soon — not counted yet".
- **F08** a date that does not exist (31 February) is refused wherever a day is typed.

### Owner decisions 7 Dec 2026
- **Overtime = working on a day off, and it is a request.** Overtime is never extra hours on a working day: the
  employee asks (portal → Requests) to work one of their days off — their own off day (one-week swaps respected)
  or a day their campaign is closed; a working day or a leave day is refused; one live request per day. Only
  their TEAM LEAD approves, refuses, or later withdraws an approval (owner and system admin can as well); HR,
  managers and finance read the list (Requests page and Overtime page). Requests waiting for a login's decision
  are added to the number on the Requests menu item.
- **Approved overtime changes the schedule everywhere**: `loadScheduleOverrideMap` carries each approved day as
  `work:<date>` and `isOffWithOverride` answers "working" for it, so the operation plan (staff: "OT", portal:
  "Overtime"), headcount forecast, attendance, time export and the dialer check all treat it as a working day.
  A pending, refused or withdrawn request changes nothing. The Hub never adds overtime to a salary.
- **Request colours**: every kind of request has its own colour on the Requests page and in the portal
  (overtime green, sick yellow, resignation red, …), always next to the written name.
- **Office support staff** see their details and appraisals on My Profile; the payslip, leave and history boxes are
  not shown to that role. Everyone else keeps the whole page.
- **Dialer check** (Time Tracking → "Dialer check"): paste the dialer's logged-in list; the Hub names who is
  scheduled today and not logged in. Nothing is saved. A team lead gets their own team only.
- **Quantum conduct KPI on Payroll** opens on the calendar month BEFORE the payroll month (violations of month M
  go with payroll M+1, like commission).

## Rules that must survive
- Everything under "Rules that must survive" in Batches 30–62.
- No overtime-request code reads or writes a salary table. `overtimeRequests.decide` stays `roleProcedure("team_lead")`.
- Overtime is a whole day off that is worked. It has no hours, and a working day can never be requested.
- Whether a day is off is asked through `isOffWithOverride` only, so approved overtime is honoured everywhere.
- The dialer check never writes anything.
- A KPI deduction counts only while its warning exists.
- Every typed day goes through `isRealDay`.

## Verify
`pnpm install && pnpm check && pnpm test && pnpm build`
- TypeScript: 0 errors. Tests: 0 failed; passed = the Batch 62 count **plus 42**; skipped unchanged. Build succeeds.
- `pnpm gen:procedures` must leave `shared/procedurePages.generated.ts` as supplied.

## Database (owner runs by hand, before Publish)
One statement: the contents of `drizzle/0048_overtime_requests.sql` (creates one new, empty table).
(If an earlier version of this statement was already run, the table has a `minutes` column that must be removed:
`ALTER TABLE overtime_requests DROP COLUMN minutes;`)
Until it is run the Hub works as before and the overtime boxes say the table is not switched on.

## Finish
Commit as "Batch 63: re-audit fixes, overtime requests, dialer check". Push to branch `batch-63`, never force-push,
report the commit SHA and test totals, then merge into `main`.
