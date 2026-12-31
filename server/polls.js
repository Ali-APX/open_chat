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

export function polls({ one,all,run,transaction }) {
  function add(id,poll) {
    run('INSERT INTO polls(message,multiple,anonymous,closes) VALUES (?,?,?,?)',id,poll.multiple,poll.anonymous,poll.closes);
    for (const [position,label] of poll.options.entries()) {
      run('INSERT INTO poll_options(message,position,label) VALUES (?,?,?)',id,position,label);
    }
  }

  function enrich(messages,user) {
    if (!messages.length) return;
    const ids = messages.map(message => message.id);
    const placeholders = ids.map(() => '?').join(',');
    const rows = all(`SELECT p.*,o.position,o.label,count(v.voter) AS votes,coalesce(max(v.voter=?),0) AS mine
      FROM polls p JOIN poll_options o ON p.message=o.message
      LEFT JOIN poll_votes v ON v.message=o.message AND v.position=o.position
      WHERE p.message IN (${placeholders})
      GROUP BY p.message,o.position ORDER BY p.message,o.position`,user,...ids);
    const grouped = Map.groupBy(rows,row => row.message);
    for (const message of messages) {
      const options = grouped.get(message.id);
      if (!options) continue;
      const { multiple,anonymous,closes,closed } = options[0];
      message.poll = { multiple,anonymous,closes,closed:Boolean(closed || (closes && closes <= Date.now())),
        options:options.map(({ position,label,votes,mine }) => ({ position,label,votes,mine })) };
    }
  }

  function vote(id,user,choices) {
    if (!Array.isArray(choices) || choices.length > 10 ||
        choices.some(choice => !Number.isInteger(choice) || choice < 0 || choice > 9) ||
        new Set(choices).size !== choices.length) fail(400,'Select valid choices.');
    transaction(() => {
      const poll = one('SELECT * FROM polls WHERE message=?',id);
      if (!poll) fail(404,'Poll unavailable.');
      if (poll.closed || (poll.closes && poll.closes <= Date.now())) fail(409,'This poll has closed.');
      const count = one('SELECT count(*) AS total FROM poll_options WHERE message=?',id).total;
      if ((!poll.multiple && choices.length > 1) || choices.some(choice => choice >= count)) fail(400,'Select valid choices.');
      run('DELETE FROM poll_votes WHERE message=? AND voter=?',id,user);
      for (const choice of choices) run('INSERT INTO poll_votes VALUES (?,?,?)',id,choice,user);
    });
  }

  function voters(id) {
    const poll = one('SELECT anonymous FROM polls WHERE message=?',id);
    if (!poll || poll.anonymous) fail(404,'Voters unavailable.');
    return all(`SELECT v.position,u.username,u.display FROM poll_votes v JOIN users u ON v.voter=u.id
      WHERE v.message=? ORDER BY v.position,u.username LIMIT 201`,id);
  }

  function close(id) {
    if (!run('UPDATE polls SET closed=coalesce(closed,?) WHERE message=?',Date.now(),id).changes) fail(404,'Poll unavailable.');
  }

  return { add,enrich,vote,voters,close };
}
