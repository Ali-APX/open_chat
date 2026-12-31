import assert from 'node:assert/strict';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { databaseFixture } from './database-fixture.js';
import { createApp } from '../server/index.js';

test('a queued message survives process restart and is delivered once',async t => {
  const uri = process.env.MONGODB_TEST_URI ?? 'mongodb://127.0.0.1:27017/?replicaSet=openchat';
  const database = 'open_chat_worker_'+randomUUID().replaceAll('-','');
  const origin = 'http://localhost:3000';
  const db = await databaseFixture({uri,database});
  let app;
  async function start() {
    app = (await createApp({database,uri,origin})).listen(0,'127.0.0.1');
    await once(app,'listening');
  }
  async function stop() {
    if (app) {
      await new Promise(resolve => app.close(resolve));
      await app.dataClosed;
    }
    app = null;
  }
  t.after(async () => {
    await stop();
    await db.drop();
    await db.close();
  });
  async function call(path,body,cookie = '') {
    const url = 'http://127.0.0.1:'+app.address().port;
    const response = await fetch(url+'/api'+path,{method:'POST',
      headers:{origin,cookie,'content-type':'application/json'},body:JSON.stringify(body)});
    assert.equal(response.status,200);
    return {body:await response.json(),cookie:response.headers.get('set-cookie')?.split(';')[0]};
  }

  await start();
  const user = await call('/register',{username:'operator_fixture',password:'restart fixture only 2026'});
  const room = await call('/rooms',{type:'group',name:'Restart fixture'},user.cookie);
  const nonce = randomUUID();
  await call('/rooms/'+room.body.id+'/scheduled',{body:'Survives restart',nonce,deliverAt:Date.now()+60_000},user.cookie);
  await stop();
  await db.patch('scheduled_messages',{nonce},{$set:{deliver_at:Date.now()-1}});

  await start();
  for (let count=0;count<30 && !await db.find('scheduled_messages',{nonce,state:'sent'});count++) await delay(100);
  assert.equal(await db.count('messages',{nonce}),1);
  await stop();
  await start();
  await delay(1200);
  assert.equal(await db.count('messages',{nonce}),1);
});
