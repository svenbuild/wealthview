-- The name the user gave an account; NULL: the one its source gives it, which stays what mails and the feed know it by.
ALTER TABLE account ADD COLUMN label TEXT;
