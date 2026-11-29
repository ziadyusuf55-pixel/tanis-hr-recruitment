# Batch 54 — four safeguards so a salary is never filed under the wrong person again

Base: `main` at `250ac53` ("Batch 53: Edit Payroll Record saves on rows with empty fields"). If `main` is anywhere
else, STOP and report. No migration. No database statement. No production data is changed.

## Apply
1. Unzip over the repo root. Replaces 4 files, adds 2:
   - replaced: `server/routers.ts`, `server/crdtsRules.ts`, `shared/procedurePages.generated.ts`,
     `client/src/pages/Payroll.tsx`
   - added: `server/batch54.test.ts`, `BATCH54_APPLY.md`
2. Delete `BATCH53_APPLY.md`.
3. Do not edit the supplied files. If TypeScript or a test complains, STOP and report the exact text.

## What happened (owner report 29 Nov 2026)
One agent's November salary was filed under another. The first agent's CRDTS box held a NAME instead of the number,
the number was still on its previous holder, and the uploaded file — whose alias said who the row was for — was
trusted by number alone. The data was corrected by hand. This batch adds four safeguards:
1. **A CRDTS is digits only.** `workforce.update` refuses anything else ("Kenzy").
2. **The upload stops when the file names someone else.** `payrollV2.uploadPayrollV2` compares each row's alias with
   the alias of the person the Hub has on that CRDTS. On a difference nothing is saved and the rows are listed; the
   uploader fixes the CRDTS, or confirms the file (`allowAliasMismatch`), which is logged.
3. **The Payroll page flags such rows** in "Check before paying".
4. **Move.** HR and the owner can move a salary row to the employee it belongs to (`payrollV2.moveToEmployee`) —
   only while nothing is paid on it; amounts never change; refused when the target already has a row that month;
   logged with a reason.

## Rules that must survive
- Everything under "Rules that must survive" in Batches 30–53.
- An upload with alias differences saves NOTHING unless explicitly confirmed.
- Moving a row never changes an amount and never moves a row with money paid on it.

## Verify
`pnpm install && pnpm check && pnpm test && pnpm build`
- TypeScript: 0 errors. Tests: 0 failed; passed = the Batch 53 count **plus 10**; skipped unchanged. Build succeeds.
- `pnpm gen:procedures` must leave `shared/procedurePages.generated.ts` unchanged.

## Database
Nothing to run.

## Finish
Commit as "Batch 54: CRDTS digits only, upload stops on alias mismatch, wrong-person warning, move salary row".
Push to branch `batch-54`, never force-push, report the commit SHA and test totals, then merge into `main`.
