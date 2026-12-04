-- Batch 60 (owner decision 3 Dec 2026): "Admin (office support)" becomes a Hub login that opens My Profile only.
-- Adds one value to the list of roles; nothing existing changes. Safe to run more than once.
ALTER TABLE users MODIFY COLUMN role ENUM('user','admin','owner','manager','hr','ops_manager','team_lead','finance','bd','viewer','it','office_admin') NOT NULL DEFAULT 'user';
