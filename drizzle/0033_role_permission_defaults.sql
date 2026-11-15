-- Batch 26: per-role permission defaults.
-- When the owner assigns a role, the user auto-gets these default permissions.
CREATE TABLE IF NOT EXISTS role_permission_defaults (
  role VARCHAR(20) PRIMARY KEY,
  permissions JSON NOT NULL,
  updatedAt TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP NOT NULL
);

-- Seed with current ROLE_PATHS values
INSERT INTO role_permission_defaults (role, permissions) VALUES
('admin', '["*"]'),
('manager', '["*"]'),
('hr', '["/","/candidates","/performance-reports","/agent-profiles","/leave-management","/academy","/contracts","/former-agents","/payroll","/commission","/payment-preferences","/advances","/all-documents","/coaching-admin","/requests","/training","/business-development","/my-profile","/time-tracking","/management-aux"]'),
('ops_manager', '["/","/operations","/former-agents","/adherence","/quality","/coaching-admin","/client-logouts","/cycle-tracker","/ot","/performance","/performance-reports","/clients","/training","/requests","/business-development","/my-profile","/time-tracking","/management-aux","/leave-management","/agent-profiles"]'),
('team_lead', '["/","/operations","/former-agents","/adherence","/quality","/coaching-admin","/client-logouts","/cycle-tracker","/ot","/performance","/candidates","/performance-reports","/agent-profiles","/leave-management","/academy","/contracts","/requests","/training","/business-development","/my-profile","/time-tracking"]'),
('finance', '["/","/operations","/former-agents","/adherence","/quality","/coaching-admin","/client-logouts","/cycle-tracker","/ot","/performance","/payroll","/commission","/payment-preferences","/advances","/my-profile","/time-tracking"]'),
('bd', '["/business-development","/operations","/former-agents","/adherence","/quality","/coaching-admin","/client-logouts","/cycle-tracker","/ot","/performance","/my-profile"]');
