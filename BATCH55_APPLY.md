# Batch 55 — a team can be paid by Manual Entry instead of the uploaded file (first: MEM)

Base: `main` whose latest commit is "Batch 54: CRDTS digits only, upload stops on alias mismatch, wrong-person
warning, move salary row". If the latest commit on `main` has any other title, STOP and report. One migration file is
added (`drizzle/0045_manual_payroll_teams.sql`) — do NOT run it; the owner runs the statement by hand.

## Apply
1. Unzip over the repo root. Replaces 6 files, adds 3:
   - replaced: `server/routers.ts`, `server/manualPayrollEligibility.ts`, `server/_core/payScope.ts`,
     `drizzle/schema.ts`, `shared/procedurePages.generated.ts`, `client/src/components/ManualPayrollEntry.tsx`
   - added: `drizzle/0045_manual_payroll_teams.sql`, `server/batch55.test.ts`, `BATCH55_APPLY.md`
2. Delete `BATCH54_APPLY.md`.
3. Do not edit the supplied files. If TypeScript or a test complains, STOP and report the exact text.

## What changes (owner request 1 Dec 2026)
- **A per-team switch on Payroll → Manual Entry: "Teams paid by Manual Entry".** HR and the owner tick a team (MEM);
  finance sees it. Stored in a new table `manual_payroll_teams` (one row per team switched on).
- **Its agents appear on the Manual Entry form and month list**, even though their client (Apello) is file-paid.
- **The file upload leaves that team's rows out**, lists them as a warning and logs it, so nobody gets a file row and
  a hand-entered row for the same month. A file made only of such rows is refused.
- Switching changes no existing salary row. It returns warnings (rows that already exist this month; empty team).
- Works before the table exists: no team reads as switched on; the switch itself says which statement to run.

Self-audit of this batch (done before packaging) found and fixed:
- The hand-entry payroll endpoints live in the `auth` group, which the HR pay-block group test did not cover. They are
  now listed in `PAY_PROCEDURES` and refused for a pay-blocked login (they were already page-bound to `/payroll`).
- Finance was shown a switch it could not use → now disabled with a note.
- A team with no client was labelled "always by hand" → only a known non-file-paid client is.
- Skipped upload rows were warned about but not logged → logged.

## Rules that must survive
- Everything under "Rules that must survive" in Batches 30–54.
- A person never gets both a file row and a hand-entered row for one month.
- The switch never changes an existing salary row, and never breaks payroll when its table is missing.

## Verify
`pnpm install && pnpm check && pnpm test && pnpm build`
- TypeScript: 0 errors. Tests: 0 failed; passed = the Batch 54 count **plus 16**; skipped unchanged. Build succeeds.
- `pnpm gen:procedures` must leave `shared/procedurePages.generated.ts` unchanged.

## Database (the owner runs this by hand — not you)
The single new statement is `drizzle/0045_manual_payroll_teams.sql`: one `CREATE TABLE IF NOT EXISTS`.

## Finish
Commit as "Batch 55: teams paid by Manual Entry". Push to branch `batch-55`, never force-push, report the commit SHA
and test totals, then merge into `main`.
