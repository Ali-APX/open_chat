import { api,node } from './http.js';
import { formattedMessage } from './format.js';
import { icon } from './icons.js';

const $ = id => document.getElementById(id);
const state = { me:null, rooms:[], folder:null, selected:null, messages:[], before:null, read:null, filter:'all', mode:'login', composing:null };
const emoji = ['👍','❤️','😂','🎉','👀','🙌'];
const pollSelections = new Map();
const dateFormat = new Intl.DateTimeFormat(undefined,{dateStyle:'medium'});
const timeFormat = new Intl.DateTimeFormat(undefined,{hour:'numeric',minute:'2-digit'});
const initials = name => [...name.trim()].slice(0,2).join('');
let socket, retry, syncTimer, toastTimer, typingTimer, typingUntil = 0, lastTyping = 0, draftTimer, draftPending, threadSeq = 0;
let retryDelay = 700;
for (const el of document.querySelectorAll('[data-icon]')) el.innerHTML = icon(el.dataset.icon,el.classList.contains('art-logo') ? 96 : 20);

function notify(text) {
  $('toast').textContent = text;
  $('toast').hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $('toast').hidden = true; },4000);
}
function report(error) { notify(error.message); }
function asyncAction(fn) {
  return event => Promise.resolve(fn(event)).catch(report);
}
function button(label,fn,style='option',symbol) {
  const b = node('button',style);
  b.type = 'button';
  if (symbol) {
    const glyph = node('span');
    glyph.innerHTML = icon(symbol,17);
    b.append(glyph);
  }
  b.append(document.createTextNode(label));
  b.addEventListener('click',asyncAction(fn));
  return b;
}
function current() { return state.rooms.find(r => r.id === state.selected); }
function closeDialog() { $('dialog').close(); }
function dialog(title,...children) {
  $('dialog-title').textContent = title;
  $('dialog-body').replaceChildren(...children);
  if (!$('dialog').open) $('dialog').showModal();
}
function setMode(mode) {
  state.mode = mode;
  const register = mode === 'register';
  const recovery = mode === 'recover';
  const label = recovery ? 'Reset password' : register ? 'Create account' : 'Sign in';
  $('auth-title').textContent = label;
  $('auth-action').textContent = label;
  $('auth-prompt').textContent = register || recovery ? 'Already have an account?' : 'New to Open Chat?';
  $('auth-toggle').textContent = register || recovery ? 'Sign in' : 'Create an account';
  const password = $('auth-form').elements.password;
  $('code-label').hidden = !recovery;
  $('auth-form').elements.code.disabled = !recovery;
  $('auth-form').elements.code.required = recovery;
  $('recover').hidden = mode !== 'login';
  password.autocomplete = register || recovery ? 'new-password' : 'current-password';
  password.minLength = register || recovery ? 12 : 0;
  password.placeholder = register || recovery ? 'At least 12 characters' : 'Your password';
  $('auth-error').hidden = true;
}
function showAuth() {
  state.me = null;
  state.folder = null;
  state.filter = 'all';
  updateTabs();
  pollSelections.clear();
  clearTimeout(retry);
  clearTimeout(syncTimer);
  syncTimer = null;
  setMode('login');
  socket?.close();
  $('auth').hidden = false;
  $('workspace').hidden = true;
}
function displayAccount() {
  const { display,username,theme } = state.me;
  $('account-name').textContent = display || username;
  $('account-handle').textContent = '@' + username;
  $('account-avatar').textContent = initials(display || username);
  document.documentElement.dataset.theme = theme;
}
async function showWorkspace(me) {
  state.me = me;
  $('auth').hidden = true;
  $('workspace').hidden = false;
  displayAccount();
  await refreshRooms();
  connect();
}
$('auth-toggle').onclick = () => setMode(state.mode === 'login' ? 'register' : 'login');
$('recover').onclick = () => setMode('recover');
$('auth-form').onsubmit = async event => {
  event.preventDefault();
  const form = event.target;
  const submit = form.querySelector('button[type=submit]');
  submit.disabled = true;
  $('auth-error').hidden = true;
  try {
    const result = await api('/'+state.mode,'POST',Object.fromEntries(new FormData(form)));
    form.reset();
    await showWorkspace(result);
  } catch (error) {
    $('auth-error').textContent = error.message;
    $('auth-error').hidden = false;
  } finally { submit.disabled = false; }
};

function renderRooms() {
  const list = $('room-list');
  const selectedFolder = state.filter === 'folder' ? new Set(state.folder?.rooms ?? []) : null;
  const rooms = state.rooms.filter(room => {
    if (selectedFolder) return selectedFolder.has(room.id);
    if (state.filter === 'archived') return room.archived;
    return !room.archived && (state.filter === 'all' || room.type === state.filter ||
      (state.filter === 'unread' && (room.unread > 0 || room.marked_unread)));
  });
  list.replaceChildren();
  if (!rooms.length) list.append(node('p','list-empty',state.filter === 'archived' ? 'No archived conversations' : state.filter === 'unread' ? 'No unread conversations' : 'No conversations yet'));
  for (const room of rooms) {
    const row = listRow(room.name,room.draft ? 'Draft: ' + room.draft : room.preview || (room.peer ? '@'+room.peer : room.type),() => openRoom(room.id));
    if (room.id === state.selected) {
      row.classList.add('active');
      row.setAttribute('aria-current','true');
    }
    const meta = node('span','room-meta');
    if (room.sent) meta.append(node('small','',timeFormat.format(room.sent)));
    if (room.unread) meta.append(node('span','badge',room.unread > 99 ? '99+' : room.unread));
    if (room.marked_unread && !room.unread) {
      const marker = node('span','unread-marker');
      marker.setAttribute('role','img');
      marker.setAttribute('aria-label','Marked unread');
      marker.title = 'Marked unread';
      meta.append(marker);
    }
    row.append(meta);
    list.append(row);
  }
}
function listRow(name,detail,action) {
  const row = button('',action,'room-item');
  const subtitle = node('span','person');
  subtitle.append(node('strong','',name),node('small','',detail));
  row.append(node('span','avatar',initials(name)),subtitle);
  return row;
}
async function refreshRooms({ alerts = false } = {}) {
  const previous = new Map(state.rooms.map(room => [room.id,room]));
  state.rooms = await api('/rooms');
  if (alerts) {
    const incoming = state.rooms.find(room => room.unread > 0 && !room.muted && !room.archived && room.id !== state.selected && room.latest !== previous.get(room.id)?.latest);
    if (incoming) notify('New message in ' + incoming.name);
  }
  if (!$('search').value.trim()) renderRooms();
  if (current()) threadHeader();
}
function threadHeader() {
  const room = current();
  $('thread-avatar').textContent = initials(room.name);
  $('thread-name').textContent = room.name;
  $('thread-status').textContent = Date.now() < typingUntil ? 'Typing…' :
    room.peer ? '@'+room.peer : (room.public ? 'Public ' : 'Private ') + room.type;
  $('attach').hidden = !state.me.attachments;
  $('composer').hidden = room.type === 'channel' && room.role === 'member';
}
async function openRoom(id) {
  if (state.selected !== id) {
    flushDraft();
    threadSeq++;
    state.selected = id;
    state.messages = [];
    state.before = null;
    $('history').replaceChildren();
    clearThreadSearch();
    $('pinned-message').hidden = true;
    $('thread-search-wrap').hidden = true;
    cancelCompose();
    selectFile(null);
    typingUntil = 0;
    $('message').value = current()?.draft ?? '';
  }
  if (!current()) {
    await refreshRooms();
    if (!current()) throw new Error('Conversation unavailable.');
  }
  $('search').value = '';
  $('blank').hidden = true;
  $('thread').hidden = false;
  $('workspace').classList.add('in-chat');
  closeDialog();
  renderRooms();
  threadHeader();
  await refreshThread({ bottom:true });
  if (state.selected === id && current()?.marked_unread) {
    await api('/rooms/'+id+'/preferences','PATCH',{marked_unread:false});
    const room = state.rooms.find(room => room.id === id);
    if (room) room.marked_unread = 0;
    if (!$('search').value.trim()) renderRooms();
  }
}
function back() {
  flushDraft();
  threadSeq++;
  state.selected = null;
  $('workspace').classList.remove('in-chat');
  $('blank').hidden = false;
  $('thread').hidden = true;
  renderRooms();
}
function messageRow(message) {
  const mine = message.sender === state.me.id;
  const row = node('div',mine ? 'message-row mine' : 'message-row');
  row.id = 'message-row-'+message.id;
  const bubble = node('article','bubble');
  if (!mine && current()?.type !== 'direct') bubble.append(node('p','sender',message.display || message.username));
  if (message.reply) bubble.append(node('p','quote',message.quote ?? 'Message unavailable'));
  if (message.body) bubble.append(message.poll ? node('p','poll-question',message.body) : formattedMessage(message.body));
  if (message.poll) bubble.append(pollCard(message));
  if (message.attachment) {
    const link = node('a','attachment',message.attachment);
    link.href = '/api/rooms/'+message.room+'/files/'+message.id;
    link.download = message.attachment;
    bubble.append(link);
  }
  const delivered = mine && state.read !== null && message.id <= state.read;
  bubble.append(node('div','message-meta', [message.edited ? 'Edited' : '',timeFormat.format(message.sent),delivered ? 'Read' : ''].filter(Boolean).join(' · ')));
  if (message.reactions?.length) {
    const reactions = node('div','reactions');
    for (const r of message.reactions) reactions.append(button(r.emoji+' '+r.count,() => react(message,r.emoji),r.mine ? 'chip mine' : 'chip'));
    bubble.append(reactions);
  }
  const opts = button('',() => messageOptions(message),'icon-button message-options','more');
  opts.setAttribute('aria-label','Message options');
  row.append(...(mine ? [opts,bubble] : [bubble,opts]));
  row.oncontextmenu = event => { event.preventDefault(); messageOptions(message); };
  return row;
}
function renderHistory({bottom = false, prepend = false} = {}) {
  const history = $('history');
  const oldHeight = history.scrollHeight, oldTop = history.scrollTop;
  const atBottom = oldHeight - oldTop - history.clientHeight < 90;
  const content = document.createDocumentFragment();
  if (state.before) content.append(button('Load earlier messages',() => refreshThread({ prepend:true }),'secondary'));
  if (!state.messages.length) content.append(node('p','history-empty',$('thread-search-wrap').hidden ? 'No messages yet' : 'No matching messages'));
  let lastDate;
  for (const message of state.messages) {
    const date = dateFormat.format(message.sent);
    if (date !== lastDate) content.append(node('p','date',date));
    lastDate = date;
    content.append(messageRow(message));
  }
  history.replaceChildren(content);
  if (prepend) history.scrollTop = oldTop + history.scrollHeight - oldHeight;
  else if (bottom || atBottom) history.scrollTop = history.scrollHeight;
  else history.scrollTop = oldTop;
}
async function refreshThread({bottom = false, prepend = false} = {}) {
  const room = state.selected;
  if (!room) return;
  const seq = ++threadSeq;
  const params = new URLSearchParams();
  if (prepend && state.before) params.set('before',state.before);
  const query = $('thread-search').value.trim();
  if (query) params.set('q',query);
  for (const [key,id] of [['sender','search-sender'],['date','search-date'],['kind','search-kind']]) {
    const value = $(id).value.trim();
    if (value) params.set(key,value);
  }
  const filtering = [...params.keys()].some(key => key !== 'before');
  const page = await api('/rooms/'+room+'/messages?'+params);
  if (seq !== threadSeq || room !== state.selected) return;
  state.before = page.before;
  state.read = page.read;
  state.pinned = page.pinned;
  $('pinned-message').hidden = !page.pinned || filtering;
  if (page.pinned) $('pinned-message').textContent = 'Pinned · '+(page.pinned.body || page.pinned.attachment || 'Message');
  state.messages = prepend ? [...page.messages,...state.messages] : page.messages;
  renderHistory({bottom,prepend});
  const latest = state.messages.at(-1)?.id;
  if (latest && !filtering && !prepend && latest > (current()?.seen ?? 0) && document.visibilityState === 'visible') {
    await api('/rooms/'+room+'/read','POST',{ id:latest });
    if (current()?.id === room) current().seen = latest;
  }
}
function connect() {
  if (!state.me) return;
  const url = new URL('/live',location.href);
  url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
  socket = new WebSocket(url);
  socket.addEventListener('message',event => {
    const packet = JSON.parse(event.data);
    if (packet.event === 'typing') {
      if (packet.user === state.me?.id || packet.room !== state.selected) return;
      clearTimeout(typingTimer);
      typingUntil = Date.now()+3100;
      threadHeader();
      typingTimer = setTimeout(() => { if (current()) threadHeader(); },3150);
      return;
    }
    retryDelay = 700;
    scheduleSync();
  });
  socket.addEventListener('close',async event => {
    if (!state.me) return;
    if (event.code === 1008) {
      try { await api('/me'); }
      catch (error) { if (error.status === 401) { showAuth(); return; } }
    }
    retry = setTimeout(connect,retryDelay);
    retryDelay = Math.min(retryDelay*2,15_000);
  });
}
function scheduleSync() {
  if (syncTimer) return;
  syncTimer = setTimeout(async () => {
    syncTimer = null;
    try {
      await refreshRooms({alerts:true});
      if (state.selected) await refreshThread();
    } catch (error) { if (error.status === 401) showAuth(); else report(error); }
  },150);
}
document.addEventListener('visibilitychange',() => {
  if (state.me && document.visibilityState === 'visible') scheduleSync();
});

function cancelCompose(restore = false) {
  if (restore && state.composing?.type === 'edit') $('message').value = state.composing.original;
  state.composing = null;
  $('compose-context').hidden = true;
}
function beginCompose(type,message) {
  state.composing = { type,id:message.id,original:$('message').value };
  $('compose-context').firstElementChild.textContent = (type === 'reply' ? 'Replying to ' : 'Editing message by ') + (message.display || message.username);
  $('compose-context').hidden = false;
  if (type === 'edit') $('message').value = message.body;
  closeDialog();
  $('message').focus();
}
function flushDraft() {
  clearTimeout(draftTimer);
  if (!draftPending) return;
  const pending = draftPending;
  draftPending = null;
  api('/rooms/'+pending.room+'/preferences','PATCH',{ draft:pending.value }).catch(report);
}
$('message').oninput = () => {
  const room = current();
  if (!room) return;
  if (state.composing?.type !== 'edit') {
    room.draft = $('message').value;
    draftPending = { room:room.id,value:room.draft };
    clearTimeout(draftTimer);
    draftTimer = setTimeout(flushDraft,420);
  }
  if ($('message').value && Date.now()-lastTyping > 2600) {
    lastTyping = Date.now();
    api('/rooms/'+room.id+'/typing','POST',{}).catch(() => {});
  }
};
let selectedFile = null;
function selectFile(file) {
  if (file && (file.size > 2*1024*1024 || !/\.(png|jpe?g|pdf)$/i.test(file.name))) {
    notify('Choose a PNG, JPEG, or PDF file up to 2 MiB.');
    $('file').value = '';
    return;
  }
  selectedFile = file;
  $('file-context').hidden = !file;
  $('file-context').firstElementChild.textContent = file?.name ?? '';
  if (!file) $('file').value = '';
}
function fileData(file) {
  return new Promise((resolve,reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result.split(',')[1]);
    reader.onerror = () => reject(new Error('Could not read the file.'));
    reader.readAsDataURL(file);
  });
}
$('attach').onclick = () => $('file').click();
$('file').onchange = () => selectFile($('file').files[0] ?? null);
$('remove-file').onclick = () => selectFile(null);
$('thread').ondragover = event => {
  if (state.me?.attachments && !$('composer').hidden && event.dataTransfer.types.includes('Files')) event.preventDefault();
};
$('thread').ondrop = event => {
  if (state.me?.attachments && !$('composer').hidden && event.dataTransfer.files.length) {
    event.preventDefault();
    selectFile(event.dataTransfer.files[0]);
  }
};
let pendingMessage;
$('send-form').onsubmit = async event => {
  event.preventDefault();
  const room = current();
  const input = $('message');
  const value = input.value.trim();
  const file = state.composing?.type === 'edit' ? null : selectedFile;
  if (!room || (!value && !file)) return;
  const submit = event.target.querySelector('button[type=submit]');
  if (submit.disabled) return;
  submit.disabled = true;
  const context = state.composing;
  try {
    if (context?.type === 'edit') await api('/rooms/'+room.id+'/messages/'+context.id,'PATCH',{ body:value });
    else {
      const reply = context?.type === 'reply' ? context.id : null;
      if (pendingMessage?.room !== room.id || pendingMessage.value !== value || pendingMessage.reply !== reply || pendingMessage.file !== file) {
        pendingMessage = { room:room.id,value,reply,file,nonce:crypto.randomUUID() };
      }
      const attachment = file ? { name:file.name,data:await fileData(file) } : null;
      await api('/rooms/'+room.id+'/messages','POST',{ body:value,nonce:pendingMessage.nonce,reply,file:attachment });
      pendingMessage = null;
    }
    if (current()?.id === room.id) {
      if (file && selectedFile === file) selectFile(null);
      if (input.value.trim() === value) {
        input.value = context?.type === 'edit' ? context.original : '';
        input.dispatchEvent(new Event('input'));
        flushDraft();
      }
      cancelCompose();
      await refreshThread({bottom:true});
    }
    await refreshRooms();
  } catch (error) { report(error); }
  finally { submit.disabled = false; }
};
$('message').onkeydown = event => {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing && !matchMedia('(pointer:coarse)').matches) {
    event.preventDefault();
    $('send-form').requestSubmit();
  }
};
$('cancel-compose').onclick = () => cancelCompose(true);
async function react(message,value) {
  await api('/rooms/'+message.room+'/messages/'+message.id+'/reaction','POST',{ emoji:value });
  closeDialog();
  await refreshThread();
}
function messageOptions(message) {
  const actions = [
    button('Reply',() => beginCompose('reply',message)),
    button('Copy text',async () => { await navigator.clipboard.writeText(message.body); closeDialog(); notify('Copied to clipboard'); })
  ];
  if (message.body && !message.attachment && !message.poll) actions.push(button('Forward text',() => forwardMessage(message)));
  actions.push(button(message.bookmark !== undefined ? 'Edit saved note' : 'Save message',() => bookmarkMessage(message),'option','bookmark'));
  if (current()?.type === 'direct' || current()?.role === 'owner') {
    const pinned = state.pinned?.id === message.id;
    actions.push(button(pinned ? 'Unpin message' : 'Pin message',async () => {
      await api(messagePath(message)+'/pin',pinned ? 'DELETE' : 'POST');
      closeDialog();
      await refreshThread();
    }));
  }
  if (message.poll && !message.poll.closed && (message.sender === state.me.id || current()?.role === 'owner')) {
    actions.push(button('Close poll',() => dialog('Close this poll?',button('Close poll',async () => {
      await api(messagePath(message)+'/close-poll','POST');
      closeDialog();
      await refreshThread();
    },'option danger'),button('Cancel',closeDialog))));
  }
  if (message.sender === state.me.id && !message.poll) actions.push(button('Edit',() => beginCompose('edit',message)));
  if (message.sender === state.me.id || current()?.role === 'owner') actions.push(button('Delete',() => {
    dialog('Delete this message?',button('Delete for everyone',async () => {
      await api('/rooms/'+message.room+'/messages/'+message.id,'DELETE');
      closeDialog();
      await refreshThread();
    },'option danger'),button('Cancel',closeDialog));
  },'option danger'));
  const reacts = node('div','chip-row');
  for (const value of emoji) reacts.append(button(value,() => react(message,value),'chip'));
  dialog('Message actions',...actions,reacts);
}
$('emoji').onclick = () => {
  const choices = node('div','chip-row');
  for (const value of [...emoji,'🙂','👋','✨','🤔']) choices.append(button(value,() => {
    closeDialog();
    const input = $('message');
    input.setRangeText(value,input.selectionStart,input.selectionEnd,'end');
    input.dispatchEvent(new Event('input'));
    input.focus();
  },'chip'));
  dialog('Emoji',choices);
};
function field(label,name,{type='text',value='',max,required=false}={}) {
  const wrapper = node('label','',label);
  const control = node(type === 'textarea' ? 'textarea' : 'input');
  if (type !== 'textarea') control.type = type;
  control.name = name;
  control.value = value;
  control.required = required;
  if (max) control.maxLength = max;
  if (type === 'checkbox') wrapper.className = 'check-label';
  wrapper.append(control);
  return wrapper;
}
function form(fields,label,submit) {
  const f = node('form','stack');
  f.append(...fields);
  const action = node('button','primary',label);
  action.type = 'submit';
  f.append(action);
  f.onsubmit = async event => {
    event.preventDefault();
    action.disabled = true;
    try { await submit(Object.fromEntries(new FormData(f))); }
    catch (error) { report(error); }
    finally { action.disabled = false; }
  };
  return f;
}
function createRoom(type) {
  dialog(type === 'group' ? 'New group' : 'New channel',form([
    field('Name','name',{max:80,required:true}),
    field('Description','description',{type:'textarea',max:400}),
    field('Public','public',{type:'checkbox',value:'yes'})
  ],'Create',async data => {
    const room = await api('/rooms','POST',{ ...data,type,public:data.public === 'yes' });
    state.filter = 'all';
    updateTabs();
    await refreshRooms();
    await openRoom(room.id);
  }));
}
function newConversation() {
  dialog('New conversation',button('Find a person',() => {
    closeDialog();
    $('search').focus();
  },'option','search'),button('Create a group',() => createRoom('group'),'option','users'),
  button('Create a channel',() => createRoom('channel'),'option','channel'));
}
function openPerson(person) {
  const actions = [button('Message',async () => {
    const room = await api('/rooms','POST',{type:'direct',peer:person.id});
    await refreshRooms();
    await openRoom(room.id);
  },'option','logo'),button(person.contact ? 'Remove contact' : 'Add contact',async () => {
    await api('/people/'+person.id+'/contact',person.contact ? 'DELETE' : 'POST');
    person.contact = !person.contact;
    openPerson(person);
  }),button('Block user',() => confirmBlock(person),'option danger'),
  button('Report user',() => reportPerson(person),'option danger')];
  dialog(person.display || '@'+person.username,node('small','','@'+person.username),...(person.bio ? [node('p','',person.bio)] : []),...actions);
}
function reportPerson(person) {
  dialog('Report @'+person.username,form([field('Reason','reason',{type:'textarea',max:1000,required:true})],'Send report',async data => {
    await api('/people/'+person.id+'/report','POST',data);
    closeDialog();
    notify('Report submitted');
  }));
}
function confirmBlock(person) {
  dialog('Block @'+person.username+'?',button('Block user',async () => {
    await api('/people/'+person.id+'/block','POST',{});
    closeDialog();
    notify('User blocked');
  },'option danger'),button('Cancel',closeDialog));
}
let searchTimer;
$('search').oninput = () => {
  clearTimeout(searchTimer);
  const query = $('search').value.trim();
  if (!query) { renderRooms(); return; }
  searchTimer = setTimeout(async () => {
    if (query.length < 2) { $('room-list').replaceChildren(node('p','list-empty','Enter at least two characters')); return; }
    try {
      const results = await api('/search?q='+encodeURIComponent(query));
      if ($('search').value.trim() !== query) return;
      const list = $('room-list');
      list.replaceChildren();
      const mine = state.rooms.filter(r => r.name.toLowerCase().includes(query.toLowerCase()));
      if (mine.length) list.append(node('p','list-label','Your conversations'));
      for (const r of mine) list.append(listRow(r.name,r.peer?'@'+r.peer:r.type,() => openRoom(r.id)));
      if (results.people.length) list.append(node('p','list-label','People'));
      for (const p of results.people) list.append(listRow(p.display || p.username,'@'+p.username,() => openPerson(p)));
      const discover = results.rooms.filter(r => !r.joined);
      if (discover.length) list.append(node('p','list-label','Public groups and channels'));
      for (const r of discover) list.append(listRow(r.name,r.type,() => {
        dialog(r.name,node('small','','Public '+r.type),...(r.description ? [node('p','',r.description)] : []),button('Join '+r.type,async () => {
          await api('/rooms/'+r.id+'/join','POST',{});
          await refreshRooms();
          await openRoom(r.id);
        },'primary'));
      }));
      if (!list.childElementCount) list.append(node('p','list-empty','No results'));
    } catch (error) { report(error); }
  },280);
};
function updateTabs() {
  for (const tab of document.querySelectorAll('[data-filter]')) tab.setAttribute('aria-pressed',String(tab.dataset.filter === state.filter));
  $('active-folder').hidden = state.filter !== 'folder' || !state.folder;
  $('active-folder').textContent = state.folder?.name ?? '';
}
for (const tab of document.querySelectorAll('[data-filter]')) tab.onclick = () => {
  state.filter = tab.dataset.filter;
  state.folder = null;
  $('search').value = '';
  updateTabs();
  renderRooms();
};
async function roomOptions() {
  const room = current();
  if (!room) return;
  const actions = [button('Scheduled messages',() => openScheduled(room)),
    button('Mark as unread',async () => {
      await api('/rooms/'+room.id+'/preferences','PATCH',{marked_unread:true});
      const latest = state.rooms.find(entry => entry.id === room.id);
      if (latest) latest.marked_unread = 1;
      closeDialog();
      if (state.selected === room.id) back();
      else if (!$('search').value.trim()) renderRooms();
    })];
  if (room.type !== 'channel' || room.role !== 'member') actions.unshift(button('Schedule a message',() => scheduleEditor(room)));
  for (const [key,label,inverse] of [['pinned','Pin conversation','Unpin conversation'],['muted','Mute conversation','Unmute conversation'],['archived','Archive conversation','Unarchive conversation']]) {
    actions.push(button(room[key] ? inverse : label,async () => {
      await api('/rooms/'+room.id+'/preferences','PATCH',{ [key]:!room[key] });
      closeDialog();
      if (key === 'archived' && !room[key]) back();
      await refreshRooms();
    }));
  }
  if (room.type === 'direct') {
    const peer = { id:room.peer_id,username:room.peer };
    actions.push(button('Block user',() => confirmBlock(peer),'option danger'),button('Report user',() => reportPerson(peer),'option danger'));
  } else {
    actions.push(button('Members',async () => {
      const members = await api('/rooms/'+room.id+'/members');
      dialog('Members',...members.map(member => node('p','option',(member.display || '@'+member.username)+' · '+member.role)));
    },'option','users'));
    if (room.role === 'owner') actions.push(button('Add member',() => {
      dialog('Add member',form([field('Username','username',{required:true,max:24})],'Add member',async data => {
        const name = data.username.trim().toLowerCase();
        const results = await api('/search?q='+encodeURIComponent(name));
        const person = results.people.find(p => p.username === name);
        if (!person) throw new Error('User unavailable.');
        await api('/rooms/'+room.id+'/members','POST',{ user:person.id });
        closeDialog();
        notify('Member added');
      }));
    }));
  }
  dialog(room.name,...actions);
}
async function notificationSettings() {
  const { subscribed } = await api('/push');
  const label = subscribed ? 'Disable notifications' : 'Enable notifications';
  dialog('Browser notifications',button(label,async () => {
    const registration = await navigator.serviceWorker.getRegistration('/');
    if (!registration?.active) throw new Error('Reload Open Chat before enabling notifications.');
    const current = await registration.pushManager.getSubscription();
    if (subscribed) {
      await api('/push','DELETE');
      if (current) await current.unsubscribe();
    } else {
      if (await Notification.requestPermission() !== 'granted') throw new Error('This browser has denied notification permission.');
      const key = Uint8Array.from(atob(state.me.pushKey.replace(/-/g,'+').replace(/_/g,'/')),char => char.charCodeAt(0));
      const subscription = current ?? await registration.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:key});
      try { await api('/push','POST',subscription.toJSON()); }
      catch (error) {
        if (!current) await subscription.unsubscribe();
        throw error;
      }
    }
    await notificationSettings();
  },'primary'));
}
function settings() {
  const me = state.me;
  const appearance = node('label','','Appearance');
  const select = node('select');
  select.name = 'theme';
  for (const value of ['system','light','dark']) {
    const option = node('option','',value[0].toUpperCase()+value.slice(1));
    option.value = value;
    select.append(option);
  }
  select.value = me.theme;
  appearance.append(select);
  const section = node('div','dialog-section');
  if (me.pushKey && 'PushManager' in window && 'Notification' in window) section.append(button('Browser notifications',notificationSettings));
  section.append(button('Privacy',() => {
    const read = field('Share read receipts in direct chats','share_read',{type:'checkbox',value:'yes'});
    const typing = field('Share typing indicators','share_typing',{type:'checkbox',value:'yes'});
    read.firstElementChild.checked = me.share_read !== false;
    typing.firstElementChild.checked = me.share_typing !== false;
    dialog('Privacy',form([read,typing],'Save privacy settings',async data => {
      state.me = await api('/me','PATCH',{share_read:data.share_read === 'yes',share_typing:data.share_typing === 'yes'});
      closeDialog();
      notify('Privacy settings saved');
    }));
  }));
  section.append(button('Change password',() => {
    dialog('Change password',node('small','','Changing your password signs out other sessions and invalidates recovery codes.'),form([
      field('Current password','current',{type:'password',required:true}),
      field('New password','password',{type:'password',required:true})
    ],'Change password',async data => {
      await api('/password','POST',data);
      closeDialog();
      notify('Password changed');
    }));
  }));
  section.append(button('Recovery codes',() => {
    dialog('Generate recovery codes',node('small','','Generating new codes replaces your existing codes. Save the new codes somewhere private.'),form([
      field('Confirm password','password',{type:'password',required:true})
    ],'Generate codes',async data => {
      const result = await api('/recovery-codes','POST',data);
      const list = node('ul','recovery-codes');
      for (const code of result.codes) list.append(node('li','',code));
      dialog('Save your recovery codes',list,button('Copy codes',async () => {
        await navigator.clipboard.writeText(result.codes.join('\n'));
        notify('Codes copied');
      },'secondary'),button('Done',closeDialog,'primary'));
    }));
  }),button('Active sessions',async () => {
    const sessions = await api('/sessions');
    dialog('Active sessions',...sessions.map(s => button(s.current ? 'This session · '+dateFormat.format(s.created) : 'Revoke session · '+dateFormat.format(s.created),async () => {
      if (s.current) return settings();
      dialog('Revoke this session?',node('small','',s.device),button('Revoke session',async () => {
        await api('/sessions/'+s.id,'DELETE');
        settings();
      },'option danger'),button('Cancel',settings));
    })),button('Sign out everywhere',() => signOut(true),'option danger'));
  }),button('Blocked users',async () => {
    const blocked = await api('/blocks');
    dialog('Blocked users',...(blocked.length ? blocked.map(p => button('Unblock @'+p.username,async () => {
      await api('/people/'+p.id+'/block','DELETE');
      settings();
    })) : [node('p','list-empty','No blocked users')]));
  }),button('Sign out',() => signOut(false),'option danger'));
  dialog('Settings',form([
    field('Display name','display',{value:me.display,max:60}),
    field('Bio','bio',{type:'textarea',value:me.bio,max:300}),
    appearance
  ],'Save changes',async data => {
    state.me = await api('/me','PATCH',data);
    displayAccount();
    closeDialog();
    notify('Settings saved');
  }),section);
}
async function signOut(all) {
  await api('/logout','POST',{ all });
  closeDialog();
  back();
  state.rooms = [];
  state.filter = 'all';
  updateTabs();
  showAuth();
}
function clearThreadSearch() {
  for (const id of ['thread-search','search-sender','search-date','search-kind']) $(id).value = '';
}
let threadSearchTimer;
for (const id of ['thread-search','search-sender','search-date','search-kind']) $(id).oninput = () => {
  clearTimeout(threadSearchTimer);
  threadSearchTimer = setTimeout(() => refreshThread({bottom:true}).catch(report),260);
};
$('thread-search-button').onclick = () => { $('thread-search-wrap').hidden = false; $('thread-search').focus(); };
$('close-search').onclick = asyncAction(async () => {
  $('thread-search-wrap').hidden = true;
  clearThreadSearch();
  await refreshThread({bottom:true});
});
$('new').onclick = newConversation;
$('blank-new').onclick = newConversation;
$('back').onclick = back;
$('settings').onclick = settings;
$('room-settings').onclick = asyncAction(roomOptions);
$('dialog-close').onclick = closeDialog;
try { await showWorkspace(await api('/me')); }
catch (error) { showAuth(); if (error.status !== 401) report(error); }
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});

function messagePath(message) {
  return '/rooms/'+message.room+'/messages/'+message.id;
}
function bookmarkMessage(message,returnToSaved = false) {
  async function done() {
    closeDialog();
    if (returnToSaved) await savedMessages();
    else await refreshThread();
  }
  const editor = form([field('Personal note','note',{type:'textarea',max:1000,value:message.bookmark ?? ''})],
    'Save message',async data => {
      await api(messagePath(message)+'/bookmark','POST',data);
      await done();
      notify('Message saved');
    });
  const actions = [editor];
  if (message.bookmark !== undefined) actions.push(button('Remove saved message',async () => {
    await api(messagePath(message)+'/bookmark','DELETE');
    await done();
  },'option danger'));
  dialog('Save message',...actions);
}

async function savedMessages() {
  const search = node('input','saved-search');
  search.type = 'search';
  search.placeholder = 'Search saved messages';
  search.setAttribute('aria-label','Search saved messages');
  const results = node('div');
  let serial = 0;
  let timer;
  async function load(before) {
    const current = ++serial;
    const params = new URLSearchParams({q:search.value});
    if (before) params.set('before',before);
    const page = await api('/bookmarks?'+params);
    if (current !== serial || !results.isConnected) return;
    if (!before) results.replaceChildren();
    else results.querySelector('.saved-more')?.remove();
    if (!page.messages.length && !before) results.append(node('p','list-empty','No saved messages'));
    for (const message of page.messages) {
      const row = node('article','saved-card');
      row.append(node('small','',(message.display || '@'+message.username)+' · '+dateFormat.format(message.sent)));
      row.append(formattedMessage(message.body || message.attachment || ''));
      if (message.bookmark) row.append(node('p','quote',message.bookmark));
      const actions = node('div','chip-row');
      actions.append(button('Open message',() => openOriginal(message),'secondary'),button('Edit note',() => bookmarkMessage(message,true),'secondary'));
      row.append(actions);
      results.append(row);
    }
    if (page.before) results.append(button('Load more',() => load(page.before),'secondary saved-more'));
  }
  search.oninput = () => {
    serial++;
    clearTimeout(timer);
    timer = setTimeout(() => load().catch(report),250);
  };
  dialog('Saved messages',search,results);
  await load();
}

async function openOriginal(message) {
  await openRoom(message.room);
  if (!state.messages.some(row => row.id === message.id)) {
    const original = await api(messagePath(message));
    if (state.selected !== original.room) return;
    const older = await api('/rooms/'+message.room+'/messages?before='+(message.id+1));
    if (state.selected !== original.room) return;
    state.messages = older.messages;
    state.before = older.before;
    renderHistory({bottom:true});
    $('history').prepend(button('Back to latest',() => refreshThread({bottom:true}),'secondary'));
  }
  document.getElementById('message-row-'+message.id)?.scrollIntoView({block:'center'});
}

function pollCard(message) {
  const { poll } = message;
  const savedSelection = pollSelections.get(message.id);
  const card = node('form','poll-card');
  card.append(node('small','',[
    poll.anonymous ? 'Anonymous poll' : 'Public poll',
    poll.closed ? 'Closed' : poll.multiple ? 'Multiple choices' : 'Single choice',
    !poll.closed && poll.closes ? 'Closes '+dateFormat.format(poll.closes)+' '+timeFormat.format(poll.closes) : ''
  ].filter(Boolean).join(' · ')));
  for (const option of poll.options) {
    const label = node('label');
    const control = node('input');
    control.type = poll.multiple ? 'checkbox' : 'radio';
    control.name = 'vote';
    control.value = option.position;
    control.checked = savedSelection ? savedSelection.includes(option.position) : Boolean(option.mine);
    control.disabled = poll.closed;
    label.append(control,node('span','',option.label),node('small','',String(option.votes)));
    card.append(label);
  }
  const actions = node('div','chip-row');
  if (!poll.closed) {
    card.onchange = () => pollSelections.set(message.id,new FormData(card).getAll('vote').map(Number));
    const submit = node('button','secondary','Vote');
    submit.type = 'submit';
    actions.append(submit);
    if (poll.options.some(option => option.mine)) actions.append(button('Clear vote',async () => {
      await api(messagePath(message)+'/vote','POST',{choices:[]});
      pollSelections.delete(message.id);
      await refreshThread();
    },'secondary'));
    card.onsubmit = asyncAction(async event => {
      event.preventDefault();
      submit.disabled = true;
      try {
        const choices = new FormData(card).getAll('vote').map(Number);
        await api(messagePath(message)+'/vote','POST',{choices});
        pollSelections.delete(message.id);
        await refreshThread();
      } finally { submit.disabled = false; }
    });
  }
  if (!poll.anonymous) actions.append(button('View voters',async () => {
    const result = await api(messagePath(message)+'/voters');
    dialog('Poll voters',...(result.voters.length ? result.voters.map(voter =>
      node('p','option',(voter.display || '@'+voter.username)+' · '+poll.options[voter.position].label)) :
      [node('p','list-empty','No votes yet')]),
    ...(result.truncated ? [node('small','','Showing the first 200 votes')] : []));
  },'secondary'));
  if (actions.childElementCount) card.append(actions);
  return card;
}

$('bookmarks').onclick = asyncAction(savedMessages);
$('pinned-message').onclick = asyncAction(() => {
  if (state.pinned) return openOriginal({id:state.pinned.id,room:state.selected});
});
$('create-poll').onclick = () => {
  const room = current();
  if (!room) return;
  const nonce = crypto.randomUUID();
  dialog('Create poll',form([
    field('Question','question',{max:240,required:true}),
    field('Choices, one per line','choices',{type:'textarea',max:1010,required:true}),
    field('Allow multiple choices','multiple',{type:'checkbox',value:'yes'}),
    field('Show voter names','publicVotes',{type:'checkbox',value:'yes'}),
    field('Closing time (optional)','closes',{type:'datetime-local'})
  ],'Send poll',async data => {
    const options = data.choices.split('\n').map(option => option.trim()).filter(Boolean);
    const closes = data.closes ? new Date(data.closes).getTime() : null;
    await api('/rooms/'+room.id+'/messages','POST',{body:data.question,nonce,poll:{options,closes,
      multiple:data.multiple === 'yes',anonymous:data.publicVotes !== 'yes'}});
    closeDialog();
    if (current()?.id === room.id) await refreshThread({bottom:true});
  }));
};

function forwardMessage(message) {
  const selector = node('select');
  selector.name = 'destination';
  selector.required = true;
  const prompt = node('option','','Choose a conversation');
  prompt.value = '';
  selector.append(prompt);
  for (const room of state.rooms) {
    if (room.type === 'channel' && room.role === 'member') continue;
    const option = node('option','',room.name);
    option.value = room.id;
    selector.append(option);
  }
  const label = node('label','','Destination');
  label.append(selector);
  const nonce = crypto.randomUUID();
  dialog('Forward text',form([label],'Forward',async data => {
    await api('/forward','POST',{source:message.room,message:message.id,destination:Number(data.destination),nonce});
    closeDialog();
    await refreshRooms();
    if (current()?.id === Number(data.destination)) await refreshThread({bottom:true});
    notify('Message forwarded');
  }));
}

function openFolder(folder) {
  state.folder = folder;
  state.filter = 'folder';
  $('search').value = '';
  updateTabs();
  renderRooms();
  closeDialog();
}

function folderEditor(folder) {
  const available = new Map(state.rooms.map(room => [room.id,room.name]));
  const checked = new Set(folder?.rooms ?? []);
  const choices = node('fieldset','folder-choices');
  choices.append(node('legend','','Conversations'));
  for (const [id,name] of available) {
    const label = node('label','check-label');
    const input = node('input');
    input.type = 'checkbox';
    input.name = 'room';
    input.value = id;
    input.checked = checked.has(id);
    label.append(input,document.createTextNode(name));
    choices.append(label);
  }
  if (!available.size) choices.append(node('small','','No conversations available'));
  const editor = form([field('Folder name','name',{value:folder?.name ?? '',max:36,required:true}),choices],
    'Save folder',async data => {
      const current = new FormData(editor);
      const rooms = current.getAll('room').map(Number);
      // The room list can be paginated independently of a folder's membership.
      for (const id of checked) if (!available.has(id)) rooms.push(id);
      const saved = await api('/folders'+(folder ? '/'+folder.id : ''),folder ? 'PATCH' : 'POST',{name:data.name,rooms});
      openFolder(saved);
    });
  const actions = [editor];
  if (folder) actions.push(button('Delete folder',() => dialog('Delete this folder?',
    button('Delete folder',async () => {
      await api('/folders/'+folder.id,'DELETE');
      if (state.folder?.id === folder.id) {
        state.folder = null;
        state.filter = 'all';
        updateTabs();
        renderRooms();
      }
      await openFolders();
    },'option danger'),button('Cancel',() => folderEditor(folder))),'option danger'));
  dialog(folder ? 'Edit folder' : 'New folder',...actions);
}

async function openFolders() {
  const folders = await api('/folders');
  const rows = folders.map(folder => {
    const row = node('div','folder-row');
    row.append(button(folder.name,() => openFolder(folder),'option'),
      button('Edit',() => folderEditor(folder),'secondary'));
    return row;
  });
  dialog('Conversation folders',...rows,button('New folder',() => folderEditor(null),'primary'));
}

function localDateTime(timestamp) {
  const date = new Date(timestamp);
  return new Date(timestamp-date.getTimezoneOffset()*60_000).toISOString().slice(0,16);
}

function scheduleEditor(room,job) {
  const nonce = job ? null : crypto.randomUUID();
  const draft = current()?.id === room.id && !state.composing ? $('message').value : '';
  dialog(job ? 'Edit scheduled message' : 'Schedule a message',form([
    field('Message','body',{type:'textarea',value:job?.body ?? draft,max:8000,required:true}),
    field('Send at (local time)','deliverAt',{type:'datetime-local',
      value:localDateTime(job ? Math.max(job.deliver_at,Date.now()+60_000) : Date.now()+600_000),required:true})
  ],job ? 'Save changes' : 'Schedule message',async data => {
    await api('/rooms/'+room.id+'/scheduled'+(job ? '/'+job.id : ''),job ? 'PATCH' : 'POST',{
      body:data.body,deliverAt:new Date(data.deliverAt).getTime(),nonce
    });
    if (!job && draft && current()?.id === room.id && $('message').value === draft && !state.composing && !selectedFile) {
      $('message').value = '';
      $('message').dispatchEvent(new Event('input'));
      flushDraft();
    }
    await openScheduled(room);
  }));
}

async function openScheduled(room) {
  const jobs = await api('/rooms/'+room.id+'/scheduled');
  const rows = jobs.map(job => {
    const row = node('article','saved-card');
    const actions = node('div','chip-row');
    actions.append(button('Edit',() => scheduleEditor(room,job),'secondary'),button('Cancel message',() => {
      dialog('Cancel this message?',button('Cancel scheduled message',async () => {
        await api('/rooms/'+room.id+'/scheduled/'+job.id,'DELETE');
        await openScheduled(room);
      },'option danger'),button('Keep message',() => openScheduled(room)));
    },'secondary'));
    row.append(node('small','',job.state === 'failed' ? 'Needs attention · '+job.error :
      dateFormat.format(job.deliver_at)+' · '+timeFormat.format(job.deliver_at)),formattedMessage(job.body),actions);
    return row;
  });
  dialog('Scheduled messages',...(rows.length ? rows : [node('p','list-empty','No scheduled messages')]));
}

$('folders').onclick = asyncAction(openFolders);
$('active-folder').onclick = asyncAction(openFolders);
