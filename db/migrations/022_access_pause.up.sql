-- While this is on, only owners can enter the organization. A restore from backup switches it on, because
-- people removed and rights revoked after the backup come back with it and must be checked first.
ALTER TABLE orgs ADD COLUMN access_paused boolean NOT NULL DEFAULT false;
