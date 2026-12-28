-- Since when this person's yes in the conversation is enough, on this connection, to answer a question, to ask back and to send a proposal back. They agreed to it on a page, apart from chat_yes_at.
ALTER TABLE connections ADD COLUMN chat_steps_at timestamptz;
-- Said in the conversation and recorded by the agent, not pressed on a page. Whoever reads it is told so.
ALTER TABLE question_events ADD COLUMN by_chat boolean NOT NULL DEFAULT false;
ALTER TABLE submissions ADD COLUMN resolved_by_chat boolean NOT NULL DEFAULT false;
