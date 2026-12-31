CREATE TABLE push_subscriptions (
  session TEXT PRIMARY KEY REFERENCES sessions(token) ON DELETE CASCADE,
  endpoint TEXT NOT NULL UNIQUE,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL
);
PRAGMA user_version=5;
