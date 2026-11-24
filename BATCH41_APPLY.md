# Batch 41 — teams belong to the client (Tanis, HTG, MEM), managed from boxes

Base: `main` at `3f073cd` ("Batch 40: separations saved in one step"). If `main` is anywhere else, STOP and report.

**One database change**: `drizzle/0040_team_campaigns.sql` adds one optional column, `teams.campaignIds`.
There is no database access in the cloud session — do NOT try to run it. The owner runs it by hand before
publishing. The team list has a fallback so Operations loads either way; saving a team needs the column.

## Apply
1. Unzip over the repo root. Replaces 9 files, adds 3:
   - replaced: `server/routers.ts`, `server/db.ts`, `server/teamAssignments.ts`, `drizzle/schema.ts`,
     `client/src/pages/Operations.tsx`, `client/src/components/TeamsOverview.tsx`,
     `server/batch27Teams.test.ts`, `server/batch29WarningsUi.test.ts`,
     `server/batch39Teams.test.ts`
   - added: `server/batch41ClientTeams.test.ts`, `drizzle/0040_team_campaigns.sql`, `BATCH41_APPLY.md`
2. Delete `BATCH40_APPLY.md`.
3. Do not edit the supplied files. If TypeScript or a test complains, STOP and report the exact text.

## What changes (owner decision 24 Nov 2026)
- A team belongs to the **client**, not to one campaign. It is given a **list of the client's campaigns** and may
  hold agents from any campaign of that client. The only assignment rule is "same client".
- Changing an agent's campaign keeps their team; moving them to another client's campaign drops it.
- Operations shows **one box per team, side by side**: Tanis (the default: everyone not in another team) first,
  then each team, then "Add team". Tapping a box filters Agents, Headcount Forecast, Operation Plan and Break
  Schedule to that team. Each box shows headcount against minimum, team lead, off days, campaigns and agents
  planned per weekday.
- The old **Teams list** under the tab, the team chip row and the per-campaign cards are **removed**. The tab is
  renamed "Campaigns". The team dialog (name, campaigns, minimum, team lead, off days, agents, delete) opens from
  the boxes on any tab.
- Older tests that encoded "a team belongs to one campaign" were rewritten to the new rule.

## Rules that must survive
- Everything under "Rules that must survive" in Batches 30–40.
- Do not bring back "team must match the agent's campaign". Same client is the rule.
- Every campaign in a team's list must belong to the team's client.

## Verify
`pnpm install && pnpm check && pnpm test && pnpm build`
- TypeScript: 0 errors. Tests: 0 failed; passed = the Batch 40 count **plus 17**; skipped unchanged. Build succeeds.

## Finish
Commit as "Batch 41: client-level teams — Tanis, HTG, MEM boxes". Push to branch `batch-41`, never force-push,
report the commit SHA and test totals, then merge into `main`.
