ALTER TABLE admins ADD COLUMN mfa_secret TEXT;
ALTER TABLE admins ADD COLUMN last_totp_step INTEGER NOT NULL DEFAULT -1;
CREATE TABLE admin_recovery_codes (
  username TEXT NOT NULL REFERENCES admins(username) ON DELETE CASCADE,
  digest TEXT NOT NULL,
  PRIMARY KEY(username,digest)
);
DELETE FROM admin_sessions;
PRAGMA user_version=4;
