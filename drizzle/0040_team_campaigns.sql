-- Batch 41 (owner decision 24 Nov 2026): a team belongs to the client and can be given several campaigns.
-- SAFE TO RE-RUN: guarded. Adds one nullable column; changes no rows.
SET @q = IF((SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'teams' AND COLUMN_NAME = 'campaignIds') = 0,
  'ALTER TABLE `teams` ADD COLUMN `campaignIds` JSON NULL', 'SELECT 1');
PREPARE s FROM @q;
EXECUTE s;
DEALLOCATE PREPARE s;
