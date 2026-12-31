import { clean, cookie, digest, fail, setCookie, token, username, verifyPassword } from './security.js';

export function administration({ one, all, run, transaction }, secure, revoke, mfa, passwordWork) {
  function audit(actor, action, target = '') {
    run('INSERT INTO audit(actor,action,target,created) VALUES (?,?,?,?)',actor,action,target,Date.now());
  }

  return async function route({ method, path, req, res, body, limit }) {
    const key = digest(cookie(req,'oc_admin'));
    if (path === '/api/admin/login' && method === 'POST') {
      limit('admin-login:' + req.socket.remoteAddress,5,600_000);
      const data = await body();
      const name = username(data.username).slice(0,32);
      limit('admin-account:' + name,5,600_000);
      const admin = one('SELECT * FROM admins WHERE username=?',name);
      const valid = await passwordWork(() => verifyPassword(data.password,admin?.password));
      const reject = () => {
        audit('anonymous','admin.login_failed');
        fail(401,'Invalid credentials or authentication code.');
      };
      if (!valid || !mfa.enabled || !admin?.mfa_secret) reject();
      const code = typeof data.code === 'string' ? data.code.trim() : '';
      const timestamp = Date.now();
      const step = mfa.verify(name,admin.mfa_secret,code,timestamp);
      const secret = token();
      const authenticated = transaction(() => {
        const current = one('SELECT password,mfa_secret FROM admins WHERE username=?',name);
        if (!current || current.password !== admin.password || current.mfa_secret !== admin.mfa_secret) return false;
        const consumed = step !== null
          ? run('UPDATE admins SET last_totp_step=? WHERE username=? AND last_totp_step<?',step,name,step)
          : /^[A-Za-z0-9_-]{43}$/.test(code) && run('DELETE FROM admin_recovery_codes WHERE username=? AND digest=?',name,digest(code));
        if (!consumed?.changes) return false;
        run('DELETE FROM admin_sessions WHERE token=? OR expires<=?',key,Date.now());
        run('INSERT INTO admin_sessions VALUES (?,?,?)',digest(secret),name,Date.now()+3_600_000);
        audit(name,step === null ? 'admin.recovery_login' : 'admin.login');
        return true;
      });
      if (!authenticated) reject();
      setCookie(res,'oc_admin',secret,3600,secure);
      return { username:name };
    }
    const activeSession = () => mfa.enabled && one(`SELECT s.username FROM admin_sessions s
      JOIN admins a ON a.username=s.username WHERE s.token=? AND s.expires>? AND a.mfa_secret IS NOT NULL`,key,Date.now());
    const admin = activeSession();
    if (!admin) fail(401,'Administrator sign-in required.');
    if (path === '/api/admin/logout' && method === 'POST') {
      run('DELETE FROM admin_sessions WHERE token=?',key);
      setCookie(res,'oc_admin','',0,secure);
      return { ok:true };
    }
    if (path === '/api/admin/dashboard' && method === 'GET') return {
      users:one('SELECT count(*) AS total FROM users').total,
      conversations:one('SELECT count(*) AS total FROM rooms').total,
      messages:one('SELECT count(*) AS total FROM messages WHERE deleted IS NULL').total,
      pending:one("SELECT count(*) AS total FROM reports WHERE status='Pending'").total,
      reports:all(`SELECT r.id,r.target,r.reason,r.status,r.created,u.username,u.suspended FROM reports r
        JOIN users u ON u.id=r.target ORDER BY r.id DESC LIMIT 100`),
      audit:all('SELECT * FROM audit ORDER BY id DESC LIMIT 50')
    };
    const report = /^\/api\/admin\/reports\/(\d+)$/.exec(path);
    if (report && method === 'PATCH') {
      const current = one('SELECT id,target FROM reports WHERE id=?',Number(report[1]));
      if (!current) fail(404,'Report unavailable.');
      const data = await body();
      const status = clean(data.status,32);
      if (!['Pending','Under Review','Resolved','Rejected','Escalated'].includes(status)) fail(400,'Invalid status.');
      const suspended = data.suspended;
      transaction(() => {
        if (!activeSession()) fail(401,'Administrator sign-in required.');
        run('UPDATE reports SET status=? WHERE id=?',status,current.id);
        audit(admin.username,'report.status',String(current.id));
        if (typeof suspended === 'boolean') {
          run('UPDATE users SET suspended=? WHERE id=?',Number(suspended),current.target);
          if (suspended) run('DELETE FROM sessions WHERE user_id=?',current.target);
          audit(admin.username,suspended ? 'user.suspend' : 'user.restore',String(current.target));
        }
      });
      if (suspended) revoke(current.target);
      return { ok:true };
    }
    fail(404,'Unknown endpoint.');
  };
}
