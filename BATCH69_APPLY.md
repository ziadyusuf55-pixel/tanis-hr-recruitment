# Batch 69 — CTO re-audit of 14 Dec 2026, findings 01–06

Base: `main` whose latest commit is "Batch 68: team lead found through the team-leader list".
If the latest commit on `main` has any other title, STOP and report.

## Apply
1. Unzip over the repo root. Replaces 3 files, adds 3:
   - replaced: `server/routers.ts`, `server/db.ts`, `client/src/pages/PaymentPreferences.tsx`
   - added: `client/src/lib/paymentCsv.ts`, `server/batch69.test.ts`, `BATCH69_APPLY.md`
2. Delete `BATCH68_APPLY.md`.
3. Do not edit the supplied files. There is NO database change in this batch.
4. If TypeScript or a test complains, STOP and report the exact text.

## What changes
- **01 Payment export** is built from exactly the rows on screen (filter and search). A "Not submitted" export has
  no financial columns. The button shows the row count; formula-like values are written as text.
- **02 Overtime team**: a team-leader entry that was removed in Settings (kept as inactive) gives no team.
- **03 Rehire refusal**: the HR note is shown only to roles that may read it (HR / money roles); operations
  managers and team leads are told to speak to HR.
- **04 Lateness approval**: the request row is locked and the excuse records plus the request's status are written
  in one transaction; the audit entry and the notification come after the commit. A second reviewer is refused.
- **05 Preferred payment method**: the person's methods are locked and ONE statement sets every row to "is this
  the chosen one". A method that is not theirs changes nothing (it used to clear their preferred one).
- **06 Wallet ↔ bank**: `upsertPaymentMethod` writes the other kind's columns as NULL for every caller.
- **07** is an owner decision and is unchanged: a team lead resets a portal password for any agent and is shown it.

Not changed on purpose: the payment change log still keeps the full before / after (the Batch 48 rule "where
someone is paid never changes without a trace"). The audit asks for a masked reference; that is the owner's call.

## Rules that must survive
- Everything under "Rules that must survive" in Batches 30–68.
- An export never contains a row that is not on screen.
- When a role is widened, every message and field that action returns is re-checked for that role.

## Verify
`pnpm install && pnpm check && pnpm test && pnpm build`
- TypeScript: 0 errors. Tests: 0 failed; passed = the Batch 68 count **plus 19**; skipped unchanged. Build succeeds.
- `server/accessMatrix.test.ts` must pass against the existing `shared/procedureRoles.generated.ts` (not in this zip).

## Finish
Commit as "Batch 69: CTO re-audit fixes (export, team match, rehire note, atomic approvals)". Push to branch
`batch-69`, never force-push, report the commit SHA and test totals, then merge into `main`.
