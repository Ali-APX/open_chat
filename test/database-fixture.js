import { MongoClient } from 'mongodb';

// Independent observation and explicit fixture writes against disposable test databases only.
export async function databaseFixture({uri,database}) {
  if (!/^open_chat_(test|worker|browser|standalone)_/.test(database)) throw new Error('Expected a disposable test database.');
  const client = await new MongoClient(uri).connect();
  const db = client.db(database);
  const collection = name => db.collection(name);
  return {
    add: (name,doc) => collection(name).insertOne(doc),
    find: (name,filter) => collection(name).findOne(filter),
    count: (name,filter) => collection(name).countDocuments(filter),
    patch: (name,filter,update) => collection(name).updateOne(filter,update),
    remove: (name,filter) => collection(name).deleteMany(filter),
    drop: () => db.dropDatabase(),
    close: () => client.close()
  };
}
