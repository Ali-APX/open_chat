import { clean, fail } from './security.js';

export function folders({find,list,count,add,patch,remove,next,transaction}) {
  return async function route({method,path,user,body,limit}) {
    const match = /^\/api\/folders(?:\/(\d+))?$/.exec(path);
    if (!match) return undefined;
    const id = match[1] && Number(match[1]);
    if (method === 'GET' && !id) return list('folders',{user},{sort:{id:1},limit:20,
      projection:{_id:0,id:1,name:1,rooms:1}});
    if (method === 'DELETE' && id) {
      if (!(await remove('folders',{id,user})).deletedCount) fail(404,'Folder unavailable.');
      return {ok:true};
    }
    if (!((method === 'POST' && !id) || (method === 'PATCH' && id))) fail(404,'Unknown endpoint.');
    limit('folder:'+user,30);
    const data = await body();
    const name = clean(data.name,36,1);
    const rooms = data.rooms;
    if (!Array.isArray(rooms) || rooms.length > 200 ||
        rooms.some(room => !Number.isSafeInteger(room) || room < 1)) fail(400,'Choose valid conversations.');
    const uniqueRooms = [...new Set(rooms)];
    if (await count('members',{ user_id:user,room:{$in:uniqueRooms} }) !== uniqueRooms.length) {
      fail(404,'Conversation unavailable.');
    }
    const fields = {name,name_key:name.toLowerCase(),rooms:uniqueRooms};
    try {
      if (id) {
        if (!(await patch('folders',{id,user},{$set:fields})).matchedCount) fail(404,'Folder unavailable.');
        return {id,name,rooms:uniqueRooms};
      }
      return await transaction(async () => {
        const id = await next('folders');
        if (await count('folders',{user}) >= 20) fail(409,'You can have up to 20 folders.');
        await add('folders',{id,user,...fields});
        return {id,name,rooms:uniqueRooms};
      });
    } catch (error) {
      if (error.code === 11000) fail(409,'A folder already uses that name.');
      throw error;
    }
  };
}
