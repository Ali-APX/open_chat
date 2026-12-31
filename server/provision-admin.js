import { openSync, closeSync, writeFileSync, unlinkSync } from 'node:fs';
import { adminMfa, storeAdminEnrollment } from './admin-mfa.js';
import { connect, statements } from './db.js';
import { hashPassword, username, validPassword } from './security.js';

const [, , rawName, enrollmentPath, operation] = process.argv;
const name = username(rawName);
const reset = operation === '--reset';
if (!/^[a-z][a-z0-9_]{2,31}$/.test(name) || !enrollmentPath || (operation && !reset)) {
  throw new Error('Usage: provision-admin.js USERNAME ENROLLMENT_FILE [--reset]');
}
if (process.stdin.isTTY) throw new Error('Read the password from a protected secret source via standard input.');

const mfa = adminMfa(process.env.ADMIN_MFA_KEY);
const enrollment = mfa.enroll(name);
process.stdin.setEncoding('utf8');
let password = '';
for await (const chunk of process.stdin) {
  password += chunk;
  if (Buffer.byteLength(password) > 258) throw new Error('Invalid password length.');
}
password = password.replace(/\r?\n$/,'');
if (!validPassword(password) || password.length < 16) throw new Error('Use an administrator password of at least 16 characters.');

const hash = await hashPassword(password);
const db = connect(process.env.DATABASE_PATH ?? './data/chat.sqlite');
let created = false;
try {
  const sql = statements(db);
  sql.transaction(() => {
    const current = sql.one('SELECT 1 FROM admins WHERE username=?',name);
    if (reset ? !current : sql.one('SELECT 1 FROM admins LIMIT 1')) {
      throw new Error(reset ? 'Administrator unavailable.' : 'An administrator already exists. Use --reset for operator recovery.');
    }
    const fd = openSync(enrollmentPath,'wx',0o600);
    created = true;
    try {
      writeFileSync(fd,JSON.stringify({ authenticator:enrollment.uri, recoveryCodes:enrollment.codes },null,2)+'\n');
    } finally { closeSync(fd); }
    if (reset) sql.run('UPDATE admins SET password=? WHERE username=?',hash,name);
    else sql.run('INSERT INTO admins(username,password) VALUES (?,?)',name,hash);
    storeAdminEnrollment(sql,name,enrollment);
    sql.run('INSERT INTO audit(actor,action,target,created) VALUES (?,?,?,?)',name,reset ? 'admin.operator_reset' : 'admin.provision','',Date.now());
  });
  console.log('Administrator enrolled. Transfer the protected enrollment file to your password manager.');
} catch (error) {
  if (created) unlinkSync(enrollmentPath);
  throw error;
} finally { db.close(); }
