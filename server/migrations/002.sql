CREATE TABLE recovery_codes (
  digest TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id)
);
CREATE INDEX recovery_user ON recovery_codes(user_id);
PRAGMA user_version=2;
