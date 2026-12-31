import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { WebSocketServer, WebSocket } from 'ws';
import { connect } from './db.js';
import { chat } from './chat.js';
import { attachments, fileLimit } from './attachments.js';
import { notifications } from './push.js';
import { adminMfa } from './admin-mfa.js';
import { administration } from './admin.js';
import { clean, cookie, digest, fail, hashPassword, jsonBody, limiter, setCookie, token, username, validPassword, verifyPassword } from './security.js';

const assets = new Map([
  ['/', ['index.html','text/html']], ['/admin',['admin.html','text/html']],
  ['/style.css',['style.css','text/css']], ['/app.js',['app.js','text/javascript']],
  ['/admin.js',['admin.js','text/javascript']], ['/http.js',['http.js','text/javascript']],
  ['/icons.js',['icons.js','text/javascript']], ['/sw.js',['sw.js','text/javascript']],
  ['/format.js',['format.js','text/javascript']],
  ['/manifest.webmanifest',['manifest.webmanifest','application/manifest+json']],
  ['/icon.svg',['icon.svg','image/svg+xml']]
]);
const maxAge = 60 * 60 * 24 * 14;

export async function createApp({ database,uri, origin = 'http://localhost:3000', attachmentKey, adminMfaKey, vapid } = {}) {
  const secure = new URL(origin).protocol === 'https:';
  const db = await connect({ database,uri });
  const { find,list,add,patch,remove,transaction,next } = db;
  const files = attachments(attachmentKey,db);
  const push = notifications(db,vapid);
  const limit = limiter();
  const sockets = new WebSocketServer({ noServer:true, maxPayload:1024, perMessageDeflate:false });
  const connections = new Map();
  let activeHashes = 0;
  async function passwordWork(operation) {
    if (activeHashes >= 4) fail(503,'Sign-in is busy. Try again shortly.');
    activeHashes++;
    try { return await operation(); } finally { activeHashes--; }
  }
  async function session(key) {
    const record = await find('sessions',{token:key,expires:{$gt:Date.now()}});
    if (!record) return null;
    return find('users',{id:record.user_id,suspended:0},{
      projection:{_id:0,id:1,username:1,display:1,bio:1,theme:1,created:1,share_read:1,share_typing:1}
    });
  }
  const profile = user => ({...user,attachments:files.enabled,pushKey:push.publicKey});
  async function broadcast(room,event,extra = {}) {
    const payload = JSON.stringify({ event, room, ...extra });
    for (const { user_id } of await list('members',{room})) {
      for (const ws of connections.get(user_id) ?? []) {
        if (ws.readyState === WebSocket.OPEN && ws.bufferedAmount < 65_536) ws.send(payload);
      }
    }
  }
  function revoke(user,key) {
    for (const ws of connections.get(user) ?? []) if (!key || ws.key === key) ws.close(1008,'Session ended');
  }
  const messaging = chat(db,broadcast,files,push);
  const adminRoute = administration(db,secure,revoke,adminMfa(adminMfaKey),passwordWork);
  async function revokeSessions(filter) {
    const sessions = await list('sessions',filter,{projection:{_id:0,token:1}});
    if (sessions.length) await remove('push_subscriptions',{session:{$in:sessions.map(row => row.token)}});
    await remove('sessions',filter);
  }

  async function newSession(req,res,user,expectedPassword) {
    const secret = token();
    const key = digest(secret);
    const now = Date.now();
    const identity = await transaction(async () => {
      const current = await patch('users',{id:user,suspended:0,password:expectedPassword},{$inc:{session_revision:1}});
      if (!current.matchedCount) fail(401,'Invalid credentials.');
      await revokeSessions({user_id:user,expires:{$lte:now}});
      await add('sessions',{id:await next('sessions'),token:key,user_id:user,created:now,expires:now+maxAge*1000,
        device:String(req.headers['user-agent'] ?? '').slice(0,240)});
      return session(key);
    });
    setCookie(res,'oc_session',secret,maxAge,secure);
    return profile(identity);
  }
  async function api(req,res,url) {
    const { pathname:path, searchParams:query } = url;
    const method = req.method;
    const body = max => jsonBody(req,max);
    if (!['GET','HEAD'].includes(method) && req.headers.origin !== origin) fail(403,'Request origin denied.');
    if (path === '/api/health' && method === 'GET') return { ok:(await db.ping()).ok === 1 };
    if (path.startsWith('/api/admin/')) return adminRoute({method,path,req,res,body,limit});
    if (path === '/api/register' && method === 'POST') {
      limit('register:' + req.socket.remoteAddress,8,600_000);
      const data = await body();
      const name = username(data.username);
      if (!/^[a-z][a-z0-9_]{2,23}$/.test(name) || /^(admin|support|moderator|system|openchat)/.test(name)) fail(400,'Choose an available username using 3–24 letters, numbers, or underscores. Start with a letter.');
      if (!validPassword(data.password)) fail(400,'Use a password of at least 12 characters and at most 256 bytes.');
      const password = await passwordWork(() => hashPassword(data.password));
      const id = await next('users');
      try { await add('users',{id,username:name,password,display:'',bio:'',theme:'system',suspended:0,created:Date.now()}); }
      catch (error) { if (error.code === 11000) fail(409,'Username unavailable.'); throw error; }
      return newSession(req,res,id,password);
    }
    if (path === '/api/login' && method === 'POST') {
      limit('login:' + req.socket.remoteAddress,25);
      const data = await body();
      const name = username(data.username).slice(0,24);
      limit('login-account:' + name,8,300_000);
      const user = await find('users',{username:name});
      if (!await passwordWork(() => verifyPassword(data.password,user?.password)) || !user || user.suspended) fail(401,'Invalid username or password.');
      return newSession(req,res,user.id,user.password);
    }
    if (path === '/api/recover' && method === 'POST') {
      limit('recover:' + req.socket.remoteAddress,8,600_000);
      const data = await body();
      const name = username(data.username);
      const code = typeof data.code === 'string' ? data.code.trim() : '';
      if (!validPassword(data.password) || !/^[A-Za-z0-9_-]{43}$/.test(code)) fail(400,'Enter a recovery code and a password of at least 12 characters.');
      const recovery = await find('users',{username:name,suspended:0});
      const codeDigest = digest(code);
      if (!recovery || !await find('recovery_codes',{digest:codeDigest,user_id:recovery.id})) fail(401,'Invalid recovery details.');
      const hash = await passwordWork(() => hashPassword(data.password));
      await transaction(async () => {
        if (!(await remove('recovery_codes',{digest:codeDigest,user_id:recovery.id})).deletedCount) fail(401,'Invalid recovery details.');
        if (!(await patch('users',{id:recovery.id,suspended:0},{$set:{password:hash}})).matchedCount) fail(401,'Invalid recovery details.');
        await remove('recovery_codes',{user_id:recovery.id});
        await revokeSessions({user_id:recovery.id});
      });
      revoke(recovery.id);
      return newSession(req,res,recovery.id,hash);
    }
    const key = digest(cookie(req,'oc_session'));
    const user = await session(key);
    if (!user) fail(401,'Sign in to continue.');
    limit('user:' + user.id,360);
    if (path === '/api/me' && method === 'GET') return profile(user);
    if (path === '/api/me' && method === 'PATCH') {
      const data = await body();
      const theme = data.theme ?? user.theme;
      if (!['system','light','dark'].includes(theme)) fail(400,'Invalid theme.');
      const updates = {display:clean(data.display ?? user.display,60),bio:clean(data.bio ?? user.bio,300),theme};
      for (const key of ['share_read','share_typing']) {
        if (!Object.hasOwn(data,key)) continue;
        if (typeof data[key] !== 'boolean') fail(400,'Invalid privacy preference.');
        updates[key] = data[key];
      }
      await patch('users',{id:user.id},{$set:updates});
      return profile(await session(key));
    }
    if (path === '/api/push' && method === 'GET') return push.get(key);
    if (path === '/api/push' && method === 'DELETE') return push.remove(key);
    if (path === '/api/push' && method === 'POST') {
      limit('push:' + user.id,10);
      const data = await body();
      if (!await session(key)) fail(401,'Sign in to continue.');
      return push.save(key,data);
    }
    if (path === '/api/password' && method === 'POST') {
      limit('password:' + user.id,5,600_000);
      const data = await body();
      if (!validPassword(data.password) || data.password === data.current) fail(400,'Choose a different password of at least 12 characters.');
      const current = await find('users',{id:user.id});
      const hash = await passwordWork(async () => {
        if (!await verifyPassword(data.current,current.password)) fail(403,'Incorrect password.');
        return hashPassword(data.password);
      });
      await transaction(async () => {
        if (!await session(key) || !(await patch('users',{id:user.id,password:current.password},{$set:{password:hash}})).matchedCount) {
          fail(409,'Account credentials changed. Sign in again.');
        }
        await revokeSessions({user_id:user.id,token:{$ne:key}});
        await remove('recovery_codes',{user_id:user.id});
      });
      for (const ws of connections.get(user.id) ?? []) if (ws.key !== key) ws.close(1008,'Session ended');
      return { ok:true };
    }
    if (path === '/api/recovery-codes' && method === 'POST') {
      limit('recovery-codes:' + user.id,5,600_000);
      const data = await body();
      const stored = await find('users',{id:user.id});
      if (!await passwordWork(() => verifyPassword(data.password,stored.password))) fail(401,'Incorrect password.');
      if (!await session(key)) fail(401,'Sign in to continue.');
      const codes = Array.from({length:6},() => token());
      await transaction(async () => {
        if (!await find('users',{id:user.id,password:stored.password}) || !await session(key)) fail(401,'Sign in to continue.');
        await remove('recovery_codes',{user_id:user.id});
        for (const code of codes) await add('recovery_codes',{digest:digest(code),user_id:user.id});
      });
      return { codes };
    }
    if (path === '/api/sessions' && method === 'GET') {
      const rows = await list('sessions',{user_id:user.id,expires:{$gt:Date.now()}},{sort:{created:-1},limit:100});
      return rows.map(({id,created,expires,device,token:sessionToken}) => ({id,created,expires,device,current:sessionToken === key}));
    }
    const sessionId = /^\/api\/sessions\/(\d+)$/.exec(path);
    if (sessionId && method === 'DELETE') {
      const target = await find('sessions',{id:Number(sessionId[1]),user_id:user.id});
      if (!target) fail(404,'Session unavailable.');
      await transaction(() => revokeSessions({token:target.token}));
      revoke(user.id,target.token);
      if (target.token === key) setCookie(res,'oc_session','',0,secure);
      return { ok:true };
    }
    if (path === '/api/logout' && method === 'POST') {
      const data = await body();
      await transaction(() => revokeSessions(data.all === true ? {user_id:user.id} : {token:key}));
      revoke(user.id,data.all === true ? null : key);
      setCookie(res,'oc_session','',0,secure);
      return { ok:true };
    }
    const download = /^\/api\/rooms\/(\d+)\/files\/(\d+)$/.exec(path);
    if (download && method === 'GET') {
      limit('file-download:' + user.id,45);
      const file = await files.download(Number(download[1]),Number(download[2]),user.id);
      res.setHeader('Content-Type','application/octet-stream');
      res.setHeader('Content-Disposition',"attachment; filename*=UTF-8''"+encodeURIComponent(file.name).replace(/['()*]/g,char => '%'+char.charCodeAt(0).toString(16)));
      res.end(file.content);
      return;
    }
    const messageUpload = method === 'POST' && /^\/api\/rooms\/\d+\/messages$/.test(path) && files.enabled;
    return messaging.route({method,path,query,user:user.id,body:messageUpload ? () => body(4*Math.ceil(fileLimit/3)+40_000) : body,limit});
  }

  const server = http.createServer({ requestTimeout:15_000, headersTimeout:10_000 }, async (req,res) => {
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('Referrer-Policy','no-referrer');
    res.setHeader('Content-Security-Policy',"default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; form-action 'self'; base-uri 'none'");
    if (secure) res.setHeader('Strict-Transport-Security','max-age=31536000');
    res.setHeader('Cache-Control','no-store');
    try {
      const url = new URL(req.url,origin);
      const file = assets.get(url.pathname);
      if (file && ['GET','HEAD'].includes(req.method)) {
        const [name,type] = file;
        res.setHeader('Content-Type',type+'; charset=utf-8');
        res.end(req.method === 'HEAD' ? undefined : await readFile(new URL('../public/'+name,import.meta.url)));
        return;
      }
      if (!url.pathname.startsWith('/api/')) fail(404,'Page unavailable.');
      const result = await api(req,res,url);
      if (!res.writableEnded) {
        res.setHeader('Content-Type','application/json; charset=utf-8');
        res.end(JSON.stringify(result));
      }
    } catch (error) {
      if (!error.status) console.error(error.name,error.code ?? '');
      res.writeHead(error.status ?? 500,{'Content-Type':'application/json; charset=utf-8'});
      res.end(JSON.stringify({ error:error.status ? error.message : 'Unexpected server error.' }));
    }
  });
  server.on('upgrade',async (req,socket,head) => {
    const key = digest(cookie(req,'oc_session'));
    if (req.url !== '/live' || req.headers.origin !== origin) return socket.destroy();
    try { limit('ws:' + req.socket.remoteAddress,45); } catch { return socket.destroy(); }
    let user;
    try { user = await session(key); } catch { socket.destroy(); return; }
    if (socket.destroyed || !user || (connections.get(user.id)?.size ?? 0) >= 8) return socket.destroy();
    sockets.handleUpgrade(req,socket,head,ws => {
      ws.key = key;
      ws.alive = true;
      if (!connections.has(user.id)) connections.set(user.id,new Set());
      const peers = connections.get(user.id);
      peers.add(ws);
      ws.on('error',() => ws.terminate());
      ws.on('pong',() => { ws.alive = true; });
      ws.on('message',() => ws.close(1008,'Use the HTTP API'));
      ws.on('close',() => {
        peers.delete(ws);
        if (!peers.size) connections.delete(user.id);
      });
      ws.send(JSON.stringify({ event:'ready' }));
    });
  });
  const heartbeat = setInterval(() => {
    for (const ws of sockets.clients) {
      if (!ws.alive) { ws.terminate(); continue; }
      ws.alive = false;
      session(ws.key).then(user => {
        if (!user) ws.terminate();
        else if (ws.readyState === WebSocket.OPEN) ws.ping();
      }).catch(() => ws.terminate());
    }
  },25_000);
  heartbeat.unref();
  let deliveryWork;
  const delivery = setInterval(() => {
    if (deliveryWork) return;
    deliveryWork = messaging.runDue().catch(error => {
      console.error('Scheduled message scan:',error.name,error.code ?? '');
    }).finally(() => { deliveryWork = null; });
  },1000);
  delivery.unref();
  server.dataClosed = new Promise((resolve,reject) => {
    server.once('close',() => {
      clearInterval(heartbeat);
      clearInterval(delivery);
      for (const ws of sockets.clients) ws.terminate();
      sockets.close();
      push.stop();
      Promise.resolve(deliveryWork).finally(() => db.close()).then(resolve,reject);
    });
  });
  server.dataClosed.catch(error => console.error('Database shutdown:',error.name));
  return server;
}
