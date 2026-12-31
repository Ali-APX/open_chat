import { createApp } from './index.js';
import { MongoStartupError } from './mongo-connection.js';

const port = Number(process.env.PORT ?? 3000);
const host = process.env.HOST ?? '127.0.0.1';
const origin = process.env.APP_ORIGIN ?? `http://localhost:${port}`;
if (process.env.NODE_ENV === 'production' && !origin.startsWith('https://')) {
  throw new Error('Production requires an HTTPS APP_ORIGIN.');
}
const app = await createApp({
  origin,attachmentKey:process.env.ATTACHMENT_KEY,adminMfaKey:process.env.ADMIN_MFA_KEY,
  vapid:{subject:process.env.VAPID_SUBJECT,publicKey:process.env.VAPID_PUBLIC_KEY,privateKey:process.env.VAPID_PRIVATE_KEY}
}).catch(error => {
  if (!(error instanceof MongoStartupError)) throw error;
  console.error(error.message);
  process.exitCode = 1;
  return null;
});
if (app) {
  app.listen(port,host,() => console.log(`Open Chat listening on ${host}:${port}`));
  for (const signal of ['SIGINT','SIGTERM']) process.once(signal,() => app.close());
}
