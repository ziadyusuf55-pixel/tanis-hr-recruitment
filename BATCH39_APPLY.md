# Batch 39 — teams: own team lead and off days, default team, side-by-side campaign cards

Base: `main` with Batch 38 applied ("Batch 38: payroll tabs, manual entry, warnings, IT role and positions"),
unchanged. If it is not there, STOP and report.

**One database change**: `drizzle/0039_team_lead_off_days.sql` adds three optional columns to `teams`
(`teamLeader`, `offDay1`, `offDay2`). There is no database access in the cloud session — do NOT try to run it.
The owner runs it by hand BEFORE publishing. The team list has a fallback so Operations still loads if the code
goes live first, but creating or editing a team needs the columns.

## Apply
1. Unzip over the repo root. Replaces 5 files, adds 5:
   - replaced: `server/routers.ts`, `drizzle/schema.ts`, `shared/procedurePages.generated.ts`,
     `client/src/pages/Operations.tsx`, `server/batch27Teams.test.ts`
   - added: `server/teamDefaults.ts`, `server/batch39Teams.test.ts`, `client/src/components/TeamsOverview.tsx`,
     `drizzle/0039_team_lead_off_days.sql`, `BATCH39_APPLY.md`
2. Delete `BATCH38_APPLY.md`.
3. Do not edit the supplied files. If TypeScript or a test complains, STOP and report the exact text.

## What changes
- A team has its own **team lead** and **weekly off days** (`teams.create` / `teams.update`). Impossible off days
  (same day twice, second without first) are refused.
- **Joining a team** (`teams.assignAgent`) gives the agent the team's team lead and off days, when the team has
  them set. **`teams.applyDefaults`** gives them to everyone already in the team (people who have left are skipped).
  Both are audited. An agent's off days can still be changed individually afterwards.
- Agents in a campaign but in no team are shown as **"Tanis (default)"**.
- Operations shows a **card per campaign, side by side**: each team's team lead, off days, headcount against its
  minimum, and agents planned per weekday (from weekly off days only). Tapping a row filters Agents, Headcount
  Forecast, Operation Plan and Break Schedule to that team, as the team chips already do.

## Rules that must survive
- Everything under "Rules that must survive" in Batches 30–38.
- A team's off days are DEFAULTS given on joining or on "apply"; saving a team never silently rewrites agents
  unless the apply choice is ticked.

## Verify
`pnpm install && pnpm check && pnpm test && pnpm build`
- TypeScript: 0 errors. Tests: 0 failed; passed = the Batch 38 count **plus 15**; skipped unchanged. Build succeeds.

## Finish
Commit as "Batch 39: teams — team lead, off days, default team, campaign cards". Push to branch `batch-39`
(not `main`), never force-push, and report the commit SHA and test totals.
