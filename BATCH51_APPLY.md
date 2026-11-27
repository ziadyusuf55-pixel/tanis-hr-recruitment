# Batch 51 — the Payroll page tells the teams apart

Base: `main` at `e139fb1` ("Batch 50: owner view-only hub, campaigns created under their client and team,
team-scoped cards"). If `main` is anywhere else, STOP and report. No migration. No database statement. No
production data is changed.

## Apply
1. Unzip over the repo root. Replaces 2 files, adds 2:
   - replaced: `client/src/pages/Payroll.tsx`, `shared/procedurePages.generated.ts`
   - added: `server/batch51.test.ts`, `BATCH51_APPLY.md`
2. Delete `BATCH50_APPLY.md`.
3. Do not edit the supplied files. If TypeScript or a test complains, STOP and report the exact text.

## What changes (owner request 27 Nov 2026)
One salary upload covers every team. On Payroll → Status the page now tells them apart:
- a **Team** row of chips (All teams · Tanis · HTG · MEM …) that filters the salary rows — and every total on the
  page follows the filtered rows;
- a small **per-team table**: people, total to pay, paid, still to pay;
- a team label beside each name, and a **Team** column in the export (the export follows the picked team).
A person's team is the one they are in today; no team, or a switched-off team, is the default team (Tanis).
A salary row that matches no employee record is shown apart as "No employee record", never guessed into a team.
Screen only: the upload, the pay arithmetic and payments are untouched.

## Rules that must survive
- Everything under "Rules that must survive" in Batches 30–50.
- The per-team figures use the shared `finalPay` formula — no second pay calculation.

## Verify
`pnpm install && pnpm check && pnpm test && pnpm build`
- TypeScript: 0 errors. Tests: 0 failed; passed = the Batch 50 count **plus 6**; skipped unchanged. Build succeeds.
- `pnpm gen:procedures` must leave `shared/procedurePages.generated.ts` unchanged.

## Database
Nothing to run.

## Finish
Commit as "Batch 51: Payroll page tells the teams apart". Push to branch `batch-51`, never force-push, report the
commit SHA and test totals, then merge into `main`.
