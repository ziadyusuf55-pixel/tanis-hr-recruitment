-- Batch 45 (owner decision 25 Nov 2026): an appraisal is held until released to the person.
-- SAFE TO RE-RUN: guarded. Adds one nullable column. Appraisals already saved become "held" until released.
SET @q = IF((SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'appraisals' AND COLUMN_NAME = 'releasedAt') = 0,
  'ALTER TABLE `appraisals` ADD COLUMN `releasedAt` BIGINT NULL', 'SELECT 1');
PREPARE s FROM @q;
EXECUTE s;
DEALLOCATE PREPARE s;
