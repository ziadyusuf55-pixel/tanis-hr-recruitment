# Batch 56 — re-audit of 29 Nov 2026: one rule on every route (N01, N03–N08, R29-01, R29-02, C01)

Base: `main` whose latest commit is "Batch 55: teams paid by Manual Entry". If the latest commit on `main` has any
other title, STOP and report. No migration file and no database statement in this batch.

## Apply
1. Unzip over the repo root. Replaces 10 files, adds 2:
   - replaced: `server/routers.ts`, `server/db.ts`, `server/attendanceDeficit.ts`, `server/_core/agentAuth.ts`,
     `server/_core/ownerView.ts`, `shared/leaveCarryOver.ts`, `client/src/pages/ClientFeedback.tsx`,
     `client/src/pages/Dashboard.tsx`, `client/src/pages/LeaveManagement.tsx`, `client/src/pages/MyProfile.tsx`
   - added: `server/batch56.test.ts`, `BATCH56_APPLY.md`
2. Delete `BATCH55_APPLY.md`.
3. Do not edit the supplied files. If TypeScript or a test complains, STOP and report the exact text.

## What changes
- **N01 / C01 — a login linked to two employee records.** The "not your own record" guards used to pass everything
  when a login was linked twice. They now check EVERY linked record: held appraisals (both lists), leave decisions
  (both routes), terminate / resign / warn.
- **R29-01** — the "you have been reassigned" notification is sent only after the change is saved. A refused change
  (CRDTS not allowed, failed save) sends nothing.
- **R29-02** — an owner's view-only session is checked on every request: the viewer must still be the owner. The
  one-time link is checked the same way before it starts a session.
- **N03 — time export.** The CSV now uses the same day rule as the Monthly Hours screen (`exportDayMinutes`):
  unpaid leave is not PTO; all shifts of a day count together; campaign weekdays-only, off-day swaps, join date,
  last working day and "up to yesterday" are honoured. Scheduled / PTO / Unpaid minutes are written once per day,
  on the day's first line. New Status values: `unpaid-leave`. Team-lead export scope (N02) is deliberately unchanged
  (owner decision 27 Nov 2026).
- **N04** — a client's weekly feedback page also shows notes written that week for people no longer on that client's
  agent list, read only.
- **N05 — one leave balance per person.** A staff login with ONE employee record requests leave on that record and
  My Profile reads that record's balance. No record → `STAFF-<login>` as before. Two records → refused, both named.
  Existing `STAFF-` rows are not moved or merged; My Profile warns when days were used on an old staff balance.
- **N06** — approving annual leave in a year whose unused days were already carried forward is refused with what to
  do (`ledgerProblem`), on every decision route (the check is inside `decideLeaveRequest`).
- **N07** — `hr.setBalance` keeps the same rule on both sides of the year end, returns `warnings` when carried days
  are part of the number, and logs before-values. The screen shows the warning until closed.
- **N08** — the recruitment card is renamed "Moved past Applied — by current stage" (it never measured replies).
- **Process finding** — `server/batch56.test.ts` is organised per rule and runs each rule on every route that
  touches it. Its fake database honours `eq` / `and` / `or` / `inArray`, so ownership is decided by the query.

## Rules that must survive
- Everything under "Rules that must survive" in Batches 30–55.
- A guard about "your own record" uses `allWorkforceRowsForLogin`; showing a person their own pay or history keeps
  `ownWorkforceRowForLogin` (show nothing when the link is ambiguous).
- Any new writer of `leave_balances` must pass `ledgerProblem`.
- Any new per-day attendance figure must come from `dayByDayDeficit` / `exportDayMinutes`.
- A notification about a change is sent after the change is saved.

## Verify
`pnpm install && pnpm check && pnpm test && pnpm build`
- TypeScript: 0 errors. Tests: 0 failed; passed = the Batch 55 count **plus 40**; skipped unchanged. Build succeeds.
- `pnpm gen:procedures` must leave `shared/procedurePages.generated.ts` unchanged.

## Database
Nothing to run.

## Finish
Commit as "Batch 56: re-audit fixes — one rule on every route". Push to branch `batch-56`, never force-push, report
the commit SHA and test totals, then merge into `main`.
