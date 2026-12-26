-- The records and the connections stay. Lost is only which use may be a repeat, and which agent stood behind a helper program.
ALTER TABLE connections DROP COLUMN agent;
ALTER TABLE uses DROP COLUMN repeat_of;
