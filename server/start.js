import { createApp } from './index.js';
import { MongoStartupError } from './mongo-connection.js';

const port = Number(process.env.PORT ?? 3000);
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error('PORT must be an integer between 1 and 65535.');
}
const host = process.env.HOST ?? (process.env.NODE_ENV === 'production' ? '0.0.0.0' : '127.0.0.1');
const configuredOrigin = process.env.APP_ORIGIN ?? `http://localhost:${port}`;
let parsedOrigin;
try {
  parsedOrigin = new URL(configuredOrigin);
} catch {
  throw new Error('APP_ORIGIN must be a valid HTTP or HTTPS origin.');
}
if (!['http:','https:'].includes(parsedOrigin.protocol) || parsedOrigin.username || parsedOrigin.password ||
    parsedOrigin.pathname !== '/' || parsedOrigin.search || parsedOrigin.hash) {
  throw new Error('APP_ORIGIN must contain only an origin, without credentials, path, query, or fragment.');
}
const origin = parsedOrigin.origin;
if (process.env.NODE_ENV === 'production' && parsedOrigin.protocol !== 'https:') {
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
