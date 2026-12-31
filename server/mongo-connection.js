import { MongoClient } from 'mongodb';

export class MongoStartupError extends Error {
  constructor(message) {
    super(message);
    this.name = 'MongoStartupError';
  }
}

function describe(error) {
  const candidates = [error, ...Array.from(error.reason?.servers?.values?.() ?? [], server => server.error)];
  const causes = new Set();
  for (let candidate of candidates) {
    while (candidate && !causes.has(candidate)) {
      causes.add(candidate);
      candidate = candidate.cause;
    }
  }
  const has = (...values) => [...causes].some(item => values.includes(item.code) || values.includes(item.name));

  if (has('MongoParseError','MongoInvalidArgumentError')) return 'Check the format and options of MONGODB_URI.';
  if (has(18,'AuthenticationFailed')) return 'Authentication failed. Check the username, password and authSource in MONGODB_URI.';
  if (has('ENOTFOUND','EAI_AGAIN','ENODATA')) return 'The MongoDB hostname did not resolve. Check the private hostname and connect both services to the same private network.';
  if (has('ECONNREFUSED')) return 'The database port refused the connection. Check that MongoDB is running and listening on the host and port in MONGODB_URI.';
  if ([...causes].some(item => /TLS|SSL|CERT/.test(String(item.code ?? '')))) {
    return 'TLS could not be established. Use the TLS settings and trusted certificates supplied by your database provider.';
  }
  return 'Check that MongoDB is running, both services can reach each other on the private network, and MONGODB_URI uses the provider hostname and port. For standalone MongoDB, remove any manually added replicaSet option.';
}

export async function connectMongo(uri,{serverSelectionTimeoutMS = 30_000} = {}) {
  let client;
  try {
    client = new MongoClient(uri,{serverSelectionTimeoutMS,connectTimeoutMS:8000,promoteBuffers:true});
    await client.connect();
    return client;
  } catch (error) {
    await client?.close().catch(() => {});
    throw new MongoStartupError('Could not connect to MongoDB. '+describe(error));
  }
}
