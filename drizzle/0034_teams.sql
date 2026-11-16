-- Batch 27: Teams — grouping layer under campaigns.
-- Client → Campaign → Team → Agents
CREATE TABLE IF NOT EXISTS teams (
  id INT AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(255) NOT NULL,
  clientId INT,
  campaignId INT,
  minHeadcount INT NOT NULL DEFAULT 1,
  notes TEXT,
  isActive BOOLEAN NOT NULL DEFAULT true,
  createdAt TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL,
  updatedAt TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP NOT NULL,
  INDEX idx_teams_client (clientId),
  INDEX idx_teams_campaign (campaignId)
);

-- Add teamId to agents (nullable — existing agents stay unassigned)
ALTER TABLE workforce_agents ADD COLUMN teamId INT NULL;
ALTER TABLE workforce_agents ADD INDEX idx_wa_team (teamId);
