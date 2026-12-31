import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { WebSocketServer, WebSocket } from 'ws';
import { connect, statements } from './db.js';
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

export function createApp({ database = './data/chat.sqlite', origin = 'http://localhost:3000', attachmentKey, adminMfaKey, vapid } = {}) {
  const secure = new URL(origin).protocol === 'https:';
  const db = connect(database);
  const sql = statements(db);
  const { one, all, run, transaction } = sql;
  const files = attachments(attachmentKey,sql);
  const push = notifications(sql,vapid);
  const limit = limiter();
  const sockets = new WebSocketServer({ noServer:true, maxPayload:1024, perMessageDeflate:false });
  const connections = new Map();
  let activeHashes = 0;
  async function passwordWork(operation) {
    if (activeHashes >= 4) fail(503,'Sign-in is busy. Try again shortly.');
    activeHashes++;
    try { return await operation(); } finally { activeHashes--; }
  }
  const session = key => one(`SELECT s.token,s.expires,u.id,u.username,u.display,u.bio,u.theme,u.created
    FROM sessions s JOIN users u ON s.user_id=u.id WHERE s.token=? AND s.expires>? AND u.suspended=0`,key,Date.now());
  const profile = ({ token: key, expires, ...user }) => ({ ...user,attachments:files.enabled,pushKey:push.publicKey });
  function broadcast(room,event,extra = {}) {
    const payload = JSON.stringify({ event, room, ...extra });
    for (const { user_id } of all('SELECT user_id FROM members WHERE room=?',room)) {
      for (const ws of connections.get(user_id) ?? []) {
        if (ws.readyState === WebSocket.OPEN && ws.bufferedAmount < 65_536) ws.send(payload);
      }
    }
  }
  function revoke(user,key) {
    for (const ws of connections.get(user) ?? []) if (!key || ws.key === key) ws.close(1008,'Session ended');
  }
  const chatRoute = chat(sql,broadcast,files,push);
  const adminRoute = administration(sql,secure,revoke,adminMfa(adminMfaKey),passwordWork);
  function newSession(req,res,user) {
    const secret = token();
    const now = Date.now();
    transaction(() => {
      run('DELETE FROM sessions WHERE user_id=? AND expires<=?',user,now);
      run('INSERT INTO sessions VALUES (?,?,?,?,?)',digest(secret),user,now,now+maxAge*1000,String(req.headers['user-agent'] ?? '').slice(0,240));
    });
    setCookie(res,'oc_session',secret,maxAge,secure);
    return profile(session(digest(secret)));
  }
  async function api(req,res,url) {
    const { pathname:path, searchParams:query } = url;
    const method = req.method;
    const body = max => jsonBody(req,max);
    if (!['GET','HEAD'].includes(method) && req.headers.origin !== origin) fail(403,'Request origin denied.');
    if (path === '/api/health' && method === 'GET') return { ok:one('SELECT 1 AS ready').ready === 1 };
    if (path.startsWith('/api/admin/')) return adminRoute({method,path,req,res,body,limit});
    if (path === '/api/register' && method === 'POST') {
      limit('register:' + req.socket.remoteAddress,8,600_000);
      const data = await body();
      const name = username(data.username);
      if (!/^[a-z][a-z0-9_]{2,23}$/.test(name) || /^(admin|support|moderator|system|openchat)/.test(name)) fail(400,'Choose an available username using 3–24 letters, numbers, or underscores. Start with a letter.');
      if (!validPassword(data.password)) fail(400,'Use a password of at least 12 characters and at most 256 bytes.');
      const password = await passwordWork(() => hashPassword(data.password));
      const entry = run('INSERT INTO users(username,password,created) VALUES (?,?,?) ON CONFLICT(username) DO NOTHING',name,password,Date.now());
      if (!entry.changes) fail(409,'Username unavailable.');
      return newSession(req,res,entry.lastInsertRowid);
    }
    if (path === '/api/login' && method === 'POST') {
      limit('login:' + req.socket.remoteAddress,25);
      const data = await body();
      const name = username(data.username).slice(0,24);
      limit('login-account:' + name,8,300_000);
      const user = one('SELECT * FROM users WHERE username=?',name);
      if (!await passwordWork(() => verifyPassword(data.password,user?.password)) || !user || user.suspended) fail(401,'Invalid username or password.');
      const current = one('SELECT password,suspended FROM users WHERE id=?',user.id);
      if (current.suspended || current.password !== user.password) fail(401,'Invalid username or password.');
      return newSession(req,res,user.id);
    }
    if (path === '/api/recover' && method === 'POST') {
      limit('recover:' + req.socket.remoteAddress,8,600_000);
      const data = await body();
      const name = username(data.username);
      const code = typeof data.code === 'string' ? data.code.trim() : '';
      if (!validPassword(data.password) || !/^[A-Za-z0-9_-]{43}$/.test(code)) fail(400,'Enter a recovery code and a password of at least 12 characters.');
      const recovery = one(`SELECT u.id FROM users u JOIN recovery_codes r ON r.user_id=u.id
        WHERE u.username=? AND r.digest=? AND u.suspended=0`,name,digest(code));
      if (!recovery) fail(401,'Invalid recovery details.');
      const hash = await passwordWork(() => hashPassword(data.password));
      transaction(() => {
        if (!run('DELETE FROM recovery_codes WHERE digest=? AND user_id=?',digest(code),recovery.id).changes) fail(401,'Invalid recovery details.');
        run('UPDATE users SET password=? WHERE id=?',hash,recovery.id);
        run('DELETE FROM recovery_codes WHERE user_id=?',recovery.id);
        run('DELETE FROM sessions WHERE user_id=?',recovery.id);
      });
      revoke(recovery.id);
      return newSession(req,res,recovery.id);
    }
    const key = digest(cookie(req,'oc_session'));
    const user = session(key);
    if (!user) fail(401,'Sign in to continue.');
    limit('user:' + user.id,360);
    if (path === '/api/me' && method === 'GET') return profile(user);
    if (path === '/api/me' && method === 'PATCH') {
      const data = await body();
      const theme = data.theme ?? user.theme;
      if (!['system','light','dark'].includes(theme)) fail(400,'Invalid theme.');
      run('UPDATE users SET display=?,bio=?,theme=? WHERE id=?',clean(data.display ?? user.display,60),clean(data.bio ?? user.bio,300),theme,user.id);
      return profile(session(key));
    }
    if (path === '/api/push' && method === 'GET') return push.get(key);
    if (path === '/api/push' && method === 'DELETE') return push.remove(key);
    if (path === '/api/push' && method === 'POST') {
      limit('push:' + user.id,10);
      const data = await body();
      if (!session(key)) fail(401,'Sign in to continue.');
      return push.save(key,data);
    }
    if (path === '/api/password' && method === 'POST') {
      limit('password:' + user.id,5,600_000);
      const data = await body();
      if (!validPassword(data.password) || data.password === data.current) fail(400,'Choose a different password of at least 12 characters.');
      const current = one('SELECT password FROM users WHERE id=?',user.id);
      const hash = await passwordWork(async () => {
        if (!await verifyPassword(data.current,current.password)) fail(403,'Incorrect password.');
        return hashPassword(data.password);
      });
      transaction(() => {
        if (!session(key) || !run('UPDATE users SET password=? WHERE id=? AND password=?',hash,user.id,current.password).changes) {
          fail(409,'Account credentials changed. Sign in again.');
        }
        run('DELETE FROM sessions WHERE user_id=? AND token<>?',user.id,key);
        run('DELETE FROM recovery_codes WHERE user_id=?',user.id);
      });
      for (const ws of connections.get(user.id) ?? []) if (ws.key !== key) ws.close(1008,'Session ended');
      return { ok:true };
    }
    if (path === '/api/recovery-codes' && method === 'POST') {
      limit('recovery-codes:' + user.id,5,600_000);
      const data = await body();
      const stored = one('SELECT password FROM users WHERE id=?',user.id);
      if (!await passwordWork(() => verifyPassword(data.password,stored.password))) fail(401,'Incorrect password.');
      if (!session(key)) fail(401,'Sign in to continue.');
      const codes = Array.from({length:6},() => token());
      transaction(() => {
        run('DELETE FROM recovery_codes WHERE user_id=?',user.id);
        for (const code of codes) run('INSERT INTO recovery_codes VALUES (?,?)',digest(code),user.id);
      });
      return { codes };
    }
    if (path === '/api/sessions' && method === 'GET') return all('SELECT rowid AS id,token=? AS current,created,expires,device FROM sessions WHERE user_id=? AND expires>? ORDER BY created DESC',key,user.id,Date.now());
    const sessionId = /^\/api\/sessions\/(\d+)$/.exec(path);
    if (sessionId && method === 'DELETE') {
      const target = one('SELECT token FROM sessions WHERE rowid=? AND user_id=?',Number(sessionId[1]),user.id);
      if (!target) fail(404,'Session unavailable.');
      run('DELETE FROM sessions WHERE token=?',target.token);
      revoke(user.id,target.token);
      if (target.token === key) setCookie(res,'oc_session','',0,secure);
      return { ok:true };
    }
    if (path === '/api/logout' && method === 'POST') {
      const data = await body();
      if (data.all === true) run('DELETE FROM sessions WHERE user_id=?',user.id);
      else run('DELETE FROM sessions WHERE token=?',key);
      revoke(user.id,data.all === true ? null : key);
      setCookie(res,'oc_session','',0,secure);
      return { ok:true };
    }
    const download = /^\/api\/rooms\/(\d+)\/files\/(\d+)$/.exec(path);
    if (download && method === 'GET') {
      limit('file-download:' + user.id,45);
      const file = files.download(Number(download[1]),Number(download[2]),user.id);
      res.setHeader('Content-Type','application/octet-stream');
      res.setHeader('Content-Disposition',"attachment; filename*=UTF-8''"+encodeURIComponent(file.name).replace(/['()*]/g,char => '%'+char.charCodeAt(0).toString(16)));
      res.end(file.content);
      return;
    }
    const messageUpload = method === 'POST' && /^\/api\/rooms\/\d+\/messages$/.test(path) && files.enabled;
    return chatRoute({method,path,query,user:user.id,body:messageUpload ? () => body(4*Math.ceil(fileLimit/3)+40_000) : body,limit});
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
  server.on('upgrade',(req,socket,head) => {
    const key = digest(cookie(req,'oc_session'));
    if (req.url !== '/live' || req.headers.origin !== origin) return socket.destroy();
    try { limit('ws:' + req.socket.remoteAddress,45); } catch { return socket.destroy(); }
    const user = session(key);
    if (!user || (connections.get(user.id)?.size ?? 0) >= 8) return socket.destroy();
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
      if (!ws.alive || !session(ws.key)) { ws.terminate(); continue; }
      ws.alive = false;
      ws.ping();
    }
  },25_000);
  heartbeat.unref();
  server.on('close',() => {
    clearInterval(heartbeat);
    for (const ws of sockets.clients) ws.terminate();
    sockets.close();
    push.stop();
    db.close();
  });
  return server;
}
