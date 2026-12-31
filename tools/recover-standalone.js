import { MongoClient } from 'mongodb';
import { recoverStandalone } from '../server/standalone-db.js';

const {MONGODB_URI,MONGODB_DATABASE} = process.env;
if (!process.argv.includes('--all-instances-stopped') || !MONGODB_URI || !MONGODB_DATABASE) {
  throw new Error('Set MONGODB_URI and MONGODB_DATABASE. Stop all Open Chat instances and pass --all-instances-stopped.');
}
const client = new MongoClient(MONGODB_URI,{promoteBuffers:true});
try {
  await client.connect();
  const db = client.db(MONGODB_DATABASE);
  const hello = await db.command({hello:1});
  if (hello.setName || hello.isreplicaset || hello.msg === 'isdbgrid') throw new Error('Recovery is only for standalone MongoDB.');
  await recoverStandalone(db);
  console.log('Standalone recovery complete. You can start one Open Chat instance.');
} finally { await client.close(); }
