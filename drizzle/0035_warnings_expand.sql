-- Batch 29: expand warning types.
ALTER TABLE agent_warnings MODIFY COLUMN warningType ENUM('verbal','written','final','investigation','deduction') NOT NULL;
