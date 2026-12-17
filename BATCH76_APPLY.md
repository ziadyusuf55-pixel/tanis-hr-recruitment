# Batch 76 — Reused numbers check: readable, fast, and it deals with second copies and records swept onto the wrong leaver

Base: `main` whose latest commit is "Batch 75: given day starts a holder's time; reviewed plan is the applied plan; commission earning month; portal by person".
If the latest commit on `main` has any other title, STOP and report.

## Apply
1. Unzip over the repo root. Replaces 4 files, adds 3:
   - replaced: `server/crdtsOwnership.ts`, `server/routers.ts`, `client/src/components/ReusedNumbersCheck.tsx`,
     `server/batch73.test.ts`
   - added: `server/batch76.test.ts`, `server/integration/batch76.int.test.ts`, `BATCH76_APPLY.md`
2. Delete `BATCH75_APPLY.md`.
3. Do not edit the supplied files. NO database change, NO new dependency, no new endpoint;
   `pnpm gen:procedures` must leave the generated maps unchanged.
4. If TypeScript or a test complains, STOP and report the exact text.

## What the live check showed (17 Dec 2026, owner's screen, read-only)
- The window took about 75 seconds to open and showed 16 numbers in a box 170 pixels tall.
- 1,129 records "cannot be moved — owner already has that period" (1,092 daily dialer figures, 37 client logouts):
  second copies of days an earlier holder already has under their own label, still sitting under the number the
  present holder uses. The repair left them there.
- A leaver's history showed cycles from months before she joined: an old exit had swept EVERYTHING under the number,
  including an earlier holder's leftovers, onto the person leaving and tied it to her. The check never looked at
  records under a past holder's label.

## What changes
- **Records under each holder's own label are checked too** (dialer / quality / attendance / commission tables; money
  rows are still read only under the bare number and never moved).
- **For non-money records the date decides** whose a record is, even when an old exit stamped it with someone else.
  A tie decides only where the date cannot (a shared period, or no usable date). A record dated in a gap is nobody's.
  A record under a leaver's label dated after their last day STAYS with them — it is never put back on the number.
- **Second copies are set aside** (owner decision 17 Dec 2026): when a record cannot move because its owner already
  has one for that day, it is parked under `"<owner label> copy"` (`copy 2`, … if needed), tied to nobody. No person
  holds such a label, so no employee screen shows it. Nothing is deleted, no figure changes. Applies to dialer,
  quality and attendance tables only — NOT commission (two commissions for one cycle may be two amounts: those are
  still left and reported), salary rows or pay adjustments.
- **Speed**: only numbers more than one person has held are examined; their rows are read once per table for all
  numbers (`preloadRows`); previews run four at a time.
- **The window**: wide, scrolls as a whole, totals first, one line per number that opens for detail, "Download this
  list" (CSV), and it says the check can take up to a minute.

## Rules that must survive
- Everything under "Rules that must survive" in Batches 30–75.
- The repair never deletes and never changes a figure; setting a copy aside changes only its label and its tie.
- Commission, salary rows and pay adjustments are never set aside.
- A record under a leaver's label never returns to the bare number.

## Verify
A. Without a database: `pnpm install && pnpm check && pnpm test && pnpm build`
   - TypeScript 0 errors. Tests: 0 failed; passed = the Batch 75 count **plus 7** (1,876 here); skipped = Batch 75
     count plus 4 (129 here). Build succeeds. `pnpm gen:procedures` leaves the generated maps unchanged.
B. With a throwaway local MySQL 8 and an empty `tanis_it` database (never remote or production):
   `pnpm test:integration:setup && pnpm test:integration`, then `pnpm test:integration` a second time.
   - Expected both times: 126 passed, 3 skipped, 0 failed (12 files: 11 passed, 1 skipped). Three tests rename a
     table inside `tanis_it` and rename it back; their error lines on stderr are expected.

## Finish
Commit as "Batch 76: reused numbers check — readable, fast, second copies set aside, swept records returned".
Push to branch `batch-76`, never force-push, report the commit SHA and the totals of A and B, then merge into `main`.
