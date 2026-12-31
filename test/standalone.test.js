import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { MongoClient } from 'mongodb';
import { test } from 'node:test';
import { connect } from '../server/db.js';
import { recoverStandalone } from '../server/standalone-db.js';

test('standalone rollback, exclusive ownership, and offline crash recovery',async t => {
  const uri = process.env.MONGODB_TEST_URI ?? 'mongodb://127.0.0.1:27017/?replicaSet=openchat';
  const client = await new MongoClient(uri).connect();
  const database = 'open_chat_standalone_'+randomUUID().replaceAll('-','');
  const raw = client.db(database);
  let db;
  t.after(async () => {
    try {
      await db?.close();
      await raw.dropDatabase();
    } finally { await client.close(); }
  });
  const topology = await raw.command({hello:1});
  if (topology.setName || topology.msg === 'isdbgrid') {
    t.skip('Requires a standalone MongoDB instance');
    return;
  }
  db = await connect({uri,database});

  await db.add('records',{_id:'existing',value:'before'});
  await assert.rejects(db.transaction(async () => {
    await db.patch('records',{_id:'existing'},{$set:{value:'after'}});
    await db.add('records',{_id:'created',value:'new'});
    await db.remove('records',{_id:'existing'});
    throw new Error('injected failure');
  }),/injected failure/);
  assert.deepEqual(await db.find('records',{_id:'existing'}),{value:'before'});
  assert.equal(await db.find('records',{_id:'created'}),null);
  await db.close();
  db = null;

  // Persist the same journal and data state an interrupted process leaves behind.
  await raw.collection('_standalone_lock').insertOne({_id:'application',owner:'stopped-instance',batch:'interrupted'});
  await raw.collection('_undo_entries').insertOne({
    batch:'interrupted',sequence:0,collection:'records',document:'existing',before:{_id:'existing',value:'before'}
  });
  await raw.collection('records').updateOne({_id:'existing'},{$set:{value:'interrupted'}});
  await raw.collection('_standalone_lock').updateOne({_id:'application'},{$set:{leaseUntil:new Date(0)}});
  await assert.rejects(connect({uri,database}),/unfinished write/);
  await recoverStandalone(raw);
  db = await connect({uri,database});
  assert.deepEqual(await db.find('records',{_id:'existing'}),{value:'before'});

  // Simulate an idle owner losing its lease before a second process starts.
  const previous = db;
  try {
    await raw.collection('_standalone_lock').updateOne({_id:'application'},{$set:{leaseUntil:new Date(0)}});
    db = await connect({uri,database});
    await assert.rejects(previous.add('records',{_id:'stale-writer'}),/lease was lost/);
    await db.add('records',{_id:'new-owner'});
    assert.equal(await db.find('records',{_id:'stale-writer'}),null);
  } finally { await previous.close(); }
});
