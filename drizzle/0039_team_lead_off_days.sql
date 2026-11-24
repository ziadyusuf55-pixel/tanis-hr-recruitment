-- Batch 39 (owner decision 23 Nov 2026): each team has its own team lead and weekly off days.
-- SAFE TO RE-RUN: every statement is guarded (see 0017 for the pattern). Adds three nullable columns; changes no rows.
SET @q = IF((SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'teams' AND COLUMN_NAME = 'teamLeader') = 0,
  'ALTER TABLE `teams` ADD COLUMN `teamLeader` VARCHAR(255) NULL', 'SELECT 1');
PREPARE s FROM @q;
EXECUTE s;
DEALLOCATE PREPARE s;
SET @q = IF((SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'teams' AND COLUMN_NAME = 'offDay1') = 0,
  'ALTER TABLE `teams` ADD COLUMN `offDay1` INT NULL', 'SELECT 1');
PREPARE s FROM @q;
EXECUTE s;
DEALLOCATE PREPARE s;
SET @q = IF((SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'teams' AND COLUMN_NAME = 'offDay2') = 0,
  'ALTER TABLE `teams` ADD COLUMN `offDay2` INT NULL', 'SELECT 1');
PREPARE s FROM @q;
EXECUTE s;
DEALLOCATE PREPARE s;
