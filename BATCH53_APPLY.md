# Batch 53 — Edit Payroll Record saves again on hand-entered rows

Base: `main` at `52c09f0` ("Batch 52: payroll rows shown under their owner, CRDTS for Apello only, warnings, Manual
Entry overview"). If `main` is anywhere else, STOP and report. No migration. No database statement.

## Apply
1. Unzip over the repo root. Replaces 2 files, adds 2:
   - replaced: `server/routers.ts`, `client/src/pages/Payroll.tsx`
   - added: `server/batch53.test.ts`, `BATCH53_APPLY.md`
2. Delete `BATCH52_APPLY.md`.
3. Do not edit the supplied files. If TypeScript or a test complains, STOP and report the exact text.

## What changes (owner report 29 Nov 2026)
Saving the Edit Payroll Record box failed with `expected string, received null` (`data.workingHours`) on every
hand-entered row: such a row has no working hours or overtime, the screen sent the row's nulls straight back, and
`payrollV2.updateRecord` accepted text only.
- The screen now sends only the twelve editable fields, as text (an empty one as an empty box).
- The server accepts null for any of them and treats it as "not sent".
The number checks (plain, non-negative, rounded to 2 places, net must match its parts) are unchanged.

## Rules that must survive
- Everything under "Rules that must survive" in Batches 30–52.

## Verify
`pnpm install && pnpm check && pnpm test && pnpm build`
- TypeScript: 0 errors. Tests: 0 failed; passed = the Batch 52 count **plus 3**; skipped unchanged. Build succeeds.
- `pnpm gen:procedures` must leave `shared/procedurePages.generated.ts` unchanged.

## Database
Nothing to run.

## Finish
Commit as "Batch 53: Edit Payroll Record saves on rows with empty fields". Push to branch `batch-53`, never
force-push, report the commit SHA and test totals, then merge into `main`.
