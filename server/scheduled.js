import { clean, fail } from './security.js';

const day = 86_400_000;

function fields(data,now) {
  const deliver_at = data.deliverAt;
  if (!Number.isSafeInteger(deliver_at) || deliver_at < now+5000 || deliver_at > now+30*day) {
    fail(400,'Choose a time between five seconds and 30 days from now.');
  }
  return {body:clean(data.body,8000,1),deliver_at};
}

export function scheduledMessages(db,{canSend,prepare,announce},clock = Date.now) {
  const {find,list,count,add,patch,remove,next,transaction} = db;
  let busy = false;

  async function runDue() {
    if (busy) return;
    busy = true;
    try {
      const now = clock();
      const due = await list('scheduled_messages',{state:'queued',deliver_at:{$lte:now}},
        {sort:{deliver_at:1,id:1},limit:40});
      for (const {id} of due) {
        try {
          const outcome = await transaction(async () => {
            const job = await find('scheduled_messages',{id,state:'queued',deliver_at:{$lte:clock()}});
            if (!job) return null;
            // Writing the job first serializes delivery with edits, cancellation, and other workers.
            await patch('scheduled_messages',{id},{$set:{state:'sending'}});
            const active = await find('users',{id:job.user,suspended:0});
            let result;
            try {
              if (!active) fail(403,'Account unavailable.');
              result = await prepare(job.room,job.user,{body:job.body,nonce:job.nonce});
            } catch (error) {
              if (![400,403,404,409].includes(error.status)) throw error;
              await patch('scheduled_messages',{id},{$set:{state:'failed',error:error.message}});
              return null;
            }
            await patch('scheduled_messages',{id},{$set:{state:'sent',expiresAt:new Date(clock()+31*day)},$unset:{body:''}});
            return {job,result};
          });
          if (outcome) await announce(outcome.job.room,outcome.job.user,outcome.result);
        } catch (error) {
          console.error('Scheduled message delivery:',error.name,error.code ?? '');
        }
      }
    } finally { busy = false; }
  }

  async function route({method,path,user,body,limit}) {
    const match = /^\/api\/rooms\/(\d+)\/scheduled(?:\/(\d+))?$/.exec(path);
    if (!match) return undefined;
    const room = Number(match[1]), id = match[2] && Number(match[2]);
    // The owner can inspect or remove pending jobs after a room becomes unwritable.
    const filter = {user,room};
    const pending = {...filter,state:{$in:['queued','failed']}};
    if (method === 'GET' && !id) return list('scheduled_messages',pending,{
      sort:{deliver_at:1,id:1},limit:50,projection:{_id:0,id:1,body:1,deliver_at:1,state:1,error:1}
    });
    if (method === 'DELETE' && id) {
      if (!(await remove('scheduled_messages',{...pending,id})).deletedCount) fail(404,'Scheduled message unavailable.');
      return {ok:true};
    }
    if (!((method === 'POST' && !id) || (method === 'PATCH' && id))) fail(404,'Unknown endpoint.');
    limit('schedule:'+user,30);
    const data = await body();
    await canSend(room,user);
    const update = fields(data,clock());
    if (id) {
      if (!(await patch('scheduled_messages',{...pending,id},{$set:{...update,state:'queued'},$unset:{error:''}})).matchedCount) {
        fail(404,'Scheduled message unavailable.');
      }
      return {id};
    }
    const nonce = clean(data.nonce,64,16);
    const create = async () => {
      const existing = await find('scheduled_messages',{user,nonce});
      if (existing) {
        if (existing.room !== room) fail(409,'Message identifier already used.');
        return {id:existing.id};
      }
      const id = await next('scheduled_messages');
      if (await count('scheduled_messages',{user,state:{$in:['queued','failed']}}) >= 50) fail(409,'You can have up to 50 pending messages.');
      await add('scheduled_messages',{...filter,id,nonce,state:'queued',...update});
      return {id};
    };
    return transaction(create);
  }

  return {runDue,route};
}
