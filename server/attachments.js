import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { clean, fail } from './security.js';

export const fileLimit = 2 * 1024 * 1024;
const quota = 32 * 1024 * 1024;

export function attachments(keyValue, {find,add,aggregate}) {
  const key = keyValue ? Buffer.from(keyValue,'base64') : null;
  if (key && key.length !== 32) throw new Error('ATTACHMENT_KEY must contain a base64-encoded 32-byte key.');
  function check(data) {
    if (!key) fail(503,'Attachments are unavailable.');
    if (typeof data?.data !== 'string' || data.data.length > Math.ceil(fileLimit/3)*4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(data.data)) fail(400,'Invalid attachment.');
    const content = Buffer.from(data.data,'base64');
    if (!content.length || content.length > fileLimit) fail(413,'Attachment exceeds 2 MiB.');
    const name = clean(data.name,100,1);
    if (!/^[\p{L}\p{N}][\p{L}\p{N} ._()-]*$/u.test(name)) fail(400,'Invalid filename.');
    const kind = name.toLowerCase().split('.').at(-1);
    let mime;
    if (kind === 'png' && content.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex'))) mime = 'image/png';
    if (['jpg','jpeg'].includes(kind) && content.subarray(0,3).equals(Buffer.from('ffd8ff','hex'))) mime = 'image/jpeg';
    if (kind === 'pdf' && content.subarray(0,5).toString('ascii') === '%PDF-') mime = 'application/pdf';
    if (!mime) fail(400,'Choose a PNG, JPEG, or PDF file.');
    return {name,mime,content};
  }
  async function save(id,user,{name,mime,content}) {
    const [usage] = await aggregate('attachments',[{$match:{owner:user}},{$group:{_id:null,bytes:{$sum:'$size'}}}]);
    const used = usage?.bytes ?? 0;
    if (used+content.length > quota) fail(413,'Attachment storage quota exceeded.');
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm',key,iv);
    cipher.setAAD(Buffer.from(String(id)));
    const encrypted = Buffer.concat([cipher.update(content),cipher.final()]);
    await add('attachments',{message:id,owner:user,name,mime,size:content.length,iv,tag:cipher.getAuthTag(),content:encrypted});
  }
  async function download(room,message,user) {
    const allowed = await find('members',{room,user_id:user});
    const entry = allowed && await find('messages',{id:message,room,deleted:null});
    const row = entry && await find('attachments',{message});
    if (!row) fail(404,'Attachment unavailable.');
    if (!key) fail(503,'Attachments are unavailable.');
    const decipher = createDecipheriv('aes-256-gcm',key,row.iv);
    decipher.setAAD(Buffer.from(String(message)));
    decipher.setAuthTag(row.tag);
    return { name:row.name,content:Buffer.concat([decipher.update(row.content),decipher.final()]) };
  }
  return { enabled:Boolean(key), check, save, download };
}
