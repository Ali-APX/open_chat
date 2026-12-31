import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { test } from 'node:test';
import { connectMongo, MongoStartupError } from '../server/mongo-connection.js';

test('malformed MongoDB URI is reported without exposing values',async () => {
  const uri = 'broken://fixture-user:fixture-password@example.test';
  await assert.rejects(connectMongo(uri),error => {
    assert.ok(error instanceof MongoStartupError);
    assert.match(error.message,/format/);
    assert.doesNotMatch(error.message,/fixture-password/);
    return true;
  });
});

test('connection refused points to the database listener',async () => {
  const socket = createServer();
  await new Promise(resolve => socket.listen(0,'127.0.0.1',resolve));
  const port = socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  await assert.rejects(connectMongo('mongodb://127.0.0.1:'+port,{serverSelectionTimeoutMS:500}),
    /database port refused the connection/);
});
