import { connect, statements } from './db.js';
import { hashPassword, username, validPassword } from './security.js';

const name = username(process.argv[2]);
if (!/^[a-z][a-z0-9_]{2,31}$/.test(name)) throw new Error('Provide an administrator username.');
if (process.stdin.isTTY) throw new Error('Read the password from a protected secret source via standard input.');
process.stdin.setEncoding('utf8');
let password = '';
for await (const chunk of process.stdin) {
  password += chunk;
  if (Buffer.byteLength(password) > 258) throw new Error('Invalid password length.');
}
password = password.replace(/\r?\n$/,'');
if (!validPassword(password) || password.length < 16) throw new Error('Use an administrator password of at least 16 characters.');
const db = connect(process.env.DATABASE_PATH ?? './data/chat.sqlite');
try {
  const { one,run,transaction } = statements(db);
  const hash = await hashPassword(password);
  transaction(() => {
    if (one('SELECT 1 FROM admins LIMIT 1')) throw new Error('An administrator has already been provisioned.');
    run('INSERT INTO admins VALUES (?,?)',name,hash);
    run('INSERT INTO audit(actor,action,target,created) VALUES (?,?,?,?)',name,'admin.provision','',Date.now());
  });
  console.log('Administrator provisioned.');
} finally { db.close(); }
