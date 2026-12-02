# Batch 57 — company headcount and monthly growth, old staff leave moved by HR, commission template, Arabic step 1

Base: `main` whose latest commit is "Batch 56: re-audit fixes — one rule on every route". If the latest commit on
`main` has any other title, STOP and report. No migration file and no database statement in this batch.

## Apply
1. Unzip over the repo root. Replaces 6 files, adds 5:
   - replaced: `server/routers.ts`, `shared/procedurePages.generated.ts`, `client/src/pages/Dashboard.tsx`,
     `client/src/pages/LeaveManagement.tsx`, `client/src/pages/CommissionAdmin.tsx`,
     `client/src/components/DashboardLayout.tsx`
   - added: `shared/headcount.ts`, `client/src/lib/i18n.ts`, `client/src/components/HeadcountCard.tsx`,
     `server/batch57.test.ts`, `BATCH57_APPLY.md`
2. Delete `BATCH56_APPLY.md`.
3. Do not edit the supplied files. If TypeScript or a test complains, STOP and report the exact text.

## What changes (owner requests 2 Dec 2026)
- **Company headcount on the Dashboard** (`dashboard.headcount`; HR, manager, ops manager, finance, owner/admin):
  working now, on hold, agents / team leads / management, by client and team, and 12 months of
  start / joined / left / end. Demo accounts never count. Start day = join date, else the day the record was
  created (listed as a warning). A leaver with no last working day is left out of the history and listed.
- **Old staff leave** (`leave.staffBalances`, `leave.mergeStaffBalance`; HR and owner only): Leave Management →
  Staff tab lists leave still under a `STAFF-<login>` code next to the employee's balance. HR confirms the days to
  add; the old balance is cleared and that year's requests move to the employee record. Refused: more days than the
  old balance shows, no or several employee records, no employee balance for the year, passing the allowance,
  cutting into carried days (`ledgerProblem`), your own balance (owner excepted). Every move is logged.
- **Commission template**: its tab is now "Manus Upload" (the tab the upload reads). Help text corrected: an upload
  is never added to payroll.
- **Arabic, step 1**: language switch in the user menu (`client/src/lib/i18n.ts`, stored in the browser), the
  whole menu, and the two new screens. Untranslated text stays English. Page direction is unchanged for now.

## Rules that must survive
- Everything under "Rules that must survive" in Batches 30–56.
- Headcount figures come from `shared/headcount.ts`; every month row satisfies end = start + joined − left.
- Old staff leave is never merged automatically — only by an HR action with the numbers confirmed.
- A commission upload never writes to payroll.
- New screen text goes through `t("English text")` with its Arabic in `AR`.

## Verify
`pnpm install && pnpm check && pnpm test && pnpm build`
- TypeScript: 0 errors. Tests: 0 failed; passed = the Batch 56 count **plus 24**; skipped unchanged. Build succeeds.
- `pnpm gen:procedures` must leave `shared/procedurePages.generated.ts` unchanged.

## Database
Nothing to run.

## Finish
Commit as "Batch 57: company headcount, old staff leave, commission template, Arabic menu". Push to branch
`batch-57`, never force-push, report the commit SHA and test totals, then merge into `main`.
