CREATE TABLE users (
  id INTEGER PRIMARY KEY, username TEXT NOT NULL UNIQUE,
  password TEXT NOT NULL, display TEXT NOT NULL DEFAULT '',
  bio TEXT NOT NULL DEFAULT '', theme TEXT NOT NULL DEFAULT 'system',
  suspended INTEGER NOT NULL DEFAULT 0, created INTEGER NOT NULL
);
CREATE TABLE sessions (
  token TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id),
  created INTEGER NOT NULL, expires INTEGER NOT NULL, device TEXT NOT NULL
);
CREATE INDEX session_user ON sessions(user_id);
CREATE TABLE rooms (
  id INTEGER PRIMARY KEY, type TEXT NOT NULL CHECK(type IN ('direct','group','channel')),
  name TEXT NOT NULL DEFAULT '', description TEXT NOT NULL DEFAULT '',
  public INTEGER NOT NULL DEFAULT 0, owner INTEGER REFERENCES users(id), pair TEXT UNIQUE
);
CREATE TABLE members (
  room INTEGER REFERENCES rooms(id), user_id INTEGER REFERENCES users(id),
  role TEXT NOT NULL DEFAULT 'member', seen INTEGER NOT NULL DEFAULT 0,
  archived INTEGER NOT NULL DEFAULT 0, muted INTEGER NOT NULL DEFAULT 0,
  pinned INTEGER NOT NULL DEFAULT 0, draft TEXT NOT NULL DEFAULT '',
  PRIMARY KEY(room,user_id)
);
CREATE INDEX member_user ON members(user_id,room);
CREATE TABLE messages (
  id INTEGER PRIMARY KEY, room INTEGER NOT NULL REFERENCES rooms(id),
  sender INTEGER NOT NULL REFERENCES users(id), nonce TEXT NOT NULL,
  body TEXT NOT NULL, sent INTEGER NOT NULL, edited INTEGER, deleted INTEGER,
  reply INTEGER REFERENCES messages(id),
  UNIQUE(sender, nonce)
);
CREATE INDEX message_room ON messages(room,id);
CREATE TABLE reactions (
  message INTEGER REFERENCES messages(id), user_id INTEGER REFERENCES users(id), emoji TEXT,
  PRIMARY KEY(message,user_id,emoji)
);
CREATE TABLE blocks (
  actor INTEGER REFERENCES users(id), target INTEGER REFERENCES users(id), PRIMARY KEY(actor,target)
);
CREATE TABLE contacts (
  actor INTEGER REFERENCES users(id), target INTEGER REFERENCES users(id), PRIMARY KEY(actor,target)
);
CREATE TABLE reports (
  id INTEGER PRIMARY KEY, actor INTEGER NOT NULL REFERENCES users(id),
  target INTEGER NOT NULL REFERENCES users(id), reason TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'Pending', created INTEGER NOT NULL
);
CREATE TABLE admins (username TEXT PRIMARY KEY, password TEXT NOT NULL);
CREATE TABLE admin_sessions (token TEXT PRIMARY KEY, username TEXT REFERENCES admins(username), expires INTEGER NOT NULL);
CREATE TABLE audit (id INTEGER PRIMARY KEY, actor TEXT NOT NULL, action TEXT NOT NULL, target TEXT NOT NULL, created INTEGER NOT NULL);
PRAGMA user_version=1;
