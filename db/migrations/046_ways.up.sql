-- One person with several connections. The same use may be reported through two of them: both rows stay, and the later one names the one it probably repeats, so that it counts once.
ALTER TABLE uses ADD COLUMN repeat_of text;
ALTER TABLE uses ADD FOREIGN KEY (org_id, repeat_of) REFERENCES uses(org_id, use_id);
-- Several agents may connect through one helper program. Which of them it is, as that program said at the sign-in: an id of site/agents.json, only to be shown.
ALTER TABLE connections ADD COLUMN agent text CHECK (agent ~ '^[a-z0-9-]{1,60}$');
