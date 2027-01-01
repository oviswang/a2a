-- Since when this person's yes in the conversation is enough, on this connection, for facts, prices and rules too, and to choose between two that contradict each other. From here on people give one agreement,
-- on a page, and it sets this and the three before it. An agreement from before said that prices and company rules are still confirmed on a page. So nobody has this one until they agree again.
ALTER TABLE connections ADD COLUMN chat_rules_at timestamptz;
-- What an agent recorded on a person's yes in a conversation, where no submission says so (that one has by_chat): a waiting one put in force, a contradiction settled, an earlier version brought back, and what holds for finished work.
-- It says which version held from then on and which ones it stopped, so that whoever looks at any of them can see how it came about, and it counts towards the number of such yeses a day.
CREATE TABLE chat_decisions (
  org_id text NOT NULL, id bigint GENERATED ALWAYS AS IDENTITY, actor_id text NOT NULL,
  what text NOT NULL CHECK (what IN ('started', 'settled', 'went_back', 'past_work')),
  asset_id text NOT NULL, revision integer NOT NULL,
  stopped text[] NOT NULL DEFAULT '{}',
  at timestamptz NOT NULL,
  PRIMARY KEY (org_id, id),
  FOREIGN KEY (org_id, asset_id, revision) REFERENCES asset_versions(org_id, asset_id, revision)
);
SELECT isolate('chat_decisions', true);
CREATE INDEX chat_decisions_by ON chat_decisions (org_id, actor_id, at DESC);
CREATE INDEX chat_decisions_of ON chat_decisions (org_id, asset_id, revision);
