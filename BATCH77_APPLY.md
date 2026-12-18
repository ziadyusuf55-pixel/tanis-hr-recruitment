# Batch 77 — fixes for the audit of Batches 75–76 (c1f2a91): commission ownership, upload reconciliation, repair controls

Base: `main` whose latest commit is "Batch 76: reused numbers check — readable, fast, second copies set aside, swept records returned".
If the latest commit on `main` has any other title, STOP and report.

## Apply
1. Unzip over the repo root. Replaces 9 files, adds 3:
   - replaced: `server/crdtsOwnership.ts`, `server/routers.ts`, `shared/procedurePages.generated.ts`,
     `shared/procedureRoles.generated.ts`, `client/src/components/ReusedNumbersCheck.tsx`,
     `client/src/pages/CommissionAdmin.tsx`, `server/batch75.test.ts`,
     `server/integration/batch75.int.test.ts`, `server/integration/batch76.int.test.ts`
   - added: `server/batch77.test.ts`, `server/integration/batch77.int.test.ts`, `BATCH77_APPLY.md`
2. Delete `BATCH76_APPLY.md`.
3. Do not edit the supplied files. NO database change, NO new dependency. Do NOT regenerate the two generated maps —
   they are supplied (one new endpoint, `crdtsArchive.setAsideReview`) and `pnpm gen:procedures` must leave them unchanged.
4. If TypeScript or a test complains, STOP and report the exact text.

## What the audit found, and what changes
- **1 (High) — the repair could move a previous employee's commission.** It dated a commission by its PAYMENT cycle
  when the earning month was a label ("May 2026") or blank, and Batch 76 let a date override the person a record was
  tied to. Now: the repair reads a commission's period only with `earningMonthKey` (no payment-month fallback); a
  commission tied to a person never changes owner (it is only filed under that person's own label); a commission
  with no readable earning month on a reused number is not touched; disagreements and unreadable months are counted
  as "for Finance" and listed. The leaderboard's `cycleKey` (which the page fills with the PAY cycle) is no longer
  its period either.
- **5 (Medium) / 1 — month formats.** `earningMonthKey` is the ONE reader for upload and repair and understands what
  the Commission page stores: "March 2026", "Mar 2026", "Commission (March 2026 performance)", 2026-03, 03/2026.
  (Live data confirms every stored performance month is a label, so Batch 75's upload would have HELD every row of a
  reused number.) The page now applies the picked month when sending — not frozen in at parse time — and says how
  many rows have no month of their own.
- **2 (High) — "balanced" could mean counted, not saved.** Two rows of one file for the same number and payment cycle
  with different amounts are both held (`duplicate_rows`); the same row twice is saved once (`repeated_row`). Saved
  rows are split into new / replaced (with the old amount) / unchanged, and the ledger is read back after the upload:
  `balanced` now requires the ledger to hold exactly the saved rows and amount. Rows the page leaves out before
  sending are counted (`leftOutByPage`), and each row carries its workbook row number.
- **3 (High) — held rows vanished when the window closed.** Every row not saved is returned in `exceptions`, written
  to the audit log (`commission_upload_exceptions`: row, number, amount, month, status, reason), shown with a
  download, and the window cannot be closed until the list is downloaded or acknowledged. The heading no longer says
  "Upload succeeded" — it says how many were saved, and "NOTHING was saved" when that is the case.
- **4 (High) — a reviewed repair could go stale between reading and writing.** Before a reviewed plan writes
  anything, every row in it is re-read FOR UPDATE and must still have the label, the tie and the date it was planned
  with, and the number's hand-over history is re-read and must be what was reviewed; otherwise the number is skipped
  and nothing is written. The version hash now also covers each row's tie, the for-Finance count and who held the
  number when.
- **6 (Medium) — a clash was assumed to be an identical copy.** A clashing record is compared, field by field, with
  its owner's record for the same period: identical → `"… copy"`; different figures → `"… differs"` (equally hidden
  from employees, kept apart, counted and listed). New read-only endpoint `crdtsArchive.setAsideReview` compares
  everything already set aside (including what Batch 76 parked) and the window offers the differences as a CSV. The
  completion notice lists moved / copies / differing / tied / skipped — a tie-only run is no longer "nothing".
- **Performance** — the portal's commission card no longer loads the whole ownership snapshot per request; it asks
  "has anyone else held my number" with three narrow reads, only when an untied row has to be judged.

Deliberately NOT changed: a persistent Finance review queue (needs a new table — proposed as its own batch; until
then the audit-log record and the download are the register), plaintext credential CSV, payment audit snapshots and
the session-key length (retained owner / platform decisions).

## Rules that must survive
- Everything under "Rules that must survive" in Batches 30–76.
- A commission is never dated by its payment month, and a commission tied to a person is never given to another by the repair.
- One reader of the earning month (`earningMonthKey`) for the upload and the repair.
- "Saved" means found in the ledger after the upload. A row not saved is always listed and recorded.
- A reviewed repair re-verifies its rows and the hand-over history under lock before writing.

## Verify
A. Without a database: `pnpm install && pnpm check && pnpm test && pnpm build`
   - TypeScript 0 errors. Tests: 0 failed; passed = the Batch 76 count **plus 14** (1,890 here); skipped = Batch 76
     count plus 6 (135 here). Build succeeds. `pnpm gen:procedures` leaves the generated maps unchanged.
B. With a throwaway local MySQL 8 and an empty `tanis_it` database (never remote or production):
   `pnpm test:integration:setup && pnpm test:integration`, then `pnpm test:integration` a second time.
   - Expected both times: 132 passed, 3 skipped, 0 failed (13 files: 12 passed, 1 skipped). Three tests rename a
     table inside `tanis_it` and rename it back; their error lines on stderr are expected.

## Finish
Commit as "Batch 77: commission keeps its owner and earning month; upload reconciled against the ledger; repair re-verified under lock; clashes compared".
Push to branch `batch-77`, never force-push, report the commit SHA and the totals of A and B, then merge into `main`.
