CREATE TABLE attachments (
  message INTEGER PRIMARY KEY REFERENCES messages(id),
  owner INTEGER NOT NULL REFERENCES users(id),
  name TEXT NOT NULL, mime TEXT NOT NULL, size INTEGER NOT NULL,
  iv BLOB NOT NULL, tag BLOB NOT NULL, content BLOB NOT NULL
);
CREATE INDEX attachment_owner ON attachments(owner);
PRAGMA user_version=3;
