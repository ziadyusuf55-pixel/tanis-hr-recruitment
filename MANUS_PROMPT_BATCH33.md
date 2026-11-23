# Batch 33 — security and privacy (audit of 23 Nov 2026: A02, A04, A06, A12, A14, A15)

Base: `main` at `5658e87f` (Batch 32). If `main` has moved, STOP and report the new SHA; do not merge by hand.
No migration. No production data is changed.

## Apply
1. Unzip this archive over the repo root. It replaces 9 files and adds 7:
   - replaced: `package.json`, `pnpm-lock.yaml`, `server/routers.ts`, `server/payments.ts`, `server/audit.ts`,
     `server/_core/trpc.ts`, `server/_core/index.ts`, `server/_core/httpGuards.ts`, `server/batch31ManagementPay.test.ts`
   - added: `server/_core/modulePermissions.ts`, `server/_core/safeError.ts`, `shared/procedurePages.generated.ts`,
     `server/tools/procedurePages.ts`, `server/tools/genProcedurePages.ts`, `server/batch33Security.test.ts`, `MANUS_PROMPT_BATCH33.md`
2. Delete `MANUS_PROMPT_BATCH32.md`.
3. Run `pnpm install --frozen-lockfile` — the lockfile moves four packages (see A15). Do NOT reuse the old node_modules.
4. Do not edit the replaced files. If TypeScript or a test complains, STOP and report the exact text instead of fixing it.

## What changes
- **A02 — page permissions are enforced on the server.** A staff member with an explicit list of pages may call a
  procedure only if they may open at least one page that uses it (role check still applies on top). The page→procedure
  map is generated from the client source: `shared/procedurePages.generated.ts`, rebuilt by `pnpm gen:procedures`.
  A test fails when that file is stale — **if any later change adds or moves a `trpc.x.y` call in a page, run
  `pnpm gen:procedures` and commit the result.** Owner and `["*"]` are unrestricted; `null` stays locked out;
  the signed-in shell (auth.me, notification counts, search) is never page-restricted.
  Emergency switch: environment `MODULE_PERMISSIONS_ENFORCEMENT=off` restores the old menu-only behaviour.
- **A04 — deleting a payroll month** now checks and deletes inside one transaction on locked rows, by id only.
- **A06 — a reused bulk-payment key with a changed amount** is refused instead of being reported as a replay.
- **A12 — `/api/upload-doc`** refuses unassigned (`user`), removed (`viewer`) and revoked (`permissions = null`) logins.
- **A14 — logs.** A failed query's bound values are never written: the tRPC error hook, the audit writer, and every
  `console.error` / `console.warn` argument are reduced to a database error code (`server/_core/safeError.ts`).
- **A15 — dependencies.** `zod` 4.6.7, `body-parser` 1.20.9, `qs` 6.16.2, `follow-redirects` 1.16.3. Nothing else moves.

## Rules that must survive (do not "fix" these back)
- Everything under "Rules that must survive" in Batches 30–32.
- `moduleAccessAllowed`: a procedure that no staff page uses falls back to its router's pages; a router no staff page
  touches is left to its role check. Do not turn "not listed" into "refused".
- The page rule never replaces a role check; both must pass.

## Verify
`pnpm check && pnpm test && pnpm build && pnpm audit --prod`
- TypeScript: 0 errors.
- Tests: 0 failed. The passed count is the Batch 32 count **plus 25** (the new file has 25 tests); skipped is unchanged.
- Build succeeds.
- `pnpm audit --prod`: **no known vulnerabilities** (the four earlier advisories are closed by this batch).

## Read-only production check to include in the report (no writes)
List how many users have each kind of `permissions` value: `["*"]`, an explicit list, an empty list `[]`, and NULL,
grouped by role. This tells the owner who the page rule will actually restrict.

## Finish
Commit as "Batch 33: server-side page permissions + security fixes", push to `main` (never force-push), save a
checkpoint and STOP. The owner presses Publish.

## Report back
The commit SHA, the test totals, the audit result, and the permissions count above.
