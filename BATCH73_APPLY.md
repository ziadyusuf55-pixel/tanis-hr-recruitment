# Batch 73 — a reused dialer number never carries a person's records; a staff code is never reused

Base: `main` whose latest commit is "Batch 72: export audit gate, management pay privacy, incomplete-pay labels, one preferred method".
If the latest commit on `main` has any other title, STOP and report.

Owner rule (16 Dec 2026): the client reuses dialer numbers (CRDTS), but the people are independent. Nothing a
previous holder earned or did — salary, commission, dialer figures, quality, adherence — may show as the next
holder's. "We must fix what we can from our end."

## Apply
1. Unzip over the repo root. Replaces 8 files, adds 5:
   - replaced: `server/routers.ts`, `server/db.ts`, `shared/procedurePages.generated.ts`,
     `shared/procedureRoles.generated.ts`, `client/src/pages/Operations.tsx`, `server/batch49.test.ts`,
     `server/batch52.test.ts`, `server/workforceTeamLeadAccess.test.ts`
   - added: `server/crdtsOwnership.ts`, `client/src/components/ReusedNumbersCheck.tsx`, `server/batch73.test.ts`,
     `server/integration/batch73.int.test.ts`, `BATCH73_APPLY.md`
2. Delete `BATCH72_APPLY.md`.
3. Do not edit the supplied files. NO database change, NO new dependency. Do NOT regenerate the two generated maps —
   they are supplied and must already match.
4. If TypeScript or a test complains, STOP and report the exact text.

## What was wrong
Independence relied on ONE step: when someone LEFT, their history was moved under a label ("114041 (1)"). Not covered:
1. A number taken off someone who STAYS employed (moved to a client with no dialer, or given another number): their
   records stayed under the bare number and the next holder inherited all of them.
2. A file uploaded AFTER a hand-over about the time BEFORE it — commission is paid months after it is earned — was
   filed under whoever holds the number today. Ten upload writers wrote the bare number straight from the file.
3. Three tables were never moved even on exit: `agent_quality_flags`, `coaching_cases`, `academy_assignments`.
4. A late salary row for an old month was tied to the present holder (no hand-over row exists for ordinary exits).
5. The on-screen warning counted the previous holder's salary rows and said "commission and dialer figures follow
   the number" — alarming, and for a properly exited holder untrue.

## What changes
- `server/crdtsOwnership.ts` holds the one rule: a record under number N for day/period P belongs to whoever held N
  during P (`ownerForPeriod`, pure). Start = join date (else the day the record was created); end = last working day /
  exit date, or the moment the number was taken off them. A day between two holders belongs to nobody (`N (0)`); a
  period that covers the hand-over is owned by nobody and flagged; a number only one person ever held is left alone.
- Every upload writer files its rows by that rule before writing (`fileRowsByOwner`): violations, monthly performance,
  adherence, quality, daily dialer figures, cycle deductions, cycle overtime, client logouts, quality flags,
  leaderboard, coaching sessions, and the commission upload (by the month the commission was EARNED).
- `updateWorkforceAgent` is the single place a person's CRDTS is saved. It now (a) sets aside a leaver who still holds
  the number bare, (b) on release from a still-employed person, writes a hand-over row with their label and moves
  their records under it, (c) on assignment, re-checks everything still under the bare number (`refileNumber`).
  `createWorkforceAgent` does the same for a person created with a number.
- Exit set-aside also covers the three missed tables, and never relabels a record tied to someone else.
- `resolveWorkforceAgentIdForWrite` uses the same rule for late salary rows.
- New endpoints `crdtsArchive.independenceCheck` (HR, manager, admin, owner — read-only) and
  `crdtsArchive.independenceFix` (admin, owner — audited). Screen: "Reused numbers check" on the Agents page.
- Salary rows and pay adjustments are NEVER moved to another label and no amount is ever changed; they are only tied
  to their owner by id where that was missing. Nothing is deleted. A record whose move would collide with one the
  owner already has is left in place and reported as a clash.

### Added on the owner's request the same day
- **People whose number was simply cleared before this release** (moved client, nothing recorded — the "Kenzy" case):
  their salary rows under the number, which are tied to them by id, identify them. `untracedHolders` treats them as
  earlier holders; the fix gives them a label ("found from salary records") and moves their records to it.
- **The same person given the same number back with nobody in between** gets their set-aside records joined back
  (`returnNumberToSamePerson`); if someone else held it in between, the two stretches stay apart.
- **Staff codes (T-…) are never reused.** `reserveTraineeCode` now refuses: a look-alike (different capitals or
  spaces), a code anyone else carries in `workforce_agents`, `agent_credentials` or `batch_candidates`, a retired
  code, and a code that belongs to a person when the request names nobody. `deleteCandidate` and `adminDeleteAgent`
  retire every code they remove. The ledger row is never deleted.
- The check screen also lists a code held by two people and one person entered twice (same national ID / same name).
- Unchanged and confirmed by a test: typing a CRDTS for someone on a client with no dialer is refused
  ("Only Apello agents have a CRDTS … leave CRDTS empty").

## Rules that must survive
- Everything under "Rules that must survive" in Batches 30–72.
- A record belongs to whoever held the number on the record's own date — never to "whoever holds it now".
- No route writes `workforce_agents.crdts` except through `updateWorkforceAgent` / `createWorkforceAgent` (and the
  exit's own set-aside). A test pins this.
- The re-check never deletes, never changes an amount, never moves money to another label.
- A staff code means one person for ever: never re-issued, never claimable by someone else, retired on delete.

## Verify
A. Without a database: `pnpm install && pnpm check && pnpm test && pnpm build`
   - TypeScript 0 errors. Tests: 0 failed; passed = the Batch 72 count **plus 19** (1,828 here); skipped = Batch 72
     count plus 14. Build succeeds. `pnpm gen:procedures` leaves `shared/procedurePages.generated.ts` unchanged.
B. With a throwaway local MySQL 8 and an empty `tanis_it` database (never remote or production):
   `pnpm test:integration:setup && pnpm test:integration`, then `pnpm test:integration` a second time.
   - Expected both times: 105 passed, 3 skipped, 0 failed (9 files: 8 passed, 1 skipped).

## Finish
Commit as "Batch 73: reused dialer numbers carry nothing; staff codes are never reused". Push to branch `batch-73`, never
force-push, report the commit SHA and the totals of A and B, then merge into `main`.
