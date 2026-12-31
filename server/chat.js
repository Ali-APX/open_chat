import { polls, validatePoll } from './polls.js';
import { folders } from './folders.js';
import { scheduledMessages } from './scheduled.js';
import { clean, fail } from './security.js';
import { exactText } from './db.js';

const emoji = ['👍','❤️','😂','🎉','👀','🙌'];
const emptyMember = {role:'member',seen:0,archived:0,muted:0,pinned:0,draft:''};

export function chat(db,broadcast,files,push) {
  const {find,list,count,aggregate,add,patch,remove,next,transaction} = db;
  const poll = polls(db);

  async function membership(room,user) {
    const member = await find('members',{room,user_id:user});
    if (!member) fail(404,'Conversation unavailable.');
    return { ...await find('rooms',{id:room}),...member };
  }

  async function blocked(a,b) {
    return Boolean(await find('blocks',{$or:[{actor:a,target:b},{actor:b,target:a}]}));
  }

  async function canSend(room,user) {
    const member = await membership(room,user);
    if (member.type === 'channel' && member.role === 'member') fail(403,'Only channel administrators can post.');
    if (member.type === 'direct') {
      const peer = await find('members',{room,user_id:{$ne:user}});
      if (!peer || await blocked(user,peer.user_id)) fail(403,'Messaging is unavailable.');
    }
    return member;
  }

  async function decorate(entries,user) {
    if (!entries.length) return;
    const ids = entries.map(row => row.id);
    const authors = new Map((await list('users',{id:{$in:entries.map(row => row.sender)}},
      {projection:{_id:0,id:1,username:1,display:1}})).map(row => [row.id,row]));
    const attachments = new Map((await list('attachments',{message:{$in:ids}},
      {projection:{_id:0,message:1,name:1,size:1}})).map(row => [row.message,row]));
    const quoted = new Map((await list('messages',{id:{$in:entries.flatMap(row => row.reply == null ? [] : [row.reply])},deleted:null},
      {projection:{_id:0,id:1,body:1,room:1}})).map(row => [row.id,row]));
    const bookmarks = new Map((await list('message_bookmarks',{user_id:user,message:{$in:ids}})).map(row => [row.message,row.note]));
    const reactions = await aggregate('reactions',[
      {$match:{message:{$in:ids}}},
      {$group:{_id:{message:'$message',emoji:'$emoji'},count:{$sum:1},mine:{$max:{$cond:[{$eq:['$user_id',user]},1,0]}}}},
      {$project:{_id:0,message:'$_id.message',emoji:'$_id.emoji',count:1,mine:1}}
    ]);
    const grouped = Map.groupBy(reactions,row => row.message);
    for (const row of entries) {
      const author = authors.get(row.sender);
      const attachment = attachments.get(row.id);
      const quote = quoted.get(row.reply);
      row.username = author?.username ?? '';
      row.display = author?.display ?? '';
      row.attachment = attachment?.name ?? null;
      row.attachment_size = attachment?.size ?? null;
      row.quote = quote?.room === row.room ? quote.body.slice(0,100) : null;
      row.reactions = grouped.get(row.id) ?? [];
      if (bookmarks.has(row.id)) row.bookmark = bookmarks.get(row.id);
      delete row.nonce;
    }
    await poll.enrich(entries,user);
  }

  async function rooms(user) {
    return aggregate('members',[
      {$match:{user_id:user}},
      {$lookup:{from:'rooms',localField:'room',foreignField:'id',as:'details'}},
      {$unwind:'$details'},
      {$lookup:{from:'members',let:{room:'$room',direct:{$eq:['$details.type','direct']}},pipeline:[
        {$match:{$expr:{$and:[{$eq:['$room','$$room']},{$ne:['$user_id',user]},'$$direct']}}},{$limit:1}
      ],as:'other'}},
      {$lookup:{from:'users',localField:'other.user_id',foreignField:'id',as:'peerData'}},
      {$lookup:{from:'messages',let:{room:'$room'},pipeline:[
        {$match:{deleted:null,$expr:{$eq:['$room','$$room']}}},{$sort:{id:-1}},{$limit:1},
        {$project:{_id:0,id:1,body:1,sent:1}}
      ],as:'last'}},
      {$set:{last:{$first:'$last'},peerData:{$first:'$peerData'}}},
      {$sort:{pinned:-1,'last.id':-1,room:-1}},{$limit:200},
      {$lookup:{from:'attachments',localField:'last.id',foreignField:'message',pipeline:[
        {$project:{_id:0,name:1}}
      ],as:'file'}},
      {$lookup:{from:'messages',let:{room:'$room',seen:'$seen'},pipeline:[
        {$match:{deleted:null,sender:{$ne:user},$expr:{$and:[{$eq:['$room','$$room']},{$gt:['$id','$$seen']}]}}},
        {$count:'total'}
      ],as:'unreadData'}},
      {$project:{_id:0,id:'$room',type:'$details.type',public:'$details.public',description:'$details.description',
        role:1,seen:1,pinned:1,archived:1,muted:1,draft:1,marked_unread:{$ifNull:['$marked_unread',0]},
        name:{$cond:[{$eq:['$details.type','direct']},
          {$cond:[{$eq:['$peerData.display','']},'$peerData.username','$peerData.display']},'$details.name']},
        peer:'$peerData.username',peer_id:'$peerData.id',sent:'$last.sent',latest:'$last.id',
        preview:{$cond:[{$eq:['$last.body','']},{$first:'$file.name'},'$last.body']},
        unread:{$ifNull:[{$first:'$unreadData.total'},0]}}}
    ]);
  }

  async function createRoom(data,user) {
    if (data.type === 'direct') {
      const peer = Number(data.peer);
      if (!Number.isSafeInteger(peer) || peer === user || !await find('users',{id:peer,suspended:0})) fail(404,'User unavailable.');
      if (await blocked(user,peer)) fail(403,'Messaging is unavailable.');
      const pair = [user,peer].sort((a,b) => a-b).join(':');
      try {
        return await transaction(async () => {
          const existing = await find('rooms',{pair});
          if (existing) return existing.id;
          const id = await next('rooms');
          await add('rooms',{id,type:'direct',pair,public:0,description:'',pinned_message:null});
          for (const member of [user,peer]) await add('members',{...emptyMember,room:id,user_id:member});
          return id;
        });
      } catch (error) {
        const existing = error.code === 11000 && await find('rooms',{pair});
        if (existing) return existing.id;
        throw error;
      }
    }
    if (!['group','channel'].includes(data.type)) fail(400,'Invalid conversation type.');
    const name = clean(data.name,80,2);
    const description = clean(data.description ?? '',400);
    return transaction(async () => {
      const id = await next('rooms');
      await add('rooms',{id,type:data.type,name,description,public:Number(data.public === true),owner:user,pinned_message:null});
      await add('members',{...emptyMember,room:id,user_id:user,role:'owner'});
      return id;
    });
  }

  async function bookmarks(user,query) {
    const text = clean(query.get('q') ?? '',128);
    const before = pageCursor(query);
    const pipeline = [
      {$match:{user_id:user,message:{$lt:before}}},{$sort:{message:-1}},
      {$lookup:{from:'messages',localField:'message',foreignField:'id',as:'entry'}},
      {$unwind:'$entry'},{$match:{'entry.deleted':null}},
      {$lookup:{from:'members',let:{room:'$entry.room'},pipeline:[
        {$match:{user_id:user,$expr:{$eq:['$room','$$room']}}},{$limit:1}
      ],as:'access'}},{$match:{'access.0':{$exists:true}}}
    ];
    if (text) {
      const query = {$regex:exactText(text),$options:'i'};
      pipeline.push({$match:{$or:[{note:query},{'entry.body':query}]}});
    }
    pipeline.push({$limit:51},{$replaceWith:'$entry'},{$unset:'_id'});
    const rows = await aggregate('message_bookmarks',pipeline);
    const page = rows.slice(0,50);
    await decorate(page,user);
    return {messages:page,before:rows.length > 50 ? page.at(-1).id : null};
  }

  async function search(user,query) {
    const text = clean(query.get('q') ?? '',64,2).toLowerCase();
    const [blockedBy,contacts,discover] = await Promise.all([
      list('blocks',{target:user}),
      list('contacts',{actor:user}),
      list('rooms',{public:1,name:{$regex:exactText(text),$options:'i'}},{sort:{name:1},limit:15,
        projection:{_id:0,id:1,name:1,type:1,description:1}})
    ]);
    const contactsById = new Set(contacts.map(row => row.target));
    const people = await list('users',{id:{$nin:[user,...blockedBy.map(row => row.actor)]},suspended:0,
      username:{$regex:'^'+exactText(text)}},{sort:{username:1},limit:15,projection:{_id:0,id:1,username:1,display:1,bio:1}});
    const joined = new Set((await list('members',{user_id:user,room:{$in:discover.map(room => room.id)}})).map(member => member.room));
    return {people:people.map(person => ({...person,contact:contactsById.has(person.id)})),
      rooms:discover.map(room => ({...room,joined:joined.has(room.id)}))};
  }

  function pageCursor(query) {
    const before = query.has('before') ? Number(query.get('before')) : Number.MAX_SAFE_INTEGER;
    if (!Number.isSafeInteger(before) || before < 1) fail(400,'Invalid page cursor.');
    return before;
  }

  async function history(room,user,member,query) {
    const filter = {room,deleted:null,id:{$lt:pageCursor(query)}};
    const text = clean(query.get('q') ?? '',128);
    const sender = clean(query.get('sender') ?? '',24).toLowerCase().replace(/^@/,'');
    if (sender) filter.sender = (await find('users',{username:sender}))?.id ?? -1;
    const date = query.get('date');
    if (date) {
      const start = Date.parse(date+'T00:00:00.000Z');
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(start) || new Date(start).toISOString().slice(0,10) !== date) fail(400,'Invalid search date.');
      filter.sent = {$gte:start,$lt:start+86_400_000};
    }
    const kind = query.get('kind') ?? '';
    if (!['','file','poll','link'].includes(kind)) fail(400,'Invalid search type.');
    if (text) filter.body = {$regex:exactText(text),$options:'i'};
    if (kind === 'link') filter.$and = [{body:{$regex:'https?://'}}];
    const pipeline = [{$match:filter},{$sort:{id:-1}}];
    if (kind === 'file' || kind === 'poll') {
      pipeline.push({$lookup:{from:kind === 'file' ? 'attachments' : 'polls',localField:'id',foreignField:'message',
        pipeline:[{$project:{_id:0,message:1}}],as:'kind'}},{$match:{'kind.0':{$exists:true}}},{$unset:'kind'});
    }
    pipeline.push({$limit:51},{$unset:'_id'});
    const entries = await aggregate('messages',pipeline);
    const page = entries.slice(0,50);
    await decorate(page,user);
    const pinned = member.pinned_message && await find('messages',{id:member.pinned_message,room,deleted:null});
    const file = pinned && await find('attachments',{message:pinned.id},{projection:{_id:0,name:1}});
    const peer = member.type === 'direct' && await find('members',{room,user_id:{$ne:user}});
    const enabled = peer && (await find('users',{id:peer.user_id},{projection:{_id:0,share_read:1}}))?.share_read !== false;
    const read = enabled ? peer.shared_seen ?? peer.seen : null;
    return {pinned:pinned ? {id:pinned.id,body:pinned.body,attachment:file?.name ?? null} : null,
      messages:page.reverse(),before:entries.length > 50 ? entries[49].id : null,
      read};
  }

  async function prepare(room,user,data) {
    const nonce = clean(data.nonce,64,16);
    const file = data.file == null ? null : files.check(data.file);
    const draftPoll = data.poll == null ? null : validatePoll(data.poll);
    if (draftPoll && file) fail(400,'Send the attachment separately.');
    const body = clean(data.body,draftPoll ? 240 : 8000,file ? 0 : 1);
    const reply = data.reply == null ? null : Number(data.reply);
    return transaction(async () => {
      await canSend(room,user);
      const existing = await find('messages',{sender:user,nonce});
      if (existing) {
        if (existing.room !== room) fail(409,'Message identifier already used.');
        return {entry:existing,inserted:false};
      }
      if (reply !== null && !await find('messages',{id:reply,room,deleted:null})) fail(400,'Reply unavailable.');
      const id = await next('messages');
      const entry = {id,room,sender:user,nonce,body,sent:Date.now(),reply,edited:null,deleted:null};
      await add('messages',entry);
      if (file) await files.save(id,user,file);
      if (draftPoll) await poll.add(id,draftPoll);
      return {entry,inserted:true};
    });
  }

  async function announce(room,user,result) {
    if (result.inserted) push.enqueue(room,user).catch(() => {});
    await broadcast(room,'messages');
  }

  async function send(room,user,data) {
    const result = await prepare(room,user,data);
    await announce(room,user,result);
    await decorate([result.entry],user);
    return result.entry;
  }

  const folderRoute = folders(db);
  const scheduler = scheduledMessages(db,{canSend,prepare,announce});
  async function route({method,path,query,user,body,limit}) {
    if (path.startsWith('/api/folders')) {
      const result = await folderRoute({method,path,user,body,limit});
      if (result !== undefined) return result;
    }
    if (path.includes('/scheduled')) {
      const result = await scheduler.route({method,path,user,body,limit});
      if (result !== undefined) return result;
    }
    if (path === '/api/rooms' && method === 'GET') return rooms(user);
    if (path === '/api/bookmarks' && method === 'GET') return bookmarks(user,query);
    if (path === '/api/search' && method === 'GET') {
      limit('search:'+user,35);
      return search(user,query);
    }
    if (path === '/api/forward' && method === 'POST') {
      limit('forward:'+user,30);
      const data = await body();
      const { source, message, destination } = data;
      if ([source,message,destination].some(id => !Number.isSafeInteger(id) || id < 1)) fail(400,'Choose valid conversations and a message.');
      const result = await transaction(async () => {
        await membership(source,user);
        const original = await find('messages',{id:message,room:source,deleted:null});
        if (!original) fail(404,'Message unavailable.');
        if (!original.body || await find('polls',{message}) || await find('attachments',{message})) {
          fail(400,'Only text messages can be forwarded.');
        }
        return prepare(destination,user,{body:original.body,nonce:data.nonce});
      });
      await announce(destination,user,result);
      return {id:result.entry.id};
    }
    if (path === '/api/rooms' && method === 'POST') {
      limit('create-room:'+user,12);
      const id = await createRoom(await body(),user);
      await broadcast(id,'room');
      return {id};
    }
    const personPath = /^\/api\/people\/(\d+)\/(block|contact|report)$/.exec(path);
    if (personPath && ['POST','DELETE'].includes(method)) {
      const peer = Number(personPath[1]);
      if (peer === user || !await find('users',{id:peer})) fail(404,'User unavailable.');
      const activity = personPath[2];
      if (activity === 'report') {
        if (method !== 'POST') fail(404,'Unknown endpoint.');
        limit('report:'+user,10);
        const reason = clean((await body()).reason,1000,3);
        await add('reports',{id:await next('reports'),actor:user,target:peer,reason,status:'Pending',created:Date.now()});
      } else {
        const collection = activity === 'block' ? 'blocks' : 'contacts';
        const edge = {actor:user,target:peer};
        if (method === 'POST') await patch(collection,edge,{$setOnInsert:edge},{upsert:true});
        else await remove(collection,edge);
      }
      return {ok:true};
    }
    if (path === '/api/blocks' && method === 'GET') {
      const blocked = await list('blocks',{actor:user});
      return list('users',{id:{$in:blocked.map(row => row.target)}},{sort:{username:1},limit:200,
        projection:{_id:0,id:1,username:1,display:1}});
    }
    const match = /^\/api\/rooms\/(\d+)(?:\/(join|members|messages|read|typing|preferences)(?:\/(\d+)(?:\/(reaction|bookmark|pin|vote|voters|close-poll))?)?)?$/.exec(path);
    if (!match) fail(404,'Unknown endpoint.');
    const [,roomId,action,messageId,subaction] = match;
    const room = Number(roomId),id = Number(messageId);
    if (action === 'join' && method === 'POST') {
      limit('join:'+user,25);
      if (!await find('rooms',{id:room,public:1})) fail(404,'Conversation unavailable.');
      await patch('members',{room,user_id:user},{$setOnInsert:{...emptyMember,room,user_id:user}},{upsert:true});
      await broadcast(room,'room');
      return {id:room};
    }
    const member = await membership(room,user);
    if (action === 'messages' && !messageId) {
      if (method === 'GET') return history(room,user,member,query);
      if (method === 'POST') {
        await canSend(room,user);
        limit('send:'+user,90);
        const data = await body();
        if (data.file != null) limit('file-upload:'+user,15);
        return send(room,user,data);
      }
    }
    if (action === 'messages' && messageId) {
      const row = await find('messages',{id,room,deleted:null});
      if (!row) fail(404,'Message unavailable.');
      if (method === 'GET') {
        if (subaction === 'voters') {
          const voters = await poll.voters(id);
          return {voters:voters.slice(0,200),truncated:voters.length > 200};
        }
        if (subaction) fail(404,'Unknown endpoint.');
        await decorate([row],user);
        return row;
      }
      limit('mutate:'+user,90);
      if (subaction === 'bookmark' && ['POST','DELETE'].includes(method)) {
        const identity = {user_id:user,message:id};
        if (method === 'DELETE') await remove('message_bookmarks',identity);
        else await patch('message_bookmarks',identity,{$set:{note:clean((await body()).note ?? '',1000)},$setOnInsert:{...identity,created:Date.now()}},{upsert:true});
        return {ok:true};
      }
      if (subaction === 'pin' && ['POST','DELETE'].includes(method)) {
        if (member.type !== 'direct' && member.role !== 'owner') fail(403,'Only the owner can pin messages.');
        if (method === 'POST') await patch('rooms',{id:room},{$set:{pinned_message:id}});
        else await patch('rooms',{id:room,pinned_message:id},{$set:{pinned_message:null}});
      } else if (subaction === 'vote' && method === 'POST') {
        await poll.vote(id,user,(await body()).choices);
      } else if (subaction === 'close-poll' && method === 'POST') {
        if (row.sender !== user && member.role !== 'owner') fail(403,'Only the author or owner can close the poll.');
        await poll.close(id);
      } else if (subaction === 'reaction' && method === 'POST') {
        const value = (await body()).emoji;
        if (!emoji.includes(value)) fail(400,'Invalid reaction.');
        const reaction = {message:id,user_id:user,emoji:value};
        await transaction(async () => {
          if (!(await remove('reactions',reaction)).deletedCount) await add('reactions',reaction);
        });
      } else if (!subaction && method === 'PATCH' && row.sender === user) {
        if (await find('polls',{message:id})) fail(409,'Poll questions cannot be edited.');
        await patch('messages',{id,deleted:null},{$set:{body:clean((await body()).body,8000,1),edited:Date.now()}});
      } else if (!subaction && method === 'DELETE' && (row.sender === user || member.role === 'owner')) {
        await transaction(async () => {
          await patch('messages',{id,deleted:null},{$set:{body:'',deleted:Date.now()}});
          await remove('attachments',{message:id});
          await patch('rooms',{id:room,pinned_message:id},{$set:{pinned_message:null}});
        });
      } else fail(403,'Action unavailable.');
      await broadcast(room,'messages');
      return {ok:true};
    }
    if (action === 'members' && method === 'GET') {
      const members = await list('members',{room},{sort:{role:1,user_id:1},limit:200});
      const users = await list('users',{id:{$in:members.map(member => member.user_id)}},{projection:{_id:0,id:1,display:1,username:1}});
      const byId = new Map(users.map(user => [user.id,user]));
      return members.map(member => ({...byId.get(member.user_id),role:member.role}));
    }
    if (action === 'members' && method === 'POST') {
      limit('invite:'+user,25);
      if (member.role !== 'owner' || member.type === 'direct') fail(403,'Only the owner can add members.');
      const peer = Number((await body()).user);
      if (!Number.isSafeInteger(peer) || !await find('users',{id:peer,suspended:0}) || await blocked(user,peer)) fail(404,'User unavailable.');
      await patch('members',{room,user_id:peer},{$setOnInsert:{...emptyMember,room,user_id:peer}},{upsert:true});
      await broadcast(room,'room');
      return {ok:true};
    }
    if (action === 'read' && method === 'POST') {
      const latest = Number((await body()).id);
      if (!Number.isSafeInteger(latest) || !await find('messages',{id:latest,room})) fail(400,'Invalid message.');
      const share = member.type !== 'direct' || (await find('users',{id:user},{projection:{_id:0,share_read:1}}))?.share_read !== false;
      const update = {seen:latest,shared_seen:share ? latest : member.shared_seen ?? member.seen};
      if ((await patch('members',{room,user_id:user,seen:{$lt:latest}},{$set:update})).modifiedCount && share) {
        await broadcast(room,'read');
      }
      return {ok:true};
    }
    if (action === 'typing' && method === 'POST') {
      limit('typing:'+user,40);
      await canSend(room,user);
      if ((await find('users',{id:user},{projection:{_id:0,share_typing:1}}))?.share_typing !== false) await broadcast(room,'typing',{user});
      return {ok:true};
    }
    if (action === 'preferences' && method === 'PATCH') {
      const data = await body();
      const updates = {};
      if (Object.hasOwn(data,'marked_unread') && typeof data.marked_unread !== 'boolean') {
        fail(400,'Invalid unread preference.');
      }
      for (const key of ['pinned','archived','muted','draft','marked_unread']) if (Object.hasOwn(data,key)) {
        updates[key] = key === 'draft' ? clean(data.draft,8000) : Number(data[key] === true);
      }
      if (Object.keys(updates).length) await patch('members',{room,user_id:user},{$set:updates});
      return {ok:true};
    }
    fail(404,'Unknown endpoint.');
  }
  return {route,runDue:scheduler.runDue};
}
