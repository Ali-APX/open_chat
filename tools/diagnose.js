import { MongoClient } from 'mongodb';

const nodeEnv = process.env.NODE_ENV ?? 'development';
const port = Number(process.env.PORT ?? 3000);
const host = process.env.HOST ?? (nodeEnv === 'production' ? '0.0.0.0' : '127.0.0.1');
const database = process.env.MONGODB_DATABASE ?? 'open_chat';
const configuredOrigin = process.env.APP_ORIGIN ?? `http://localhost:${port}`;
const report = {
  runtime: { node:process.version, environment:nodeEnv },
  server: { host, port, appOrigin:null, valid:true },
  configuration: {
    mongoUriConfigured:Boolean(process.env.MONGODB_URI),
    database,
    attachmentKey:validKey(process.env.ATTACHMENT_KEY),
    adminMfaKey:validKey(process.env.ADMIN_MFA_KEY)
  },
  mongo: { connected:false, topology:null, standaloneLock:null },
  errors:[]
};

function validKey(value) {
  if (!value) return {configured:false,valid:false};
  const decoded = Buffer.from(value,'base64');
  const normalized = value.replace(/=+$/,'');
  return {
    configured:true,
    valid:decoded.length === 32 && decoded.toString('base64').replace(/=+$/,'') === normalized
  };
}

if (!Number.isInteger(port) || port < 1 || port > 65535) {
  report.server.valid = false;
  report.errors.push('PORT must be an integer between 1 and 65535.');
}
try {
  const parsed = new URL(configuredOrigin);
  const valid = ['http:','https:'].includes(parsed.protocol) &&
    !parsed.username && !parsed.password && parsed.pathname === '/' &&
    !parsed.search && !parsed.hash &&
    (nodeEnv !== 'production' || parsed.protocol === 'https:');
  report.server.appOrigin = parsed.origin;
  if (!valid) {
    report.server.valid = false;
    report.errors.push('APP_ORIGIN must be a bare HTTP(S) origin; production requires HTTPS.');
  }
} catch {
  report.server.valid = false;
  report.errors.push('APP_ORIGIN is not a valid URL.');
}

let client;
try {
  if (!process.env.MONGODB_URI) {
    report.errors.push('MONGODB_URI is not configured.');
  } else {
    client = new MongoClient(process.env.MONGODB_URI,{
      serverSelectionTimeoutMS:10_000,
      connectTimeoutMS:5_000,
      promoteBuffers:true
    });
    await client.connect();
    const db = client.db(database);
    const hello = await db.command({hello:1});
    report.mongo.connected = (await db.command({ping:1})).ok === 1;
    report.mongo.topology = hello.msg === 'isdbgrid' ? 'mongos' : hello.setName ? 'replica-set' : 'standalone';
    report.mongo.replicaSet = hello.setName ?? null;
    report.mongo.isWritablePrimary = hello.setName ? Boolean(hello.isWritablePrimary) : null;

    if (report.mongo.topology === 'standalone') {
      const lock = await db.collection('_standalone_lock').findOne({_id:'application'});
      if (!lock) {
        report.mongo.standaloneLock = {state:'clear',unfinishedWrite:false};
      } else if (lock.batch != null) {
        report.mongo.standaloneLock = {state:'unfinished-write-recovery-required',unfinishedWrite:true};
      } else if (!(lock.leaseUntil instanceof Date)) {
        report.mongo.standaloneLock = {state:'legacy-lock-without-lease',unfinishedWrite:false};
      } else {
        report.mongo.standaloneLock = {
          state:lock.leaseUntil > new Date() ? 'lease-not-yet-expired' : 'lease-expired',
          unfinishedWrite:false,
          leaseUntil:lock.leaseUntil.toISOString()
        };
      }
    } else {
      report.mongo.standaloneLock = {state:'not-applicable',unfinishedWrite:false};
    }
  }
} catch (error) {
  report.mongo.connected = false;
  report.mongo.error = {name:error.name,code:error.code ?? null};
  report.errors.push('MongoDB connection or inspection failed. Check the provider hostname, port, credentials, authSource, TLS settings, network, and database permissions.');
} finally {
  await client?.close().catch(() => {});
}

console.log(JSON.stringify(report,null,2));
if (report.errors.length) process.exitCode = 1;
