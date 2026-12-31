import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { test } from 'node:test';
import { createECDH, randomBytes, randomUUID } from 'node:crypto';
import { generateVAPIDKeys } from 'web-push';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { adminMfa, storeAdminEnrollment } from '../server/admin-mfa.js';
import { URI } from 'otpauth';
import { connect, statements } from '../server/db.js';
import { hashPassword } from '../server/security.js';
import { WebSocket } from 'ws';
import { createApp } from '../server/index.js';

async function availablePort() {
  const server = createServer().listen(0,'127.0.0.1');
  await once(server,'listening');
  const { port } = server.address();
  await new Promise(resolve => server.close(resolve));
  return port;
}

test('accounts, authorization, realtime messaging, room discovery and session revocation',async t => {
  const port = await availablePort();
  const origin = 'http://127.0.0.1:'+port;
  const directory = await mkdtemp(join(tmpdir(),'open-chat-test-'));
  const database = join(directory,'chat.sqlite');
  const setup = connect(database);
  const adminPassword = 'test administrator only 719';
  const adminMfaKey = randomBytes(32).toString('base64');
  const enrollment = adminMfa(adminMfaKey).enroll('operator');
  setup.prepare('INSERT INTO admins(username,password) VALUES (?,?)').run('operator',await hashPassword(adminPassword));
  storeAdminEnrollment(statements(setup),'operator',enrollment);
  setup.close();
  const vapid = { ...generateVAPIDKeys(),subject:'mailto:test@example.test' };
  const server = createApp({ database,origin,attachmentKey:randomBytes(32).toString('base64'),adminMfaKey,vapid }).listen(port,'127.0.0.1');
  let ws;
  t.after(async () => {
    ws?.terminate();
    await new Promise(resolve => server.close(resolve));
    await rm(directory,{recursive:true,force:true});
  });
  await once(server,'listening');

  const call = async (path,{method='GET',data,cookie='',requestOrigin=origin} = {}) => {
    const headers = { origin:requestOrigin,cookie };
    if (data !== undefined) headers['Content-Type'] = 'application/json';
    const result = await fetch(origin+'/api'+path,{ method,headers,body:data === undefined ? undefined : JSON.stringify(data) });
    return { status:result.status,data:await result.json(),cookie:result.headers.get('set-cookie')?.split(';')[0] };
  };
  const password = 'correct battery staple river 716';
  async function register(username) {
    const response = await call('/register',{method:'POST',data:{username,password}});
    assert.equal(response.status,200);
    assert.ok(response.cookie);
    return {cookie:response.cookie,id:response.data.id};
  }
  async function send(room,user,body,nonce = randomUUID()) {
    return call('/rooms/'+room+'/messages',{method:'POST',cookie:user.cookie,data:{body,nonce}});
  }
  assert.equal((await call('/health')).data.ok,true);
  assert.equal((await call('/me')).status,401);
  const alice = await register('alice');
  const bob = await register('bob');
  const eve = await register('eve');
  const login = await call('/login',{method:'POST',data:{username:'BOB',password}});
  assert.equal(login.status,200);
  assert.equal(login.data.id,bob.id);
  assert.equal((await call('/register',{method:'POST',data:{username:'ALICE',password}})).status,409);
  assert.equal((await call('/me',{method:'PATCH',cookie:alice.cookie,data:{theme:'dark'},requestOrigin:'https://example.test'})).status,403);
  const room = (await call('/rooms',{method:'POST',cookie:alice.cookie,data:{type:'direct',peer:bob.id}})).data.id;
  ws = new WebSocket(origin.replace('http','ws')+'/live',{origin,headers:{Cookie:bob.cookie}});
  assert.equal(JSON.parse((await once(ws,'message'))[0]).event,'ready');
  const notified = once(ws,'message');
  const nonce = randomUUID();
  const sent = await send(room,alice,'Hello, Bob',nonce);
  assert.equal(sent.status,200);
  assert.equal(JSON.parse((await notified)[0]).event,'messages');
  const repeated = await send(room,alice,'Hello, Bob',nonce);
  assert.equal(repeated.data.id,sent.data.id);
  const messages = await call('/rooms/'+room+'/messages',{cookie:bob.cookie});
  assert.deepEqual(messages.data.messages.map(m => m.body),['Hello, Bob']);
  assert.equal((await call('/rooms/'+room+'/messages',{cookie:eve.cookie})).status,404);
  assert.equal((await call('/rooms/'+room+'/messages/'+sent.data.id,{method:'PATCH',cookie:bob.cookie,data:{body:'Updated'}})).status,403);
  assert.equal((await call('/rooms/'+room+'/messages/'+sent.data.id,{method:'PATCH',cookie:alice.cookie,data:{body:'Updated'}})).status,200);
  assert.equal((await call('/rooms/'+room+'/messages/'+sent.data.id,{method:'DELETE',cookie:alice.cookie})).status,200);
  assert.equal((await call('/rooms/'+room+'/messages',{cookie:bob.cookie})).data.messages.length,0);

  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a4xkAAAAASUVORK5CYII=','base64');
  const attachment = await call('/rooms/'+room+'/messages',{method:'POST',cookie:alice.cookie,data:{
    body:'',nonce:randomUUID(),file:{name:'pixel.png',data:png.toString('base64')}
  }});
  assert.equal(attachment.status,200);
  const attachmentUrl = origin+'/api/rooms/'+room+'/files/'+attachment.data.id;
  const downloaded = await fetch(attachmentUrl,{headers:{cookie:bob.cookie}});
  assert.equal(downloaded.status,200);
  assert.match(downloaded.headers.get('content-disposition'),/^attachment;/);
  assert.deepEqual(Buffer.from(await downloaded.arrayBuffer()),png);
  assert.equal((await fetch(attachmentUrl,{headers:{cookie:eve.cookie}})).status,404);
  assert.equal((await call('/rooms/'+room+'/messages',{method:'POST',cookie:alice.cookie,data:{
    body:'',nonce:randomUUID(),file:{name:'notes.txt',data:Buffer.from('Plain text').toString('base64')}
  }})).status,400);

  const bookmarkPath = '/rooms/'+room+'/messages/'+attachment.data.id+'/bookmark';
  assert.equal((await call(bookmarkPath,{method:'POST',cookie:bob.cookie,data:{note:'personal reference'}})).status,200);
  assert.equal((await call('/bookmarks?q=reference',{cookie:bob.cookie})).data.messages[0].bookmark,'personal reference');
  assert.equal((await call('/bookmarks',{cookie:alice.cookie})).data.messages.length,0);
  assert.equal((await call(bookmarkPath,{method:'POST',cookie:eve.cookie,data:{note:'blocked'}})).status,404);
  assert.equal((await call(bookmarkPath,{method:'DELETE',cookie:bob.cookie})).status,200);
  assert.equal((await call('/bookmarks',{cookie:bob.cookie})).data.messages.length,0);

  const createdPoll = await call('/rooms/'+room+'/messages',{method:'POST',cookie:alice.cookie,data:{
    body:'Choose a lunch spot',nonce:randomUUID(),poll:{ options:['Park','Café'], anonymous:true }
  }});
  assert.equal(createdPoll.status,200);
  const pollMessage = createdPoll.data.id;
  const pollPath = '/rooms/'+room+'/messages/'+pollMessage;
  assert.equal((await call(pollPath+'/vote',{method:'POST',cookie:eve.cookie,data:{choices:[0]}})).status,404);
  assert.equal((await call(pollPath+'/vote',{method:'POST',cookie:bob.cookie,data:{choices:[0,1]}})).status,400);
  assert.equal((await call(pollPath+'/vote',{method:'POST',cookie:bob.cookie,data:{choices:[0]}})).status,200);
  assert.equal((await call(pollPath+'/vote',{method:'POST',cookie:bob.cookie,data:{choices:[1]}})).status,200);
  const search = await call('/rooms/'+room+'/messages?kind=poll&sender=alice',{cookie:alice.cookie});
  assert.deepEqual(search.data.messages.map(m => m.id),[pollMessage]);
  assert.deepEqual(search.data.messages[0].poll.options.map(o => [o.votes,o.mine]),[[0,0],[1,0]]);
  assert.equal((await call(pollPath+'/voters',{cookie:alice.cookie})).status,404);
  assert.equal((await call(pollPath+'/pin',{method:'POST',cookie:bob.cookie})).status,200);
  assert.equal((await call('/rooms/'+room+'/messages',{cookie:alice.cookie})).data.pinned.id,pollMessage);
  assert.equal((await call(pollPath+'/close-poll',{method:'POST',cookie:bob.cookie})).status,403);
  assert.equal((await call(pollPath+'/close-poll',{method:'POST',cookie:alice.cookie})).status,200);
  assert.equal((await call(pollPath+'/vote',{method:'POST',cookie:bob.cookie,data:{choices:[]}})).status,409);
  assert.equal((await call(pollPath,{method:'DELETE',cookie:alice.cookie})).status,200);
  assert.equal((await call('/rooms/'+room+'/messages',{cookie:bob.cookie})).data.pinned,null);

  const privateRoom = (await call('/rooms',{method:'POST',cookie:alice.cookie,data:{type:'group',name:'Launch crew',public:false}})).data.id;
  const channel = (await call('/rooms',{method:'POST',cookie:alice.cookie,data:{type:'channel',name:'Launch news',public:true}})).data.id;
  assert.deepEqual((await call('/search?q=launch',{cookie:bob.cookie})).data.rooms.map(r => r.id),[channel]);
  assert.equal((await call('/rooms/'+privateRoom+'/join',{method:'POST',cookie:bob.cookie,data:{}})).status,404);
  assert.equal((await call('/rooms/'+privateRoom+'/members',{method:'POST',cookie:alice.cookie,data:{user:bob.id}})).status,200);
  assert.equal((await send(privateRoom,bob,'Thanks for the invitation')).status,200);
  assert.equal((await call('/rooms/'+channel+'/join',{method:'POST',cookie:bob.cookie,data:{}})).status,200);
  assert.equal((await send(channel,bob,'Subscriber post')).status,403);
  assert.equal((await send(channel,alice,'Channel update')).status,200);
  assert.equal((await call('/people/'+alice.id+'/block',{method:'POST',cookie:bob.cookie,data:{}})).status,200);
  assert.equal((await send(room,alice,'Can you see this?')).status,403);
  assert.equal((await call('/people/'+alice.id+'/report',{method:'POST',cookie:bob.cookie,data:{reason:'Unwanted messaging'}})).status,200);
  assert.equal((await call('/admin/dashboard',{cookie:alice.cookie})).status,401);
  const closed = once(ws,'close');
  assert.equal((await call('/logout',{method:'POST',cookie:bob.cookie,data:{all:true}})).status,200);
  assert.equal((await closed)[0],1008);
  assert.equal((await call('/me',{cookie:login.cookie})).status,401);

  const recovery = await call('/recovery-codes',{method:'POST',cookie:eve.cookie,data:{password}});
  assert.equal(recovery.status,200);
  assert.equal(recovery.data.codes.length,6);
  const reset = {username:'eve',code:recovery.data.codes[0],password:'new password via recovery 2026'};
  assert.equal((await call('/recover',{method:'POST',data:reset})).status,200);
  assert.equal((await call('/recover',{method:'POST',data:reset})).status,401);
  assert.equal((await call('/me',{cookie:eve.cookie})).status,401);
  const recoveredLogin = await call('/login',{method:'POST',data:{username:'eve',password:reset.password}});
  const otherLogin = await call('/login',{method:'POST',data:{username:'eve',password:reset.password}});
  const pushKeys = createECDH('prime256v1');
  pushKeys.generateKeys();
  const subscription = {endpoint:'https://fcm.googleapis.com/fcm/send/testing-browser-subscription',
    keys:{p256dh:pushKeys.getPublicKey().toString('base64url'),auth:randomBytes(16).toString('base64url')}};
  assert.equal((await call('/push',{method:'POST',cookie:otherLogin.cookie,data:subscription})).data.subscribed,true);
  assert.equal((await call('/push',{cookie:recoveredLogin.cookie})).data.subscribed,false);
  const changed = await call('/password',{method:'POST',cookie:recoveredLogin.cookie,data:{current:reset.password,password:'different valid passphrase 2026'}});
  assert.equal(changed.status,200);
  assert.equal((await call('/me',{cookie:otherLogin.cookie})).status,401);
  assert.equal((await call('/me',{cookie:recoveredLogin.cookie})).status,200);
  const checkSubscriptions = connect(database);
  try { assert.equal(checkSubscriptions.prepare('SELECT count(*) AS total FROM push_subscriptions').get().total,0); }
  finally { checkSubscriptions.close(); }


  const credentials = {username:'operator',password:adminPassword};
  const signin = data => call('/admin/login',{method:'POST',data:{...credentials,...data}});
  assert.equal((await signin({})).status,401);
  const code = URI.parse(enrollment.uri).generate();
  const admin = await signin({code});
  assert.equal(admin.status,200);
  assert.equal((await signin({code})).status,401);
  assert.equal((await signin({code:enrollment.codes[0]})).status,200);
  assert.equal((await signin({code:enrollment.codes[0]})).status,401);
  const dashboard = await call('/admin/dashboard',{cookie:admin.cookie});
  assert.equal(dashboard.data.users,3);
  assert.equal(dashboard.data.pending,1);
  assert.equal(dashboard.data.reports[0].target,alice.id);
  const moderation = await call('/admin/reports/'+dashboard.data.reports[0].id,{method:'PATCH',cookie:admin.cookie,data:{status:'Resolved',suspended:true}});
  assert.equal(moderation.status,200);
  assert.equal((await call('/me',{cookie:alice.cookie})).status,401);
  assert.equal((await call('/admin/dashboard',{cookie:admin.cookie})).data.pending,0);
});
