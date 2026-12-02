# Batch 58 — wide dialogs are wide (payroll and commission upload windows)

Base: `main` whose latest commit is "Batch 57: company headcount, old staff leave, commission template, Arabic menu".
If the latest commit on `main` has any other title, STOP and report. No database statement.

## Apply
1. Unzip over the repo root. Replaces `client/src/components/ui/dialog.tsx`; adds `server/batch58.test.ts` and
   `BATCH58_APPLY.md`.
2. Delete `BATCH57_APPLY.md`.
3. Do not edit the supplied files. If TypeScript or a test complains, STOP and report the exact text.

## What changes
The shared dialog's default width is `sm:max-w-lg`. Pages asking for `max-w-2xl/3xl/4xl` never replaced that `sm:`
rule, so on a computer those dialogs stayed narrow and scrolled sideways (Upload Commission, Upload Payroll, and
five others). `dialogWidthClasses` now applies a plain `max-w-*` from the `sm` size up. Phones keep the edge margin.

## Rules that must survive
- Everything under "Rules that must survive" in Batches 30–57.
- `DialogContent` passes its `className` through `dialogWidthClasses`.

## Verify
`pnpm install && pnpm check && pnpm test && pnpm build`
- TypeScript: 0 errors. Tests: 0 failed; passed = the Batch 57 count **plus 6**; skipped unchanged. Build succeeds.

## Finish
Commit as "Batch 58: wide dialogs are wide". Push to branch `batch-58`, never force-push, report the commit SHA and
test totals, then merge into `main`.
