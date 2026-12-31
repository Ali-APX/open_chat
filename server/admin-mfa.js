import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { Secret, TOTP } from 'otpauth';
import { digest, token } from './security.js';

const period = 30;

export function adminMfa(keyValue) {
  const key = keyValue ? Buffer.from(keyValue,'base64') : null;
  if (key && key.length !== 32) throw new Error('ADMIN_MFA_KEY must contain a base64-encoded 32-byte key.');

  function authenticator(name,secret) {
    return new TOTP({ issuer:'Open Chat', label:name, algorithm:'SHA1', digits:6, period, secret });
  }

  return {
    enabled:Boolean(key),
    enroll(name) {
      if (!key) throw new Error('Set ADMIN_MFA_KEY before enrolling an administrator.');
      const secret = new Secret({ size:20 });
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm',key,iv);
      cipher.setAAD(Buffer.from(name));
      const data = Buffer.concat([cipher.update(secret.base32,'utf8'),cipher.final()]);
      return {
        sealed:Buffer.concat([iv,cipher.getAuthTag(),data]).toString('base64'),
        uri:authenticator(name,secret).toString(),
        codes:Array.from({ length:8 },() => token())
      };
    },
    verify(name,sealed,code,timestamp = Date.now()) {
      if (!key || !sealed || !/^\d{6}$/.test(code)) return null;
      const data = Buffer.from(sealed,'base64');
      const decipher = createDecipheriv('aes-256-gcm',key,data.subarray(0,12));
      decipher.setAAD(Buffer.from(name));
      decipher.setAuthTag(data.subarray(12,28));
      const secret = Secret.fromBase32(Buffer.concat([decipher.update(data.subarray(28)),decipher.final()]).toString());
      const delta = authenticator(name,secret).validate({token:code,window:1,timestamp});
      return delta === null ? null : Math.floor(timestamp / (period*1000)) + delta;
    }
  };
}

export function storeAdminEnrollment(sql,name,enrollment) {
  sql.run('UPDATE admins SET mfa_secret=?,last_totp_step=-1 WHERE username=?',enrollment.sealed,name);
  sql.run('DELETE FROM admin_sessions WHERE username=?',name);
  sql.run('DELETE FROM admin_recovery_codes WHERE username=?',name);
  for (const code of enrollment.codes) sql.run('INSERT INTO admin_recovery_codes VALUES (?,?)',name,digest(code));
}
