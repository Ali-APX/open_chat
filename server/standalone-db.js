import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { ObjectId } from 'mongodb';

const durable = {writeConcern:{w:1,j:true}};
const gateId = 'application';
const leaseMs = 20_000;
const expiry = {$add:['$$NOW',leaseMs]};
const activeLease = {$expr:{$gt:['$leaseUntil','$$NOW']}};

async function acquire(locks,gate) {
  const started = Date.now();
  do {
    // Older versions did not write an expiry. Give an idle legacy owner a grace period.
    await locks.updateOne({_id:gateId,batch:null,leaseUntil:{$exists:false}},[{$set:{leaseUntil:expiry}}],durable);
    try {
      const claim = [{$set:{owner:gate.owner,batch:null,leaseUntil:expiry}}];
      const result = await locks.updateOne({
        _id:gateId,batch:null,$expr:{$lte:['$leaseUntil','$$NOW']}
      },claim,durable);
      if (!result.matchedCount) await locks.updateOne(gate,claim,{...durable,upsert:true});
      return;
    } catch (error) {
      if (error.code !== 11000) throw error;
      const lock = await locks.findOne({_id:gateId});
      if (lock?.batch != null) {
        throw new Error('Standalone database is already locked by an unfinished write. Stop all Open Chat instances before running npm run recover:standalone.');
      }
      await delay(500);
    }
  } while (Date.now()-started < leaseMs+2000);
  throw new Error('Standalone database is already locked by an active instance. Stop the previous Open Chat instance before deploying.');
}

async function undo(db,batch) {
  const entries = db.collection('_undo_entries');
  for await (const entry of entries.find({batch}).sort({sequence:-1})) {
    const collection = db.collection(entry.collection);
    if (entry.before === null) await collection.deleteOne({_id:entry.document},durable);
    else await collection.replaceOne({_id:entry.document},entry.before,{...durable,upsert:true});
    await entries.deleteOne({_id:entry._id},durable);
  }
}

// Run only after every Open Chat process using this database has stopped.
export async function recoverStandalone(db) {
  const locks = db.collection('_standalone_lock');
  const lock = await locks.findOne({_id:gateId});
  if (!lock) return;
  if (lock.batch) await undo(db,lock.batch);
  await locks.deleteOne({_id:gateId,owner:lock.owner},durable);
}

export async function standalone(db,client) {
  const locks = db.collection('_standalone_lock');
  const entries = db.collection('_undo_entries');
  const owner = randomUUID();
  const gate = {_id:gateId,owner};
  await acquire(locks,gate);
  try {
    await entries.createIndex({batch:1,sequence:-1});
  } catch (error) {
    await locks.deleteOne(gate,durable);
    throw error;
  }

  const context = new AsyncLocalStorage();
  let tail = Promise.resolve();
  let stopped = false;
  let uncertain = false;
  let leaseLost = false;
  let renewal;
  const timer = setInterval(() => {
    if (renewal || stopped || leaseLost) return;
    renewal = locks.updateOne({...gate,...activeLease},[{$set:{leaseUntil:expiry}}],durable)
      .then(result => { if (!result.matchedCount) leaseLost = true; })
      .catch(() => { /* An active batch stays protected even if renewal fails. */ })
      .finally(() => { renewal = null; });
  },5000);
  timer.unref();

  function serialize(operation) {
    if (context.getStore()) return operation();
    if (stopped) return Promise.reject(new Error('Standalone database is closing.'));
    const task = tail.then(() => {
      if (leaseLost) throw new Error('Standalone database lease was lost. Restart this instance.');
      if (uncertain) throw new Error('Standalone database needs offline recovery.');
      return operation();
    });
    tail = task.catch(() => {});
    return task;
  }

  async function clearBatch(batch) {
    const result = await locks.updateOne({...gate,batch},{$set:{batch:null}},durable);
    if (!result.matchedCount) throw new Error('Standalone lock was lost while completing a write.');
  }

  function transaction(operation) {
    if (context.getStore()) return operation();
    return serialize(async () => {
      const batch = randomUUID();
      let result;
      uncertain = true;
      const resultOfClaim = await locks.updateOne({...gate,batch:null,...activeLease},{$set:{batch}},durable);
      if (!resultOfClaim.matchedCount) {
        uncertain = false;
        leaseLost = true;
        throw new Error('Standalone database lease was lost before the write began.');
      }
      try {
        result = await context.run({batch,sequence:0},operation);
      } catch (error) {
        await undo(db,batch);
        await clearBatch(batch);
        uncertain = false;
        await entries.deleteMany({batch},durable).catch(() => {});
        throw error;
      }
      // A failure here can mean the commit persisted but its acknowledgement was lost.
      // Keep the lock and let offline recovery consult the durable marker.
      await clearBatch(batch);
      uncertain = false;
      await entries.deleteMany({batch},durable).catch(() => {});
      return result;
    });
  }

  async function remember(collection,document,before) {
    const state = context.getStore();
    await entries.insertOne({batch:state.batch,sequence:state.sequence++,collection,document,before},durable);
  }

  const col = name => db.collection(name);
  return {
    find: (name,filter,options) => serialize(() => col(name).findOne(filter,{projection:{_id:0},...options})),
    list: (name,filter,options) => serialize(() => col(name).find(filter,{projection:{_id:0},...options}).toArray()),
    count: (name,filter) => serialize(() => col(name).countDocuments(filter)),
    aggregate: (name,pipeline) => serialize(() => col(name).aggregate(pipeline).toArray()),
    add: (name,value) => transaction(async () => {
      const document = {...value,_id:value._id ?? new ObjectId()};
      if (await col(name).findOne({_id:document._id})) throw new Error('Document ID already exists.');
      await remember(name,document._id,null);
      return col(name).insertOne(document,durable);
    }),
    patch: (name,filter,update,options) => transaction(async () => {
      const collection = col(name);
      const before = await collection.findOne(filter);
      if (before) {
        await remember(name,before._id,before);
        return collection.updateOne({...filter,_id:before._id},update,durable);
      }
      if (!options?.upsert) return {acknowledged:true,matchedCount:0,modifiedCount:0,upsertedCount:0,upsertedId:null};
      const id = filter._id ?? new ObjectId();
      if (await collection.findOne({_id:id})) throw new Error('Upsert would overwrite an existing document.');
      await remember(name,id,null);
      return collection.updateOne({...filter,_id:id},update,{...durable,upsert:true});
    }),
    remove: (name,filter) => transaction(async () => {
      const collection = col(name);
      let deletedCount = 0;
      for await (const before of collection.find(filter)) {
        await remember(name,before._id,before);
        deletedCount += (await collection.deleteOne({_id:before._id},durable)).deletedCount;
      }
      return {acknowledged:true,deletedCount};
    }),
    next: name => transaction(async () => {
      const collection = col('counters');
      const before = await collection.findOne({_id:name});
      await remember('counters',name,before);
      const row = await collection.findOneAndUpdate({_id:name},{$inc:{value:1}},{...durable,upsert:true,returnDocument:'after'});
      return row.value;
    }),
    transaction,
    ping: () => serialize(() => db.command({ping:1})),
    async drop() {
      await serialize(() => db.dropDatabase(durable));
    },
    async close() {
      stopped = true;
      clearInterval(timer);
      await tail;
      await renewal;
      try {
        if (!uncertain) await locks.deleteOne(gate,durable);
      } finally { await client.close(); }
    }
  };
}
