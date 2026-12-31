import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';
import { BSON } from 'mongodb';
import { connect } from '../server/db.js';

const collections = [
  'users','rooms','members','messages','attachments','reactions','contacts','blocks','reports',
  'admins','audit','recovery_codes','admin_recovery_codes','message_bookmarks','polls','poll_options','poll_votes'
];
const counters = new Set(['users','rooms','messages','reports','audit']);
const path = process.argv[2];
if (!path) throw new Error('Provide an Open Chat Extended JSON export file.');
if (!process.env.MONGODB_DATABASE) throw new Error('Explicitly set MONGODB_DATABASE to an empty destination.');
const db = await connect();
try {
  for (const name of [...collections,'sessions','admin_sessions','push_subscriptions','counters']) {
    if (await db.count(name,{})) throw new Error('The destination already contains data. Use a fresh database.');
  }
  const input = createInterface({input:createReadStream(path),crlfDelay:Infinity});
  const totals = new Map();
  let batch = [];
  async function writeBatch() {
    await db.transaction(async () => {
      for (const {collection,record} of batch) {
        const { _id,...document } = record;
        if (collection === 'rooms' && document.pair == null) delete document.pair;
        await db.add(collection,document);
        if (counters.has(collection)) {
          if (!Number.isSafeInteger(document.id) || document.id < 1) throw new Error('Invalid numeric identifier.');
          await db.patch('counters',{_id:collection},{$max:{value:document.id}},{upsert:true});
        }
      }
    });
    batch = [];
  }
  for await (const line of input) {
    if (!line.trim()) continue;
    const entry = BSON.EJSON.parse(line);
    if (!collections.includes(entry?.collection) || !entry.record || Array.isArray(entry.record) || typeof entry.record !== 'object') {
      throw new Error('Invalid export record. Use a new destination when retrying a failed import.');
    }
    totals.set(entry.collection,(totals.get(entry.collection) ?? 0)+1);
    batch.push(entry);
    if (batch.length >= 100) await writeBatch();
  }
  if (batch.length) await writeBatch();
  for (const name of collections) {
    if (await db.count(name,{}) !== (totals.get(name) ?? 0)) throw new Error('Import totals differ from the export.');
  }
  console.log('Import complete. Verified collection totals:',Object.fromEntries(totals));
} finally { await db.close(); }
