import { AsyncLocalStorage } from 'node:async_hooks';
import { MongoClient } from 'mongodb';

const indexes = {
  users: [[{id:1},true],[{username:1},true]],
  sessions: [[{id:1},true],[{token:1},true],[{user_id:1,expires:1}]],
  rooms: [[{id:1},true],[{pair:1},true,true],[{public:1,type:1}]],
  members: [[{ room:1,user_id:1 },true],[{user_id:1,room:1}]],
  messages: [[{id:1},true],[{sender:1,nonce:1},true],[{room:1,id:-1}]],
  attachments: [[{message:1},true],[{owner:1}]],
  reactions: [[{message:1,user_id:1,emoji:1},true]],
  contacts: [[{actor:1,target:1},true]],
  blocks: [[{actor:1,target:1},true]],
  reports: [[{id:1},true],[{status:1}]],
  admins: [[{username:1},true]],
  admin_sessions: [[{token:1},true],[{username:1,expires:1}]],
  audit: [[{id:1},true]],
  recovery_codes: [[{digest:1},true],[{user_id:1}]],
  admin_recovery_codes: [[{username:1,digest:1},true]],
  push_subscriptions: [[{session:1},true],[{endpoint:1},true]],
  message_bookmarks: [[{user_id:1,message:-1},true]],
  folders: [[{id:1},true],[{user:1,name_key:1},true]],
  scheduled_messages: [[{id:1},true],[{user:1,room:1,deliver_at:1}],[{state:1,deliver_at:1}],[{user:1,nonce:1},true],[{expiresAt:1},false,false,0]],
  polls: [[{message:1},true]],
  poll_options: [[{message:1,position:1},true]],
  poll_votes: [[{message:1,position:1,voter:1},true],[{message:1,voter:1}]]
};

export async function connect({ uri = process.env.MONGODB_URI, database = process.env.MONGODB_DATABASE ?? 'open_chat' } = {}) {
  if (!uri) throw new Error('Set MONGODB_URI to a MongoDB replica set connection string.');
  const client = new MongoClient(uri,{serverSelectionTimeoutMS:5000,promoteBuffers:true});
  await client.connect();
  const db = client.db(database);
  try {
    const topology = await db.command({hello:1});
    if (topology.isreplicaset && !topology.setName) {
      throw new Error('MongoDB replica set is not initialized. Run rs.initiate() on the MongoDB host, wait for a primary, then restart Open Chat.');
    }
    if (!topology.setName && topology.msg !== 'isdbgrid') {
      throw new Error('MONGODB_URI points to a standalone MongoDB server. Open Chat requires transactions. Configure that server as a replica set or use an existing replica set or sharded cluster. See docs/mongo-startup.md.');
    }
    for (const [name,definitions] of Object.entries(indexes)) {
      await db.collection(name).createIndexes(definitions.map(([key,unique,sparse,expireAfterSeconds]) => ({key,unique:Boolean(unique),sparse:Boolean(sparse),...(expireAfterSeconds === undefined ? {} : {expireAfterSeconds})})));
    }
  } catch (error) {
    await client.close();
    throw error;
  }
  const scope = new AsyncLocalStorage();
  const options = extra => ({ session:scope.getStore(),...extra });
  const col = name => db.collection(name);
  return {
    find: (name,filter,extra) => col(name).findOne(filter,options({projection:{_id:0},...extra})),
    list: (name,filter,extra) => col(name).find(filter,options({projection:{_id:0},...extra})).toArray(),
    count: (name,filter) => col(name).countDocuments(filter,options()),
    aggregate: (name,pipeline) => col(name).aggregate(pipeline,options()).toArray(),
    add: (name,document) => col(name).insertOne({...document},options()),
    patch: (name,filter,update,extra) => col(name).updateOne(filter,update,options(extra)),
    remove: (name,filter) => col(name).deleteMany(filter,options()),
    async next(name) {
      const row = await col('counters').findOneAndUpdate({_id:name},{$inc:{value:1}},options({upsert:true,returnDocument:'after'}));
      return row.value;
    },
    transaction(operation) {
      if (scope.getStore()) return operation();
      return client.withSession(session => session.withTransaction(() => scope.run(session,operation)));
    },
    ping: () => db.command({ping:1}),
    close: () => client.close(),
    drop: () => db.dropDatabase()
  };
}

export function exactText(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
}
