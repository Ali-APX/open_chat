import { clean, fail } from './security.js';

export function validatePoll(data,now = Date.now()) {
  if (!Array.isArray(data?.options) || data.options.length < 2 || data.options.length > 10) {
    fail(400,'Enter between two and ten choices.');
  }
  const options = data.options.map(option => clean(option,100,1));
  if (new Set(options.map(option => option.toLowerCase())).size !== options.length) fail(400,'Poll choices must be distinct.');
  const closes = data.closes ?? null;
  if (closes !== null && (!Number.isSafeInteger(closes) || closes <= now || closes > now + 30*86_400_000)) {
    fail(400,'Choose a deadline within the next 30 days.');
  }
  return { options,closes,multiple:Number(data.multiple === true),anonymous:Number(data.anonymous !== false) };
}

export function polls({find,list,count,add,patch,remove,transaction}) {
  async function create(id,poll) {
    await add('polls',{message:id,multiple:poll.multiple,anonymous:poll.anonymous,closes:poll.closes,closed:null});
    for (const [position,label] of poll.options.entries()) await add('poll_options',{message:id,position,label});
  }

  async function enrich(messages,user) {
    if (!messages.length) return;
    const filter = {message:{$in:messages.map(message => message.id)}};
    const pollRows = await list('polls',filter);
    if (!pollRows.length) return;
    const options = Map.groupBy(await list('poll_options',filter,{sort:{position:1}}),row => row.message);
    const votes = Map.groupBy(await list('poll_votes',filter),row => row.message);
    const byId = new Map(pollRows.map(row => [row.message,row]));
    for (const message of messages) {
      const row = byId.get(message.id);
      if (!row) continue;
      const { multiple,anonymous,closes,closed } = row;
      const groupedVotes = Map.groupBy(votes.get(message.id) ?? [],vote => vote.position);
      message.poll = { multiple,anonymous,closes,closed:Boolean(closed || (closes && closes <= Date.now())),
        options:options.get(message.id).map(({position,label}) => {
          const voters = groupedVotes.get(position) ?? [];
          return {position,label,votes:voters.length,mine:Number(voters.some(vote => vote.voter === user))};
        }) };
    }
  }

  async function vote(id,user,choices) {
    if (!Array.isArray(choices) || choices.length > 10 ||
        choices.some(choice => !Number.isInteger(choice) || choice < 0 || choice > 9) ||
        new Set(choices).size !== choices.length) fail(400,'Select valid choices.');
    await transaction(async () => {
      const now = Date.now();
      const poll = await find('polls',{message:id});
      if (!poll) fail(404,'Poll unavailable.');
      if (poll.closed || (poll.closes && poll.closes <= now)) fail(409,'This poll has closed.');
      const total = await count('poll_options',{message:id});
      if ((!poll.multiple && choices.length > 1) || choices.some(choice => choice >= total)) fail(400,'Select valid choices.');
      await patch('polls',{message:id},{$inc:{revision:1}});
      await remove('poll_votes',{message:id,voter:user});
      for (const position of choices) await add('poll_votes',{message:id,position,voter:user});
    });
  }

  async function voters(id) {
    const poll = await find('polls',{message:id});
    if (!poll || poll.anonymous) fail(404,'Voters unavailable.');
    const votes = await list('poll_votes',{message:id},{sort:{position:1,voter:1},limit:201});
    const users = await list('users',{id:{$in:votes.map(vote => vote.voter)}});
    const byId = new Map(users.map(user => [user.id,user]));
    return votes.map(({position,voter}) => {
      const {username,display} = byId.get(voter);
      return {position,username,display};
    });
  }

  async function close(id) {
    const result = await patch('polls',{message:id,closed:null},{$set:{closed:Date.now()}});
    if (!result.matchedCount && !await find('polls',{message:id})) fail(404,'Poll unavailable.');
  }

  return { add:create,enrich,vote,voters,close };
}
