# Batch 68 — overtime: a team lead is found through the team-leader list as well

Base: `main` whose latest commit is "Batch 67: access audit, overtime team scope, own payment preference".
If the latest commit on `main` has any other title, STOP and report.

## Apply
1. Unzip over the repo root. Replaces 3 files, adds 2:
   - replaced: `server/routers.ts`, `client/src/components/OvertimeRequestsPanel.tsx`, `server/batch67.test.ts`
   - added: `server/batch68.test.ts`, `BATCH68_APPLY.md`
2. Delete `BATCH67_APPLY.md`.
3. Do not edit the supplied files. There is NO database change in this batch.
4. If TypeScript or a test complains, STOP and report the exact text.

## What changes (owner report 11 Dec 2026: the team lead "still cannot approve" after his login was linked)
- The "Team lead" box on an employee is filled from the team-leader list in Settings. The name in that list need
  not be the name on the team lead's own employee record, so linking the login was not enough.
  `overtimeTeamOf` now also takes every entry of that list whose e-mail is the login's e-mail (capitals and
  spaces ignored) as a name of this team lead. It works even when the login is linked to no employee record.
- When nothing matches, the overtime box shows what the Hub knows the team lead as, and the team-lead names that
  are actually written on employee records, so the mismatch can be seen and fixed.

## Rules that must survive
- Everything under "Rules that must survive" in Batches 30–67.
- A team lead still decides only their own team's overtime, and never their own request.

## Verify
`pnpm install && pnpm check && pnpm test && pnpm build`
- TypeScript: 0 errors. Tests: 0 failed; passed = the Batch 67 count **plus 5**; skipped unchanged. Build succeeds.
- `server/accessMatrix.test.ts` must pass against the existing `shared/procedureRoles.generated.ts` (not in this zip).

## Finish
Commit as "Batch 68: team lead found through the team-leader list". Push to branch `batch-68`, never force-push,
report the commit SHA and test totals, then merge into `main`.
