# Batch 35 (v2) — attendance and leave (audit of 23 Nov 2026: A07, A08, A09, A10, A13, A18)

This is version 2, rebuilt on Batch 34 v2. If you were given an earlier `tanis-batch35.zip`, discard it.

Base: `main` with Batch 34 **v2** applied ("Batch 34: payroll rules — net pay, advances, trainer salaries"), unchanged from
the supplied archive. If Batch 34 is not on `main`, or was corrected in `server/routers.ts` or `server/db.ts`, STOP
and report — this archive replaces those two files whole.
No migration. No production data is changed.

## Apply
1. Unzip this archive over the repo root. It replaces 2 files and adds 3:
   - replaced: `server/routers.ts`, `server/db.ts`
   - added: `server/attendanceDeficit.ts`, `server/batch35AttendanceLeave.test.ts`, `MANUS_PROMPT_BATCH35.md`
2. Delete `MANUS_PROMPT_BATCH34.md`.
3. Do not edit the replaced files. If TypeScript or a test complains, STOP and report the exact text instead of fixing it.

## What changes
- **A13 — absence is counted day by day** (`timeTracking.workedSummary`, owner decision 23 Nov). For each scheduled
  day: unplanned = daily hours − that day's productive hours (never below 0). Work on another day, including today or
  an off day, never cancels a missed day. "Worked hours" still shows all work in the range.
- **A10 — PTO uses the schedule's own calendar.** Paid leave counts as PTO hours only on days the schedule counts as
  working days (campaign weekdays-only rule, one-week off-day swaps, join / last working day). Unpaid leave likewise.
- **A08 — supervisor-managed clock and breaks** (`mgmtAuxClockIn/Out`, `mgmtAuxStartBreak/EndBreak`) now lock the
  employee row and run in one transaction like the agent's own clock; clock-out closes every open break; each action
  writes an audit entry.
- **A18 — leave requests.** `createLeaveRequestRow` locks the employee's workforce row before the overlap check, in
  the caller's transaction or its own, so two simultaneous requests for the same date cannot both be saved.
- **A09 — leave balance seeding.** One rule whether one client or all are seeded: the employee's client policy, else
  the saved global policy, else 21 / 6. Proration uses the employment date (`joinDate`), falling back to the record's
  creation date only when it is unknown. Approval-time defaults (21 / 6 from day one) are NOT changed.
- **A07 — coaching upload.** A file with two rows for the same agent and date is refused with the duplicates listed;
  nothing is saved.

## Rules that must survive (do not "fix" these back)
- Everything under "Rules that must survive" in Batches 30–34.
- Unplanned hours are a SUM OF DAILY GAPS, not `scheduled − worked − PTO` over the whole range.
- The management AUX routes must keep the row lock and must close open breaks on clock-out.

## Verify
`pnpm check && pnpm test && pnpm build`
- TypeScript: 0 errors.
- Tests: 0 failed. The passed count is the Batch 34 count **plus 24** (the new file has 24 tests); skipped is unchanged.
- Build succeeds.

## Read-only production check to include in the report (no writes)
1. Duplicate coaching sessions already stored: `SELECT crdts, sessionDate, COUNT(*) c, SUM(status = 'approved') approved FROM coaching_sessions GROUP BY crdts, sessionDate HAVING c > 1;`
2. Overlapping pending/approved leave for one person: pairs of `leave_requests` rows with the same `traineeCode`,
   status in ('pending','approved') and intersecting `startDate`–`endDate` ranges (list ids only).
3. Open shifts with open breaks older than 20 hours for employees flagged `mustLogAux` (ids only).
Report the rows; change nothing.

## Finish
Commit as "Batch 35: attendance and leave fixes", push to `main` (never force-push), save a checkpoint and STOP.
The owner presses Publish.

## Report back
The commit SHA, the test totals, and the three read-only results.
