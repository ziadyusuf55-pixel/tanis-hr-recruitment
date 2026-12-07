# Batch 65 — My Profile: a save that saved nothing said "Profile updated"

Base: `main` whose latest commit is "Batch 64: security re-audit fixes (payroll and performance reads, overtime cancel)".
If the latest commit on `main` has any other title, STOP and report.

## Apply
1. Unzip over the repo root. Replaces 3 files, adds 2:
   - replaced: `server/routers.ts`, `client/src/pages/MyProfile.tsx`, `client/src/lib/i18n.ts`
   - added: `server/batch65.test.ts`, `BATCH65_APPLY.md`
2. Delete `BATCH64_APPLY.md`.
3. Do not edit the supplied files. There is NO database change in this batch.
4. If TypeScript or a test complains, STOP and report the exact text.

## What changes (owner report 7 Dec 2026: "it doesn't save")
- `employees.updateMyProfile` updated "the record whose login is mine". A login with NO employee record linked to
  it matched no row, and the page still said "Profile updated". It is now refused with the reason and what to do
  (Settings → Management links a login to a record). A login linked to several records is refused instead of
  overwriting all of them. The save goes to the one record by id, values are trimmed, an emptied box is cleared,
  an impossible date of birth is refused, and the save is audited (`own_profile_updated`, field names only).
- My Profile shows a notice and no editable boxes when the login has no employee record. A failed save stays on
  screen until closed. Arabic added for the notice and the four messages.

## Rules that must survive
- Everything under "Rules that must survive" in Batches 30–64.
- A save never reports success when no row was written.

## Verify
`pnpm install && pnpm check && pnpm test && pnpm build`
- TypeScript: 0 errors. Tests: 0 failed; passed = the Batch 64 count **plus 5**; skipped unchanged. Build succeeds.
- `pnpm gen:procedures` must leave `shared/procedurePages.generated.ts` unchanged (it is not in this zip).

## Finish
Commit as "Batch 65: My Profile save tells the truth". Push to branch `batch-65`, never force-push, report the
commit SHA and test totals, then merge into `main`.
