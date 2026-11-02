-- Batch 19: add targetClientId to candidates
ALTER TABLE candidates ADD COLUMN targetClientId INT NULL;
-- Index for filtering by client
ALTER TABLE candidates ADD INDEX idx_cand_target_client (targetClientId);
