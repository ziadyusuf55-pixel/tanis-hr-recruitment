-- 0031: Optional recruitment targets beneath the candidate's existing client tag.
-- Additive, nullable, guarded and re-runnable. No backfill or existing-row updates.
SET @q = IF((SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'candidates' AND COLUMN_NAME = 'targetCampaignId') = 0,
  'ALTER TABLE `candidates` ADD COLUMN `targetCampaignId` int NULL', 'SELECT 1');
PREPARE s FROM @q;
EXECUTE s;
DEALLOCATE PREPARE s;

SET @q = IF((SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'candidates' AND COLUMN_NAME = 'targetPositionId') = 0,
  'ALTER TABLE `candidates` ADD COLUMN `targetPositionId` int NULL', 'SELECT 1');
PREPARE s FROM @q;
EXECUTE s;
DEALLOCATE PREPARE s;
