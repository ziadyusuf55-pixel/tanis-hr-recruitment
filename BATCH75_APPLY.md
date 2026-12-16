# Batch 75 — fixes for the re-audit of Batch 74 (e39fa63): given day, reviewed plan = applied plan, commission earning month, portal by person

Base: `main` whose latest commit is "Batch 74: ownership by who held the number when; reviewed all-or-nothing repair; management bank details; safe exports".
If the latest commit on `main` has any other title, STOP and report.

## Apply
1. Unzip over the repo root. Replaces 14 files, adds 3:
   - replaced: `server/crdtsOwnership.ts`, `server/routers.ts`, `server/db.ts`, `shared/zipStore.ts`,
     `shared/procedurePages.generated.ts`, `shared/procedureRoles.generated.ts`,
     `client/src/components/ReusedNumbersCheck.tsx`, `client/src/components/EmployeeFileDownload.tsx`,
     `client/src/pages/AgentPortal.tsx`, `client/src/pages/AgentProfilePage.tsx`,
     `client/src/pages/CommissionAdmin.tsx`, `server/batch73.test.ts`, `server/batch74.test.ts`,
     `server/integration/batch73.int.test.ts`
   - added: `server/batch75.test.ts`, `server/integration/batch75.int.test.ts`, `BATCH75_APPLY.md`
2. Delete `BATCH74_APPLY.md`.
3. Do not edit the supplied files. NO database change, NO new dependency. Do NOT regenerate the two generated maps —
   they are supplied (one new endpoint, `crdtsArchive.setUsedSince`) and `pnpm gen:procedures` must leave them unchanged.
4. If TypeScript or a test complains, STOP and report the exact text.

## What the re-audit found, and what changes
- **R1 — a recorded assignment date was ignored when the person had joined after the previous holder left.**
  `tenuresOf`: when the Hub recorded the day a number was given, that day (never earlier than the join date) starts
  the person's time. Every giving is kept per person; a PAST holder keeps the one that fits their time. Dates that
  contradict each other overlap and those days are nobody's. Only when no day was recorded (assigned before Batch 74)
  is the join date used. New endpoint `crdtsArchive.setUsedSince` (HR, manager, admin, owner; audited) corrects the
  first day the present holder really used a number — the Hub knows the day the number was TYPED IN, which can be
  later. Saving a number that was typed in after the join date says so on screen. The check screen shows the dates
  in use per number and has the "Set real first day" control.
- **R2 — the reviewed version was a set of counts, and the repair built a second plan.** `planVersion` hashes the plan
  itself: every row's table and id, the label it leaves, the label / person it gets, the date that decided it, its
  outcome (moved / clash / already gone), the hand-over rows, and the count of nobody's records. The preview executes
  the same statements in a transaction and rolls back, so it shows clashes too. `independenceFix` passes the reviewed
  version into `refileNumber`, which executes, compares, writes the audit record and commits in ONE transaction — a
  different plan, or an audit record that cannot be written, commits nothing.
- **R3 — a commission with no earning month used the payment month.** On a number more than one person has held, a
  row with a missing or unreadable earning month is NOT saved (`earning_month_missing`, per row). The payment cycle
  must be a real month. The upload returns a reconciliation (`summary`: saved / held / not saved / ignored, with
  amounts, and whether they add up to the file), shown on the Commission page.
- **R4 — the portal still matched old commission rows by number.** Rows are read by the person's id (so they follow a
  number change); a row tied to someone else is never shown; a row tied to nobody is shown only while its number has
  had a single holder. The paid-salary match is by person too.
- **R7 (part)** — the repair reads who-held-what once, not per number. `everyKnownNumber` no longer swallows read errors.
- **R8** — `readWithinBudget`: a document that would not fit the zip is refused by its declared size, or the read is
  stopped when the budget is used up; it is never buffered whole first.
- **R9** — deleting the preferred payment method returns, from the same transaction, the method the Hub made
  preferred; the employee and the staff member are told which one (last four characters only) instead of "choose another".
- **R10** — behavioural tests: same counts with a different recipient, row or date; failed audit write; preview = apply.

Deliberately NOT changed: R5 (passwords shown to staff — owner decision 14 Dec), R6 (payment before/after in the audit
log — required by Batch 48 tests, owner's call; session-secret length — the platform's secret is shorter), and the
profile's adjustment read in R7 (a full read of a small table; unchanged behaviour mattered more). Section 6 of the
re-audit (review queue, escalation, employee notifications) is a design proposal for a new feature, not a defect.

## Rules that must survive
- Everything under "Rules that must survive" in Batches 30–74.
- The day a number was given, when recorded, starts the holder's time; the Hub never moves it earlier by itself.
- The repair commits only the exact plan that was reviewed, together with its audit record, or nothing.
- A commission the Hub cannot give to exactly one person is not saved and is shown to no employee.
- The portal reads money by the person, never by a reused number.

## Verify
A. Without a database: `pnpm install && pnpm check && pnpm test && pnpm build`
   - TypeScript 0 errors. Tests: 0 failed; passed = the Batch 74 count **plus 18** (1,869 here); skipped = Batch 74
     count plus 8 (125 here). Build succeeds. `pnpm gen:procedures` leaves the generated maps unchanged.
B. With a throwaway local MySQL 8 and an empty `tanis_it` database (never remote or production):
   `pnpm test:integration:setup && pnpm test:integration`, then `pnpm test:integration` a second time.
   - Expected both times: 122 passed, 3 skipped, 0 failed (11 files: 10 passed, 1 skipped). Two tests rename a table
     inside `tanis_it` and rename it back; their error lines on stderr are expected.

## Finish
Commit as "Batch 75: given day starts a holder's time; reviewed plan is the applied plan; commission earning month; portal by person".
Push to branch `batch-75`, never force-push, report the commit SHA and the totals of A and B, then merge into `main`.
