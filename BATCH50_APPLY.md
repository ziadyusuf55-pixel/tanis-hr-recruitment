# Batch 50 — owner "Open their hub" (view only), campaigns under their client and team, team-scoped cards

Base: `main` at `86428f8` ("Batch 49: HR full profile, management exits, team-lead edit limits, audit fixes …").
If `main` is anywhere else, STOP and report. No migration. No database statement. No production data is changed.

## Apply
1. Unzip over the repo root. Replaces 12 files, adds 3:
   - replaced: `server/routers.ts`, `server/db.ts`, `server/_core/trpc.ts`, `server/_core/agentAuth.ts`,
     `server/_core/agentSessionToken.ts`, `server/_core/httpGuards.ts`, `server/_core/index.ts`,
     `shared/procedurePages.generated.ts`, `client/src/pages/Operations.tsx`,
     `client/src/pages/AgentProfilePage.tsx`, `client/src/pages/AgentPortal.tsx`, `server/batch29WarningsUi.test.ts`
   - added: `server/_core/ownerView.ts`, `server/batch50.test.ts`, `BATCH50_APPLY.md`
2. Delete `BATCH49_APPLY.md`.
3. Do not edit the supplied files. If TypeScript or a test complains, STOP and report the exact text.

## What changes (owner decision and reports, 27 Nov 2026)
- **Open their hub.** On an employee's profile the OWNER (only) gets "Open their hub". It opens that employee's
  portal in a new tab, **view only**, for 30 minutes. There is no master password: the server issues a one-time
  link valid for 60 seconds (`agent.openAsOwner` → `GET /api/agent/view`), and the resulting session is marked
  inside its signed token. Every tRPC mutation and every file upload refuses a session with that mark, so nothing
  can be changed, submitted or uploaded in the employee's name. Both steps are in the audit log
  (`owner_view_hub_start`, `owner_view_hub_enter`). The portal shows an "Owner view" banner with "Exit view".
- **A new campaign no longer disappears.** `campaigns.create` was called without a client, so the campaign was
  saved under nobody. The New Campaign dialog now asks for the client and the team that gets it (default: the
  client's default team), the server saves it under the client, adds it to the team's campaign list when the team
  has one, refuses a duplicate name within the client, and logs it. After saving, the page lands on the new campaign.
- **Picking a team scopes the cards too.** With a team picked, the campaign cards, their counts and the "active
  agents" total show that team only — the same test the agent table uses.

## Rules that must survive
- Everything under "Rules that must survive" in Batches 30–49.
- Only the owner can open an employee's hub; never a system admin, HR or a manager.
- A view-only session never writes: the guard is the base of EVERY procedure type (`server/_core/trpc.ts` must build
  only `base` on the raw procedure), and uploads refuse it.
- A hand-over link works once and for 60 seconds. No password is created, shown or bypassed.
- A real agent login never carries the view mark.

## Verify
`pnpm install && pnpm check && pnpm test && pnpm build`
- TypeScript: 0 errors. Tests: 0 failed; passed = the Batch 49 count **plus 16**; skipped unchanged. Build succeeds.
- `pnpm gen:procedures` must leave `shared/procedurePages.generated.ts` unchanged.

## Database
Nothing to run.

## Finish
Commit as "Batch 50: owner view-only hub, campaigns created under their client and team, team-scoped cards". Push
to branch `batch-50`, never force-push, report the commit SHA and test totals, then merge into `main`.
