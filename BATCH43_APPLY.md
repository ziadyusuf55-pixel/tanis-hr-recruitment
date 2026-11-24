# Batch 43 — Management Profiles page and appraisals

Base: `main` with Batch 42 applied ("Batch 42: Settings — page-by-page access, Management lists everyone"),
unchanged. If it is not there, STOP and report.

**One database change**: `drizzle/0041_appraisals.sql` creates one new table, `appraisals`. There is no database
access in the cloud session — do NOT try to run it. The owner runs it by hand before publishing. Until then the
appraisal lists show an error and everything else works.

## Apply
1. Unzip over the repo root. Replaces 8 files, adds 4:
   - replaced: `server/routers.ts`, `server/_core/modulePermissions.ts`, `drizzle/schema.ts`,
     `shared/procedurePages.generated.ts`, `client/src/App.tsx`, `client/src/components/DashboardLayout.tsx`,
     `client/src/lib/roleTabs.ts`, `client/src/pages/MyProfile.tsx`
   - added: `client/src/pages/ManagementProfiles.tsx`, `server/batch43Appraisals.test.ts`,
     `drizzle/0041_appraisals.sql`, `BATCH43_APPLY.md`
2. Delete `BATCH42_APPLY.md`.
3. Do not edit the supplied files. If TypeScript or a test complains, STOP and report the exact text.

## What changes (owner decisions 24 Nov 2026)
- **Management Profiles** (`/management-profiles`, under HR in the menu): everyone who is not an agent, searchable,
  each opening to their details, a link to the full profile, and their appraisals. Default page for HR, manager
  and system admin; not for team leads, finance, ops manager, BD or IT.
- **Appraisals** (`appraisals` router): `create` / `listFor` / `delete` for the owner, managers and HR, about
  management staff only. Nobody writes their own. Delete: the owner or the writer. The appraisal text is not
  copied to the audit log. `appraisals.mine` lets a staff login read ITS OWN (taken from the login only) on a new
  "My Appraisals" card on My Profile; it is a self-service call and does not open the other appraisal calls.

## Rules that must survive
- Everything under "Rules that must survive" in Batches 30–42.
- `appraisals.mine` must never accept an employee id; it must stay in `SELF_SERVICE_PROCEDURES`.
- Appraisals stay limited to management staff until the owner decides otherwise.

## Verify
`pnpm install && pnpm check && pnpm test && pnpm build`
- TypeScript: 0 errors. Tests: 0 failed; passed = the Batch 42 count **plus 14**; skipped unchanged. Build succeeds.

## Finish
Commit as "Batch 43: Management Profiles and appraisals". Push to branch `batch-43`, never force-push, report the
commit SHA and test totals, then merge into `main`.
