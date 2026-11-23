-- Batch 38 (owner decision 23 Nov 2026): an IT Hub role, and two new employee positions.
--   users.role            + 'it'            a login that opens My Profile and Management AUX only
--   employeeType          + 'it'            the IT position
--                         + 'office_admin'  "Admin" = office support staff; has NO Hub access
-- Both statements only ADD values to a list; they are safe to run more than once.
ALTER TABLE users MODIFY COLUMN role ENUM('user','admin','owner','manager','hr','ops_manager','team_lead','finance','bd','viewer','it') NOT NULL DEFAULT 'user';
ALTER TABLE workforce_agents MODIFY COLUMN employeeType ENUM('agent','team_lead','manager','hr','ops_manager','finance','admin','it','office_admin') NOT NULL DEFAULT 'agent';
