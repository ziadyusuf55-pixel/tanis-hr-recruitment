# Batch 49 — owner decisions of 27 Nov 2026 and the independent audit fixes

Base: `main` at `4c57add` ("Batch 48: exit reasons for working agents, agent-profile audit fixes"). If `main` is
anywhere else, STOP and report. One migration file is added (`drizzle/0044_client_feedback_per_client.sql`) — do NOT
run it; the owner runs the statement by hand. No production data is changed.

## Apply
1. Unzip over the repo root. Replaces 10 files, adds 3:
   - replaced: `server/routers.ts`, `drizzle/schema.ts`, `shared/procedurePages.generated.ts`, `client/src/App.tsx`,
     `client/src/pages/AgentProfilePage.tsx`, `client/src/pages/AgentProfileHR.tsx`,
     `client/src/pages/LeaveManagement.tsx`, `client/src/pages/ManagementProfiles.tsx`,
     `server/batch47.test.ts`, `server/workforceTeamLeadAccess.test.ts`
   - added: `drizzle/0044_client_feedback_per_client.sql`, `server/batch49.test.ts`, `BATCH49_APPLY.md`
2. Delete `BATCH48_APPLY.md`.
3. Do not edit the supplied files. If TypeScript or a test complains, STOP and report the exact text.

## What changes
Owner decisions (27 Nov 2026):
- **HR opens the full profile.** The profile page also lives at `/agent-profiles/:code`, so a login with the Agent
  Profiles page reaches it without the rest of Operations. Management Profiles and the HR page link there.
- **A management employee's exit is for HR and the owner only.** Managers and operations managers still handle agents.
- **Team leads change the team lead, shift and off days only.** `workforce.update` refuses any other CHANGED field
  for the `team_lead` role, naming it. Unchanged fields resent by a form are fine.
- **Employees with no dialer number** (position-based clients such as Quantum): pay history on the profile is found
  by staff code; the HR page matches coaching by staff code.

Independent audit of 27 Nov 2026:
- **N01** A held appraisal is hidden from the person it is about on `appraisals.listAll` and `appraisals.listFor`
  (owner excepted).
- **N04** Client feedback is one note per agent per week PER CLIENT (lookup and unique key include the client).
- **N06** Carry-over can be approved only for a year that has ended (Cairo year). Removing an approval is always
  allowed. The Carry-over tab offers finished years only.
- **N07** `hr.massSetBalances` sets the BASE annual allowance and keeps approved carry-over on top.
- **N08** The recruitment WhatsApp response rate uses one period for numerator and denominator.
- **C01** Nobody approves or rejects their own leave request (`hr.decideMyLeave`, `leave.decide`); owner excepted.

Not in this batch, by owner decision: N02 (team-lead time export). Deferred to later batches: N03 (time export
calculation), N05 (one leave balance per linked management employee), the owner "Open their hub" view.

## Rules that must survive
- Everything under "Rules that must survive" in Batches 30–48.
- A held appraisal never reaches its subject through any list.
- Leave never carries from a year that is still running, and a mass reset never wipes approved carry-over.
- Nobody decides their own leave, ends their own employment, or (as a team lead) edits identity or employment fields.

## Verify
`pnpm install && pnpm check && pnpm test && pnpm build`
- TypeScript: 0 errors. Tests: 0 failed; passed = the Batch 48 count **plus 17**; skipped unchanged. Build succeeds.
- `pnpm gen:procedures` must leave `shared/procedurePages.generated.ts` unchanged.

## Database (the owner runs this by hand — not you)
The single new statement is in `drizzle/0044_client_feedback_per_client.sql`: it replaces the unique key on
`client_feedback`. Nothing else is new.

## Finish
Commit as "Batch 49: HR full profile, management exits, team-lead edit limits, audit fixes N01 N04 N06 N07 N08 C01".
Push to branch `batch-49`, never force-push, report the commit SHA and test totals, then merge into `main`.
