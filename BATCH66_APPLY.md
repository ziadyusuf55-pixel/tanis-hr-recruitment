# Batch 66 — late arrival / early departure requests: approved = excused, 14 days back

Base: `main` whose latest commit is "Batch 65: My Profile save tells the truth".
If the latest commit on `main` has any other title, STOP and report.

## Apply
1. Unzip over the repo root. Replaces 3 files, adds 3:
   - replaced: `server/routers.ts`, `client/src/pages/AgentPortal.tsx`, `client/src/pages/Requests.tsx`
   - added: `shared/attendanceExcuse.ts`, `server/batch66.test.ts`, `BATCH66_APPLY.md`
2. Delete `BATCH65_APPLY.md`.
3. Do not edit the supplied files. There is NO database change in this batch.
4. If TypeScript or a test complains, STOP and report the exact text.

## What changes (owner decisions 10 Dec 2026)
- **Approved = excused.** Approving a late-arrival / early-departure request records the lateness as EXCUSED: the
  attendance record's note starts with `[excused · request #N]`. Excused records stay on file and are skipped by
  the three places that count lateness (monthly adherence list, the attendance summary count, the late / early
  minutes in the time export). If the day already has a record, that record becomes excused.
- **Taking an approval back** (Resolved → anything else) removes the excuse this request gave and says so.
- **14 days.** A request can be filed up to 14 days back and 14 days ahead (server and date box).
- **Who decides is unchanged** (HR, manager, ops manager, any team lead) — except nobody decides their own.
- **Minutes across midnight** are counted the short way round the clock (end 01:00, left 23:30 = 90, was 0).
- Refused at filing: missing times, an arrival that is not late / a departure that is not early, and a second
  live request for the same day and kind.

## Rules that must survive
- Everything under "Rules that must survive" in Batches 30–65.
- Whether lateness counts is asked through `isExcused(note)`; a new place that counts attendance exceptions must
  skip excused ones.
- Nothing here touches payroll.

## Verify
`pnpm install && pnpm check && pnpm test && pnpm build`
- TypeScript: 0 errors. Tests: 0 failed; passed = the Batch 65 count **plus 15**; skipped unchanged. Build succeeds.
- `pnpm gen:procedures` must leave `shared/procedurePages.generated.ts` unchanged (it is not in this zip).

## Finish
Commit as "Batch 66: approved lateness is excused, 14-day window". Push to branch `batch-66`, never force-push,
report the commit SHA and test totals, then merge into `main`.
