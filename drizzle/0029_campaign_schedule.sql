-- Batch 22: add schedule JSON column to campaigns for Live Operations.
-- Stores shift start/end times, break windows, and grace period per campaign.
ALTER TABLE campaigns ADD COLUMN schedule JSON NULL;
