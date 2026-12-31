-- A request to one colleague: for a promise that only this person can make, or something that only they have. It is for the two of them and for one matter; it is no method and no rule.
-- asker_since and to_since are the membership (joined_at) in which it was asked: whoever has left, or left and came back, has nothing to do with it any more.
CREATE TABLE requests (
  org_id text NOT NULL, request_id text NOT NULL,
  asker_id text NOT NULL, asker_since timestamptz NOT NULL,
  to_id text NOT NULL, to_since timestamptz NOT NULL,
  task_kind text, text text,                     -- both gone once it is taken back
  answer_by timestamptz,
  status text NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'agreed', 'declined', 'answered', 'other_person', 'withdrawn')),
  answer text, other_id text,                    -- other_id: whom the receiver named; nothing was passed on to them
  by_chat boolean NOT NULL DEFAULT false,        -- of the answer: an agent recorded it in a conversation
  version integer NOT NULL DEFAULT 1,
  asker_heard integer NOT NULL DEFAULT 0,        -- how far the asker has looked at what became of it, see markOf() in packages/domain/requests.ts
  created_at timestamptz NOT NULL, answered_at timestamptz,
  PRIMARY KEY (org_id, request_id),
  CHECK (asker_id <> to_id),
  CHECK (status <> 'withdrawn' OR (text IS NULL AND answer IS NULL AND other_id IS NULL AND task_kind IS NULL)),
  CHECK (status = 'withdrawn' OR text IS NOT NULL),
  CHECK (status = 'withdrawn' OR (status = 'waiting') = (answered_at IS NULL)),
  CHECK (status = 'withdrawn' OR (status = 'other_person') = (other_id IS NOT NULL)),
  FOREIGN KEY (org_id, asker_id) REFERENCES memberships(org_id, user_id) ON DELETE CASCADE,
  FOREIGN KEY (org_id, to_id) REFERENCES memberships(org_id, user_id) ON DELETE CASCADE,
  FOREIGN KEY (org_id, other_id) REFERENCES memberships(org_id, user_id)
);
SELECT isolate('requests');
CREATE INDEX requests_asker ON requests (org_id, asker_id, created_at);
CREATE INDEX requests_to ON requests (org_id, to_id) WHERE status <> 'withdrawn';

-- The chain: who did what when. Never any words.
CREATE TABLE request_events (
  org_id text NOT NULL, id bigint GENERATED ALWAYS AS IDENTITY, request_id text NOT NULL, actor_id text NOT NULL,
  action text NOT NULL CHECK (action IN ('asked', 'read', 'answered', 'changed', 'heard', 'withdrawn')),    -- read: by the receiver; heard: the asker looked at the answer
  by_chat boolean NOT NULL DEFAULT false, at timestamptz NOT NULL,
  PRIMARY KEY (org_id, id),
  FOREIGN KEY (org_id, request_id) REFERENCES requests(org_id, request_id) ON DELETE CASCADE
);
SELECT isolate('request_events', true);
CREATE INDEX request_events_of ON request_events (org_id, request_id, id);
CREATE INDEX request_events_by ON request_events (org_id, actor_id, at) WHERE by_chat;

-- Whether members may ask one another here. Only an owner switches it on.
ALTER TABLE orgs ADD COLUMN ask_colleagues boolean NOT NULL DEFAULT false;
-- When the person agreed that their yes in a conversation is enough to send one and to answer one, for this connection. Apart from the consent for answering questions, which said nothing of this.
ALTER TABLE connections ADD COLUMN chat_asks_at timestamptz;
