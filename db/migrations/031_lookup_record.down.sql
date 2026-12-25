-- The history is lost. What each connection may do now stays, because that is a column of its own.
ALTER TABLE invitations DROP COLUMN inviter_email;
DROP TABLE lookup_agreements;
