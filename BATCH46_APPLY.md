# Batch 46 — every team is its own unit, the default team (Tanis) included

Base: `main` at `ab4966c` ("Batch 45: team at hiring, held appraisals, My History"). If `main` is anywhere else,
STOP and report. No migration. No production data is changed.

## Apply
1. Unzip over the repo root. Replaces 5 files, adds 2:
   - replaced: `server/routers.ts`, `server/db.ts`, `client/src/pages/Operations.tsx`,
     `server/batch32.test.ts`, `server/batch41ClientTeams.test.ts`
   - added: `server/batch46TeamIndependence.test.ts`, `BATCH46_APPLY.md`
2. Delete `BATCH45_APPLY.md`.
3. Do not edit the supplied files. If TypeScript or a test complains, STOP and report the exact text.

## What changes (owner report 25 Nov 2026)
- **Bug fixed:** with the default team (Tanis) picked, the Operation Plan, Headcount Forecast and Break Schedule
  showed every agent of the campaign, including HTG's and MEM's. "Agents in no team" was only applied to the
  agent list in the browser and never sent to the server.
  `campaigns.getOperationPlan`, `campaigns.getOperationPlanMonth` and `campaigns.headcountForecast` accept
  `noTeam: true`; one shared rule (`inPickedTeam`) decides membership for all of them.
- **A team's campaigns are its own:** with a team picked, the plan and forecast campaign pickers offer only that
  team's campaigns; a team with exactly one campaign shows it without a picker; a campaign left selected from
  another team is not carried over.
- The plan and forecast headers name the team shown, Tanis included.

## Rules that must survive
- Everything under "Rules that must survive" in Batches 30–45.
- The default team is "agents in no team" on the SERVER too, not only in the browser.

## Verify
`pnpm install && pnpm check && pnpm test && pnpm build`
- TypeScript: 0 errors. Tests: 0 failed; passed = the Batch 45 count **plus 12**; skipped unchanged. Build succeeds.

## Finish
Commit as "Batch 46: every team is its own unit, Tanis included". Push to branch `batch-46`, never force-push,
report the commit SHA and test totals, then merge into `main`.
