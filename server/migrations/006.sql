CREATE TABLE message_bookmarks (
  user_id INTEGER NOT NULL REFERENCES users(id),
  message INTEGER NOT NULL REFERENCES messages(id),
  note TEXT NOT NULL DEFAULT '',
  created INTEGER NOT NULL,
  PRIMARY KEY(user_id,message)
);
CREATE INDEX bookmark_feed ON message_bookmarks(user_id,created DESC,message DESC);
CREATE TABLE polls (
  message INTEGER PRIMARY KEY REFERENCES messages(id),
  multiple INTEGER NOT NULL CHECK(multiple IN (0,1)),
  anonymous INTEGER NOT NULL CHECK(anonymous IN (0,1)),
  closes INTEGER,
  closed INTEGER
);
CREATE TABLE poll_options (
  message INTEGER NOT NULL REFERENCES polls(message),
  position INTEGER NOT NULL,
  label TEXT NOT NULL,
  PRIMARY KEY(message,position)
);
CREATE TABLE poll_votes (
  message INTEGER NOT NULL,
  position INTEGER NOT NULL,
  voter INTEGER NOT NULL REFERENCES users(id),
  PRIMARY KEY(message,position,voter),
  FOREIGN KEY(message,position) REFERENCES poll_options(message,position)
);
ALTER TABLE rooms ADD COLUMN pinned_message INTEGER REFERENCES messages(id);
PRAGMA user_version=6;
