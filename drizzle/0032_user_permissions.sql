-- Batch 24: per-user module access control.
-- permissions JSON: ["*"] = full access, ["/payroll",...] = explicit, NULL = locked out.
ALTER TABLE users ADD COLUMN permissions JSON NULL;

-- Backfill: existing active-role users keep current access.
-- Owner bypasses permissions entirely. user/viewer stay locked (NULL).
UPDATE users SET permissions = '["*"]'
WHERE role IN ('admin', 'manager', 'hr', 'ops_manager', 'team_lead', 'finance', 'bd');
