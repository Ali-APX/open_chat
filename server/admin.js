import { clean, cookie, digest, fail, setCookie, token, username, verifyPassword } from './security.js';

export function administration({find,list,count,add,patch,remove,next,transaction},secure,revoke,mfa,passwordWork) {
  async function audit(actor,action,target = '') {
    await add('audit',{id:await next('audit'),actor,action,target,created:Date.now()});
  }

  return async function route({method,path,req,res,body,limit}) {
    const key = digest(cookie(req,'oc_admin'));
    if (path === '/api/admin/login' && method === 'POST') {
      limit('admin-login:' + req.socket.remoteAddress,5,600_000);
      const data = await body();
      const name = username(data.username).slice(0,32);
      limit('admin-account:' + name,5,600_000);
      const admin = await find('admins',{username:name});
      const valid = await passwordWork(() => verifyPassword(data.password,admin?.password));
      const reject = async () => {
        await audit('anonymous','admin.login_failed');
        fail(401,'Invalid credentials or authentication code.');
      };
      if (!valid || !mfa.enabled || !admin?.mfa_secret) return reject();
      const code = typeof data.code === 'string' ? data.code.trim() : '';
      const timestamp = Date.now();
      const step = mfa.verify(name,admin.mfa_secret,code,timestamp);
      const secret = token();
      const authenticated = await transaction(async () => {
        const current = await find('admins',{username:name,password:admin.password,mfa_secret:admin.mfa_secret});
        if (!current) return false;
        if (step !== null) {
          const result = await patch('admins',{username:name,last_totp_step:{$lt:step}},{$set:{last_totp_step:step}});
          if (!result.matchedCount) return false;
        } else {
          if (!/^[A-Za-z0-9_-]{43}$/.test(code) ||
              !(await remove('admin_recovery_codes',{username:name,digest:digest(code)})).deletedCount) return false;
          await patch('admins',{username:name},{$inc:{recovery_signins:1}});
        }
        await remove('admin_sessions',{$or:[{token:key},{expires:{$lte:timestamp}}]});
        await add('admin_sessions',{token:digest(secret),username:name,expires:timestamp+3_600_000});
        await audit(name,step === null ? 'admin.recovery_login' : 'admin.login');
        return true;
      });
      if (!authenticated) return reject();
      setCookie(res,'oc_admin',secret,3600,secure);
      return {username:name};
    }
    const activeSession = async () => {
      if (!mfa.enabled) return null;
      const session = await find('admin_sessions',{token:key,expires:{$gt:Date.now()}});
      return session && await find('admins',{username:session.username,mfa_secret:{$type:'string'}});
    };
    const admin = await activeSession();
    if (!admin) fail(401,'Administrator sign-in required.');
    if (path === '/api/admin/logout' && method === 'POST') {
      await remove('admin_sessions',{token:key});
      setCookie(res,'oc_admin','',0,secure);
      return {ok:true};
    }
    if (path === '/api/admin/dashboard' && method === 'GET') {
      const reports = await list('reports',{}, {sort:{id:-1},limit:100});
      const targets = await list('users',{id:{$in:reports.map(report => report.target)}});
      const byId = new Map(targets.map(user => [user.id,user]));
      return {
        users:await count('users',{}),
        conversations:await count('rooms',{}),
        messages:await count('messages',{deleted:null}),
        pending:await count('reports',{status:'Pending'}),
        reports:reports.map(({actor,...report}) => ({
          ...report,username:byId.get(report.target)?.username ?? 'Unavailable',suspended:byId.get(report.target)?.suspended ?? 0
        })),
        audit:await list('audit',{}, {sort:{id:-1},limit:50})
      };
    }
    const report = /^\/api\/admin\/reports\/(\d+)$/.exec(path);
    if (report && method === 'PATCH') {
      const current = await find('reports',{id:Number(report[1])});
      if (!current) fail(404,'Report unavailable.');
      const data = await body();
      const status = clean(data.status,32);
      if (!['Pending','Under Review','Resolved','Rejected','Escalated'].includes(status)) fail(400,'Invalid status.');
      const suspended = data.suspended;
      await transaction(async () => {
        if (!await activeSession()) fail(401,'Administrator sign-in required.');
        await patch('reports',{id:current.id},{$set:{status}});
        await audit(admin.username,'report.status',String(current.id));
        if (typeof suspended === 'boolean') {
          await patch('users',{id:current.target},{$set:{suspended:Number(suspended)}});
          if (suspended) {
            const sessions = await list('sessions',{user_id:current.target});
            await remove('push_subscriptions',{session:{$in:sessions.map(session => session.token)}});
            await remove('sessions',{user_id:current.target});
          }
          await audit(admin.username,suspended ? 'user.suspend' : 'user.restore',String(current.target));
        }
      });
      if (suspended) revoke(current.target);
      return {ok:true};
    }
    fail(404,'Unknown endpoint.');
  };
}
