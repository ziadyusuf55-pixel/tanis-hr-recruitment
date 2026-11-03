-- Batch 20b: add autoClosedAt to agent_aux_logs and agent_shifts
-- Tracks when an entry was auto-closed so admins can review and correct.
ALTER TABLE agent_aux_logs ADD COLUMN autoClosedAt BIGINT NULL;
ALTER TABLE agent_shifts ADD COLUMN autoClosedAt BIGINT NULL;
