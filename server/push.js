import * as webPush from 'web-push';
import { fail } from './security.js';

const providers = new Map([
  ['fcm.googleapis.com','/fcm/send/'],
  ['updates.push.services.mozilla.com','/wpush/v2/'],
  ['web.push.apple.com','/Q']
]);

function subscription(data) {
  let endpoint;
  try { endpoint = new URL(data.endpoint); }
  catch { fail(400,'Invalid push endpoint.'); }
  const prefix = providers.get(endpoint.hostname);
  if (!prefix || endpoint.protocol !== 'https:' || endpoint.port || endpoint.username || endpoint.password ||
      endpoint.search || endpoint.hash || !endpoint.pathname.startsWith(prefix) ||
      !/^[A-Za-z0-9_:/.-]{20,2100}$/.test(endpoint.pathname)) fail(400,'Unsupported push endpoint.');

  const p256dh = data.keys?.p256dh;
  const auth = data.keys?.auth;
  if (typeof p256dh !== 'string' || !/^[A-Za-z0-9_-]{87}$/.test(p256dh) ||
      Buffer.from(p256dh,'base64url')[0] !== 4 ||
      typeof auth !== 'string' || !/^[A-Za-z0-9_-]{22}$/.test(auth)) fail(400,'Invalid subscription keys.');
  return { endpoint:endpoint.href,p256dh,auth };
}

export function notifications(sql,vapid) {
  const { one,all,run } = sql;
  const configured = Boolean(vapid?.subject && vapid.publicKey && vapid.privateKey);
  if (configured) webPush.setVapidDetails(vapid.subject,vapid.publicKey,vapid.privateKey);
  const queue = [];
  let active = 0;
  let stopped = false;
  function drain() {
    while (active < 4 && queue.length) {
      const row = queue.shift();
      if (!one(`SELECT 1 FROM push_subscriptions p JOIN sessions s ON s.token=p.session JOIN users u ON u.id=s.user_id
         JOIN members m ON m.user_id=u.id WHERE p.session=? AND p.endpoint=? AND s.expires>? AND u.suspended=0 AND m.room=? AND m.muted=0`,
        row.session,row.endpoint,Date.now(),row.room)) continue;
      active++;
      Promise.resolve().then(() => webPush.sendNotification(
        {endpoint:row.endpoint,keys:{p256dh:row.p256dh,auth:row.auth}},
        undefined,
        {vapidDetails:vapid, TTL:120, timeout:5000, urgency:'normal', topic:'open-chat'}
      )).catch(error => {
        if (!stopped && [404,410].includes(error.statusCode)) {
          run('DELETE FROM push_subscriptions WHERE session=? AND endpoint=?',row.session,row.endpoint);
        }
      }).finally(() => { active--; drain(); });
    }
  }

  return {
    publicKey:configured ? vapid.publicKey : null,
    get(key) {
      return { subscribed:Boolean(one('SELECT 1 FROM push_subscriptions WHERE session=?',key)) };
    },
    save(key,data) {
      if (!configured) fail(503,'Push notifications are unavailable.');
      const item = subscription(data);
      try {
        run(`INSERT INTO push_subscriptions(session,endpoint,p256dh,auth) VALUES (?,?,?,?)
          ON CONFLICT(session) DO UPDATE SET endpoint=excluded.endpoint,p256dh=excluded.p256dh,auth=excluded.auth`,key,item.endpoint,item.p256dh,item.auth);
      } catch (error) {
        if (error.errcode === 2067) fail(409,'This browser is already subscribed under another session.');
        throw error;
      }
      return { subscribed:true };
    },
    remove(key) {
      run('DELETE FROM push_subscriptions WHERE session=?',key);
      return { subscribed:false };
    },
    enqueue(room,sender) {
      if (!configured || queue.length >= 100) return;
      const recipients = all(`SELECT p.*,m.room FROM members m JOIN sessions s ON s.user_id=m.user_id
        JOIN push_subscriptions p ON p.session=s.token JOIN users u ON u.id=m.user_id
        WHERE m.room=? AND m.user_id<>? AND m.muted=0 AND u.suspended=0 AND s.expires>? LIMIT ?`,
      room,sender,Date.now(),100-queue.length);
      queue.push(...recipients);
      drain();
    },
    stop() {
      stopped = true;
      queue.length = 0;
    }
  };
}
