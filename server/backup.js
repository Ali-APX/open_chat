import { DatabaseSync, backup } from 'node:sqlite';
import { closeSync,openSync,unlinkSync } from 'node:fs';

const source = process.env.DATABASE_PATH ?? './data/chat.sqlite';
const destination = process.argv[2];
if (!destination) throw new Error('Provide a new destination file in a protected backup directory.');

const database = new DatabaseSync(source,{readOnly:true});
let created = false;
try {
  const descriptor = openSync(destination,'wx',0o600);
  created = true;
  closeSync(descriptor);
  await backup(database,destination);
  const check = new DatabaseSync(destination,{readOnly:true});
  try {
    if (check.prepare('PRAGMA integrity_check').get().integrity_check !== 'ok') throw new Error('Backup integrity check failed.');
  } finally { check.close(); }
} catch (error) {
  if (created) unlinkSync(destination);
  throw error;
} finally { database.close(); }
console.log('SQLite backup created and integrity checked.');
