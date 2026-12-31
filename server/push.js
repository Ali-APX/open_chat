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
  const { find,patch,remove,aggregate } = sql;
  const configured = Boolean(vapid?.subject && vapid.publicKey && vapid.privateKey);
  if (configured) webPush.setVapidDetails(vapid.subject,vapid.publicKey,vapid.privateKey);
  const queue = [];
  let active = 0;
  let stopped = false;

  async function deliver(row) {
    const current = await find('push_subscriptions',{session:row.session,endpoint:row.endpoint});
    const session = current && await find('sessions',{token:row.session,expires:{$gt:Date.now()}});
    if (stopped || !session || !await find('users',{id:session.user_id,suspended:0}) ||
        !await find('members',{room:row.room,user_id:session.user_id,muted:0})) return;
    try {
      await webPush.sendNotification(
        {endpoint:row.endpoint,keys:{p256dh:row.p256dh,auth:row.auth}},
        undefined,
        {vapidDetails:vapid, TTL:120, timeout:5000, urgency:'normal', topic:'open-chat'}
      );
    } catch (error) {
      if (!stopped && [404,410].includes(error.statusCode)) {
        await remove('push_subscriptions',{session:row.session,endpoint:row.endpoint});
      }
    }
  }

  function drain() {
    while (!stopped && active < 4 && queue.length) {
      const row = queue.shift();
      active++;
      deliver(row).catch(() => {}).finally(() => { active--; drain(); });
    }
  }

  return {
    publicKey:configured ? vapid.publicKey : null,
    async get(key) {
      return { subscribed:Boolean(await find('push_subscriptions',{session:key})) };
    },
    async save(key,data) {
      if (!configured) fail(503,'Push notifications are unavailable.');
      const item = subscription(data);
      try {
        await patch('push_subscriptions',{session:key},{$set:item},{upsert:true});
      } catch (error) {
        if (error.code === 11000) fail(409,'This browser is already subscribed under another session.');
        throw error;
      }
      return {subscribed:true};
    },
    async remove(key) {
      await remove('push_subscriptions',{session:key});
      return {subscribed:false};
    },
    async enqueue(room,sender) {
      if (!configured || stopped || queue.length >= 100) return;
      const recipients = await aggregate('members',[
        {$match:{room,user_id:{$ne:sender},muted:0}},
        {$lookup:{from:'sessions',localField:'user_id',foreignField:'user_id',as:'sessions'}},
        {$unwind:'$sessions'},
        {$match:{'sessions.expires':{$gt:Date.now()}}},
        {$lookup:{from:'push_subscriptions',localField:'sessions.token',foreignField:'session',as:'push'}},
        {$unwind:'$push'},
        {$limit:100},
        {$project:{_id:0,room:1,session:'$push.session',endpoint:'$push.endpoint',p256dh:'$push.p256dh',auth:'$push.auth'}}
      ]);
      if (stopped) return;
      queue.push(...recipients.slice(0,100-queue.length));
      drain();
    },
    stop() {
      stopped = true;
      queue.length = 0;
    }
  };
}
