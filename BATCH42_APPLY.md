# Batch 42 — Settings, second part: page-by-page access, Management lists everyone

Base: `main` at `ac5b95a` ("Batch 41: client-level teams — Tanis, HTG, MEM boxes"). If `main` is anywhere else,
STOP and report. No migration. No production data is changed.

## Apply
1. Unzip over the repo root. Replaces 5 files, adds 3:
   - replaced: `server/routers.ts`, `client/src/pages/Settings.tsx`, `client/src/lib/roleTabs.ts`,
     `server/batch26.test.ts`, `server/batch28Audit.test.ts`
   - added: `client/src/components/PagePicker.tsx`, `server/batch42SettingsPages.test.ts`, `BATCH42_APPLY.md`
2. Delete `BATCH41_APPLY.md`.
3. Do not edit the supplied files. If TypeScript or a test complains, STOP and report the exact text.

## What changes
- **Page-by-page ticks (S09).** Role Access Defaults and each person's access use one picker: every page has its
  own tick inside its group, the group tick shows a "some" state, and My Profile can never be removed.
- **Per-person access is labelled as an exception** ("Customise pages for this person"); roles are the normal way.
- **Management lists everyone (S05).** Staff logins that have no employee record are shown with a position picker
  and "Create employee record", which creates the record already linked. `employees.addManagement` accepts an
  optional `openId`; linking there is HR / owner / system admin only and uses the same checks as Link a login.
- **Admin Accounts (S06)** moves under a collapsed "Advanced" section. Nothing is deleted.
- **Security card (S11)** now says it is a reference list, not a live check.

## Rules that must survive
- Everything under "Rules that must survive" in Batches 30–41.
- My Profile is always on; ticking pages must never produce an empty list or `null`.
- One login ↔ one employee record, including when the record is created from the Management card.

## Verify
`pnpm install && pnpm check && pnpm test && pnpm build`
- TypeScript: 0 errors. Tests: 0 failed; passed = the Batch 41 count **plus 15**; skipped unchanged. Build succeeds.

## Finish
Commit as "Batch 42: Settings — page-by-page access, Management lists everyone". Push to branch `batch-42`, never
force-push, report the commit SHA and test totals, then merge into `main`.
