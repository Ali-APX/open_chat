import { DatabaseSync } from 'node:sqlite';
import { readFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export function connect(path) {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(path);
  db.exec('PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000');
  const migrations = ['001.sql','002.sql','003.sql','004.sql','005.sql','006.sql'];
  if (db.prepare('PRAGMA user_version').get().user_version < migrations.length) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const current = db.prepare('PRAGMA user_version').get().user_version;
      for (const migration of migrations.slice(current)) {
        db.exec(readFileSync(new URL('./migrations/' + migration, import.meta.url), 'utf8'));
      }
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }
  return db;
}

export function statements(db) {
  return {
    one: (sql, ...args) => db.prepare(sql).get(...args),
    all: (sql, ...args) => db.prepare(sql).all(...args),
    run: (sql, ...args) => db.prepare(sql).run(...args),
    transaction(operation) {
      db.exec('BEGIN IMMEDIATE');
      try {
        const result = operation();
        db.exec('COMMIT');
        return result;
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    }
  };
}
