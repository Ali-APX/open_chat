const admin = db.getSiblingDB('admin');
const username = process.env.MONGO_INITDB_ROOT_USERNAME;
const password = process.env.MONGO_INITDB_ROOT_PASSWORD;
const appPassword = process.env.OPEN_CHAT_MONGO_PASSWORD;
if (!username || !password || !appPassword || username === 'openchat') {
  throw new Error('Provide separate MongoDB administrator and application credentials.');
}

admin.auth(username,password);
const hello = admin.runCommand({hello:1});
if (!hello.setName) {
  try {
    const result = admin.runCommand({
      replSetInitiate:{_id:'openchat',members:[{_id:0,host:'mongo:27017'}]}
    });
    if (!result.ok && result.code !== 23) throw new Error("Replica set initialization failed.");
  } catch (error) {
    if (error.code !== 23) throw error; // AlreadyInitialized
  }
  quit(75);
}
if (!hello.isWritablePrimary) quit(75);
if (hello.setName !== 'openchat') throw new Error('Unexpected MongoDB replica set name.');

const database = db.getSiblingDB('open_chat');
if (!database.getUser('openchat')) {
  database.createUser({user:'openchat',pwd:appPassword,roles:[{role:'readWrite',db:'open_chat'}]});
}
// Check the configured password before reporting readiness on a reused volume.
const connection = new Mongo('mongodb://mongo:27017/?directConnection=true');
const appDb = connection.getDB('open_chat');
appDb.auth('openchat',appPassword);
const status = appDb.runCommand({connectionStatus:1});
if (!status.authInfo.authenticatedUsers.some(account => account.user === 'openchat' && account.db === 'open_chat')) {
  throw new Error('Application database authentication failed.');
}
