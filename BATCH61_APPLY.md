# Batch 61 — restricted portals (Quantum) get the Feedback tab

Base: `main` whose latest commit is EITHER "Batch 60: office support login in Arabic, access fixes" OR
"Batch 59: Quantum conduct policy, dated warnings, feedback format and insights". If it is anything else, STOP and
report. No database statement.

## Apply
1. Unzip over the repo root. Replaces `client/src/pages/AgentPortal.tsx`; adds `server/batch61.test.ts` and
   `BATCH61_APPLY.md`.
2. Delete the previous apply note (`BATCH60_APPLY.md` or `BATCH59_APPLY.md`, whichever exists).
3. Do not edit the supplied files. If TypeScript or a test complains, STOP and report the exact text.

## What changes
Quantum's agent portal is in "restricted" mode (Profile, Payroll, Requests). The Feedback tab was not in that list,
so the weekly client feedback and the employee's own warnings could not be seen by the agents they were built for
(confirmed on production 4 Dec 2026). A restricted portal now has the Feedback tab with: Client feedback (or a
line saying none has been written yet) and the employee's warnings. The staff comments list stays hidden there.
Nothing else about restricted mode changes.

## Rules that must survive
- Everything under "Rules that must survive" in Batches 30–60.
- Anything addressed to the employee (client feedback, warnings) is visible in every portal mode.

## Verify
`pnpm install && pnpm check && pnpm test && pnpm build`
- TypeScript: 0 errors. Tests: 0 failed; passed = the count of the base batch **plus 5**; skipped unchanged.

## Finish
Commit as "Batch 61: restricted portals get the Feedback tab". Push to branch `batch-61`, never force-push, report
the commit SHA and test totals, then merge into `main`.
