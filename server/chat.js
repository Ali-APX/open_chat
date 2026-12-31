import { polls, validatePoll } from './polls.js';
import { clean, fail } from './security.js';

const emoji = ['👍', '❤️', '😂', '🎉', '👀', '🙌'];
const messageSelect = `SELECT m.id,m.room,m.sender,m.body,m.sent,m.edited,m.deleted,m.reply,a.name AS attachment,a.size AS attachment_size,
  u.username,u.display, CASE WHEN p.deleted IS NULL THEN substr(p.body,1,100) END AS quote
  FROM messages m JOIN users u ON u.id=m.sender LEFT JOIN messages p ON m.reply=p.id LEFT JOIN attachments a ON a.message=m.id`;

export function chat({ one, all, run, transaction }, broadcast, files, push) {
  const poll = polls({ one,all,run,transaction });
  const membership = (room, user) => {
    const row = one(`SELECT r.*,m.role,m.seen,m.archived,m.muted,m.pinned,m.draft
      FROM members m JOIN rooms r ON r.id=m.room WHERE room=? AND user_id=?`, room, user);
    if (!row) fail(404, 'Conversation unavailable.');
    return row;
  };
  const message = (id, room) => one(messageSelect + ' WHERE m.id=? AND m.room=?', id, room);
  const blocks = (a, b) => one('SELECT 1 FROM blocks WHERE (actor=? AND target=?) OR (actor=? AND target=?)', a, b, b, a);
  const canSend = (room, user) => {
    const member = membership(room, user);
    if (member.type === 'channel' && member.role === 'member') fail(403, 'Only channel administrators can post.');
    if (member.type === 'direct') {
      const other = one('SELECT user_id FROM members WHERE room=? AND user_id<>?', room, user);
      if (blocks(user, other.user_id)) fail(403, 'Messaging is unavailable.');
    }
    return member;
  };

  function rooms(user) {
    return all(`SELECT r.id,r.type,r.public,r.description,m.role,m.seen,m.pinned,m.archived,m.muted,m.draft,
      CASE WHEN r.type='direct' THEN coalesce(nullif(peer.display,''),peer.username) ELSE r.name END AS name,
      peer.username AS peer,peer.id AS peer_id,coalesce(nullif(last.body,''),la.name) AS preview,last.sent,last.id AS latest,
      (SELECT count(*) FROM messages unread WHERE unread.room=r.id AND unread.id>m.seen AND unread.sender<>? AND unread.deleted IS NULL) AS unread
      FROM members m JOIN rooms r ON m.room=r.id
      LEFT JOIN members other ON r.type='direct' AND other.room=r.id AND other.user_id<>?
      LEFT JOIN users peer ON other.user_id=peer.id
      LEFT JOIN messages last ON last.id=(SELECT id FROM messages WHERE room=r.id AND deleted IS NULL ORDER BY id DESC LIMIT 1)
      LEFT JOIN attachments la ON la.message=last.id
      WHERE m.user_id=? ORDER BY m.pinned DESC,coalesce(last.id,0) DESC,r.id DESC LIMIT 200`, user,user,user);
  }

  function decorate(entries,user) {
    if (!entries.length) return;
    const ids = entries.map(row => row.id);
    const marks = all(`SELECT message,note FROM message_bookmarks WHERE user_id=? AND message IN (${ids.map(() => '?').join(',')})`,user,...ids);
    const byId = new Map(marks.map(mark => [mark.message,mark.note]));
    for (const row of entries) if (byId.has(row.id)) row.bookmark = byId.get(row.id);
    poll.enrich(entries,user);
  }

  return async function route({ method, path, query, user, body, limit }) {
    if (path === '/api/rooms' && method === 'GET') return rooms(user);
    if (path === '/api/bookmarks' && method === 'GET') {
      const q = clean(query.get('q') ?? '',128);
      const before = query.has('before') ? Number(query.get('before')) : Number.MAX_SAFE_INTEGER;
      if (!Number.isSafeInteger(before) || before < 1) fail(400,'Invalid page cursor.');
      const rows = all(messageSelect + ` JOIN message_bookmarks b ON b.message=m.id
        JOIN members bm ON bm.room=m.room AND bm.user_id=b.user_id
        WHERE b.user_id=? AND m.deleted IS NULL AND m.id<? AND
        (?='' OR instr(lower(m.body),lower(?))>0 OR instr(lower(b.note),lower(?))>0)
        ORDER BY m.id DESC LIMIT 51`,user,before,q,q,q);
      const page = rows.slice(0,50);
      decorate(page,user);
      return { messages:page,before:rows.length > 50 ? page.at(-1).id : null };
    }
    if (path === '/api/search' && method === 'GET') {
      limit('search:' + user, 35);
      const q = clean(query.get('q') ?? '', 64, 2).toLowerCase();
      return {
        people: all(`SELECT id,username,display,bio,EXISTS(SELECT 1 FROM contacts WHERE actor=? AND target=users.id) AS contact
          FROM users WHERE id<>? AND suspended=0 AND instr(username,?)=1
          AND NOT EXISTS(SELECT 1 FROM blocks WHERE actor=users.id AND target=?) ORDER BY username LIMIT 15`, user, user,q,user),
        rooms: all(`SELECT r.id,r.name,r.type,r.description,EXISTS(SELECT 1 FROM members WHERE room=r.id AND user_id=?) AS joined
          FROM rooms r WHERE r.public=1 AND instr(lower(name),?)>0 ORDER BY name LIMIT 15`,user,q)
      };
    }
    if (path === '/api/rooms' && method === 'POST') {
      limit('create-room:' + user, 12);
      const data = await body();
      let id;
      if (data.type === 'direct') {
        const peer = Number(data.peer);
        if (!Number.isSafeInteger(peer) || peer === user || !one('SELECT id FROM users WHERE id=? AND suspended=0', peer)) fail(404, 'User unavailable.');
        if (blocks(user, peer)) fail(403, 'Messaging is unavailable.');
        const pair = [user,peer].sort((a,b) => a-b).join(':');
        id = transaction(() => {
          const existing = one('SELECT id FROM rooms WHERE pair=?', pair);
          if (existing) return existing.id;
          const room = run("INSERT INTO rooms(type,pair) VALUES ('direct',?)", pair).lastInsertRowid;
          run('INSERT INTO members(room,user_id) VALUES (?,?),(?,?)',room,user,room,peer);
          return room;
        });
      } else {
        if (!['group','channel'].includes(data.type)) fail(400, 'Invalid conversation type.');
        const name = clean(data.name, 80, 2);
        id = transaction(() => {
          const room = run('INSERT INTO rooms(type,name,description,public,owner) VALUES (?,?,?,?,?)',data.type,name,clean(data.description ?? '',400), Number(data.public === true),user).lastInsertRowid;
          run("INSERT INTO members(room,user_id,role) VALUES (?,?,'owner')",room,user);
          return room;
        });
      }
      broadcast(id, 'room');
      return { id };
    }
    const personPath = /^\/api\/people\/(\d+)\/(block|contact|report)$/.exec(path);
    if (personPath && ['POST','DELETE'].includes(method)) {
      const peer = Number(personPath[1]);
      if (peer === user || !one('SELECT id FROM users WHERE id=?',peer)) fail(404,'User unavailable.');
      if (personPath[2] === 'report' && method === 'POST') {
        limit('report:' + user, 10);
        run('INSERT INTO reports(actor,target,reason,created) VALUES (?,?,?,?)',user,peer,clean((await body()).reason,1000,3),Date.now());
      } else if (personPath[2] === 'report') fail(404,'Unknown endpoint.');
      else {
        const table = personPath[2] === 'block' ? 'blocks' : 'contacts';
        if (method === 'POST') run(`INSERT OR IGNORE INTO ${table}(actor,target) VALUES (?,?)`,user,peer);
        else run(`DELETE FROM ${table} WHERE actor=? AND target=?`,user,peer);
      }
      return { ok:true };
    }
    if (path === '/api/blocks' && method === 'GET') return all('SELECT u.id,u.username,u.display FROM blocks b JOIN users u ON u.id=b.target WHERE b.actor=? ORDER BY u.username LIMIT 200',user);
    const match = /^\/api\/rooms\/(\d+)(?:\/(join|members|messages|read|typing|preferences)(?:\/(\d+)(?:\/(reaction|bookmark|pin|vote|voters|close-poll))?)?)?$/.exec(path);
    if (!match) fail(404, 'Unknown endpoint.');
    const [, roomId, action, messageId, subaction] = match;
    const room = Number(roomId), id = Number(messageId);
    if (action === 'join' && method === 'POST') {
      limit('join:' + user, 25);
      if (!one('SELECT 1 FROM rooms WHERE id=? AND public=1',room)) fail(404,'Conversation unavailable.');
      run('INSERT OR IGNORE INTO members(room,user_id) VALUES (?,?)',room,user);
      broadcast(room,'room');
      return { id:room };
    }
    const member = membership(room,user);
    if (action === 'messages' && method === 'GET' && !messageId) {
      const before = query.has('before') ? Number(query.get('before')) : Number.MAX_SAFE_INTEGER;
      if (!Number.isSafeInteger(before) || before < 1) fail(400,'Invalid page cursor.');
      const q = clean(query.get('q') ?? '',128);
      const sender = clean(query.get('sender') ?? '',24).toLowerCase().replace(/^@/,'');
      const date = query.get('date');
      const start = date ? Date.parse(date+'T00:00:00.000Z') : 0;
      if (date && (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(start) || new Date(start).toISOString().slice(0,10) !== date)) fail(400,'Invalid search date.');
      const kind = query.get('kind') ?? '';
      if (!['','file','poll','link'].includes(kind)) fail(400,'Invalid search type.');
      const entries = all(messageSelect + ` WHERE m.room=? AND m.id<? AND m.deleted IS NULL
        AND (?='' OR instr(lower(m.body),lower(?))>0)
        AND (?='' OR u.username=?) AND (?=0 OR m.sent>=? AND m.sent<?)
        AND (?='' OR ?='file' AND a.message IS NOT NULL OR ?='poll' AND EXISTS(SELECT 1 FROM polls p WHERE p.message=m.id)
          OR ?='link' AND (instr(m.body,'https://')>0 OR instr(m.body,'http://')>0))
        ORDER BY m.id DESC LIMIT 51`,room,before,q,q,sender,sender,Number(Boolean(date)),start,start+86_400_000,kind,kind,kind,kind);
      const page = entries.slice(0,50);
      if (page.length) {
        const reactions = all(`SELECT message,emoji,count(*) AS count,max(user_id=?) AS mine
          FROM reactions WHERE message IN (${page.map(() => '?').join(',')}) GROUP BY message,emoji`,user,...page.map(row => row.id));
        const grouped = Map.groupBy(reactions,row => row.message);
        for (const row of page) row.reactions = grouped.get(row.id) ?? [];
      }
      decorate(page,user);
      const pinned = member.pinned_message ? message(member.pinned_message,room) : null;
      return { pinned:pinned && !pinned.deleted ? { id:pinned.id,body:pinned.body,attachment:pinned.attachment } : null,
        messages:page.reverse(), before:entries.length > 50 ? page[0].id : null,
        read:member.type === 'direct' ? one('SELECT seen FROM members WHERE room=? AND user_id<>?',room,user)?.seen : null };
    }
    if (action === 'messages' && method === 'POST' && !messageId) {
      canSend(room,user);
      limit('send:' + user, 90);
      const data = await body();
      const nonce = clean(data.nonce,64,16);
      const file = data.file == null ? null : files.check(data.file);
      if (file) limit('file-upload:' + user,15);
      const draftPoll = data.poll == null ? null : validatePoll(data.poll);
      if (draftPoll && file) fail(400,'Send the attachment separately.');
      const text = clean(data.body,draftPoll ? 240 : 8000,file ? 0 : 1);
      const reply = data.reply == null ? null : Number(data.reply);
      if (reply !== null && !message(reply,room)) fail(400,'Reply unavailable.');
      canSend(room,user);
      const row = transaction(() => {
        const insert = run('INSERT INTO messages(room,sender,nonce,body,sent,reply) VALUES (?,?,?,?,?,?) ON CONFLICT(sender,nonce) DO NOTHING',room,user,nonce,text,Date.now(),reply);
        if (file && insert.changes) files.save(insert.lastInsertRowid,user,file);
        if (draftPoll && insert.changes) poll.add(insert.lastInsertRowid,draftPoll);
        const result = one('SELECT id,room FROM messages WHERE sender=? AND nonce=?',user,nonce);
        if (result.room !== room) fail(409,'Message identifier already used.');
        return { ...result, inserted:Boolean(insert.changes) };
      });
      if (row.inserted) push.enqueue(room,user);
      broadcast(room,'messages');
      const sent = message(row.id,room);
      decorate([sent],user);
      return sent;
    }
    if (action === 'messages' && messageId && method === 'GET') {
      const row = message(id,room);
      if (!row || row.deleted) fail(404,'Message unavailable.');
      if (subaction === 'voters') {
        const voters = poll.voters(id);
        return { voters:voters.slice(0,200), truncated:voters.length > 200 };
      }
      if (subaction) fail(404,'Unknown endpoint.');
      decorate([row],user);
      return row;
    }
    if (action === 'messages' && messageId && ['POST','PATCH','DELETE'].includes(method)) {
      limit('mutate:' + user,90);
      const row = message(id,room);
      if (!row || row.deleted) fail(404,'Message unavailable.');
      if (subaction === 'bookmark' && ['POST','DELETE'].includes(method)) {
        if (method === 'DELETE') run('DELETE FROM message_bookmarks WHERE user_id=? AND message=?',user,id);
        else run(`INSERT INTO message_bookmarks(user_id,message,note,created) VALUES (?,?,?,?)
          ON CONFLICT(user_id,message) DO UPDATE SET note=excluded.note`,user,id,clean((await body()).note ?? '',1000),Date.now());
        return { ok:true };
      }
      if (subaction === 'pin' && ['POST','DELETE'].includes(method)) {
        if (member.type !== 'direct' && member.role !== 'owner') fail(403,'Only the owner can pin messages.');
        if (method === 'POST') run('UPDATE rooms SET pinned_message=? WHERE id=?',id,room);
        else run('UPDATE rooms SET pinned_message=NULL WHERE id=? AND pinned_message=?',room,id);
      } else if (subaction === 'vote' && method === 'POST') {
        poll.vote(id,user,(await body()).choices);
      } else if (subaction === 'close-poll' && method === 'POST') {
        if (row.sender !== user && member.role !== 'owner') fail(403,'Only the author or owner can close the poll.');
        poll.close(id);
      } else if (subaction === 'reaction' && method === 'POST') {
        const value = (await body()).emoji;
        if (!emoji.includes(value)) fail(400,'Invalid reaction.');
        if (!run('DELETE FROM reactions WHERE message=? AND user_id=? AND emoji=?',id,user,value).changes)
          run('INSERT INTO reactions(message,user_id,emoji) VALUES (?,?,?)',id,user,value);
      } else if (!subaction && method === 'PATCH' && row.sender === user) {
        if (one('SELECT 1 FROM polls WHERE message=?',id)) fail(409,'Poll questions cannot be edited.');
        run('UPDATE messages SET body=?,edited=? WHERE id=?',clean((await body()).body,8000,1),Date.now(),id);
      } else if (!subaction && method === 'DELETE' && (row.sender === user || member.role === 'owner')) {
        transaction(() => {
          run("UPDATE messages SET body='',deleted=? WHERE id=?",Date.now(),id);
          run('DELETE FROM attachments WHERE message=?',id);
          run('UPDATE rooms SET pinned_message=NULL WHERE id=? AND pinned_message=?',room,id);
        });
      } else fail(403,'Action unavailable.');
      broadcast(room,'messages');
      return { ok:true };
    }
    if (action === 'members' && method === 'GET') return all(`SELECT u.id,u.display,u.username,m.role
      FROM members m JOIN users u ON u.id=m.user_id WHERE m.room=? ORDER BY m.role,u.username LIMIT 200`,room);
    if (action === 'members' && method === 'POST') {
      limit('invite:' + user,25);
      if (member.role !== 'owner' || member.type === 'direct') fail(403,'Only the owner can add members.');
      const peer = Number((await body()).user);
      if (!Number.isSafeInteger(peer) || !one('SELECT 1 FROM users WHERE id=? AND suspended=0',peer) || blocks(user,peer)) fail(404,'User unavailable.');
      run('INSERT OR IGNORE INTO members(room,user_id) VALUES (?,?)',room,peer);
      broadcast(room,'room');
      return { ok:true };
    }
    if (action === 'read' && method === 'POST') {
      const latest = Number((await body()).id);
      if (!Number.isSafeInteger(latest) || !message(latest,room)) fail(400,'Invalid message.');
      if (run('UPDATE members SET seen=? WHERE room=? AND user_id=? AND seen<?',latest,room,user,latest).changes) broadcast(room,'read');
      return { ok:true };
    }
    if (action === 'typing' && method === 'POST') {
      limit('typing:' + user,40);
      canSend(room,user);
      broadcast(room,'typing',{ user });
      return { ok:true };
    }
    if (action === 'preferences' && method === 'PATCH') {
      const data = await body();
      const fields = ['pinned','archived','muted','draft'];
      for (const key of fields) if (Object.hasOwn(data,key)) {
        const value = key === 'draft' ? clean(data.draft,8000) : Number(data[key] === true);
        run(`UPDATE members SET ${key}=? WHERE room=? AND user_id=?`,value,room,user);
      }
      return { ok:true };
    }
    fail(404,'Unknown endpoint.');
  };
}
