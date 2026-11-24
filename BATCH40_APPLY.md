# Batch 40 — leaving the company is one all-or-nothing save (audit of 18 Nov 2026, A12)

Base: `main` at `80cb908` ("Batch 39: teams — team lead, off days, default team, campaign cards"). If `main` is
anywhere else, STOP and report. No migration. No production data is changed.

## Apply
1. Unzip over the repo root. Replaces 1 file, adds 2:
   - replaced: `server/db.ts`
   - added: `server/batch40Separations.test.ts`, `BATCH40_APPLY.md`
2. Delete `BATCH39_APPLY.md`.
3. Do not edit the supplied files. If TypeScript or a test complains, STOP and report the exact text.

## What changes
- `terminateAgent` and `markAgentResignedOnSpot` now run in ONE transaction on the locked employee row: guard,
  drop any pending notice, separation record, status, session revocation, portal credentials, candidate status,
  exit checklist and dialer-number archive. A failure at any step saves nothing.
- `processDueSeparations` (notice periods ending) claims the separation and runs the same cascade in one
  transaction per person. A failure rolls the claim back, so the next run retries; the separate "release the
  claim" write is gone.
- `archiveAgentCrdts` and `freshExitChecklist` accept the caller's connection and join its transaction.
- The in-memory session cache is cleared only after the commit.

## Rules that must survive
- Everything under "Rules that must survive" in Batches 30–39.
- Do not split the cascade back into separate saves, and do not call `getDb()` inside `applySeparationCascade`.
- Someone already resigned / terminated / blacklisted is never separated again.

## Verify
`pnpm install && pnpm check && pnpm test && pnpm build`
- TypeScript: 0 errors. Tests: 0 failed; passed = the Batch 39 count **plus 19**; skipped unchanged. Build succeeds.

## Finish
Commit as "Batch 40: separations saved in one step". Push to branch `batch-40`, never force-push, report the
commit SHA and test totals, then merge into `main`.
