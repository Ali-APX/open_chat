import { createApp } from './index.js';

const port = Number(process.env.PORT ?? 3000);
const host = process.env.HOST ?? '127.0.0.1';
const origin = process.env.APP_ORIGIN ?? `http://localhost:${port}`;
if (process.env.NODE_ENV === 'production' && !origin.startsWith('https://')) {
  throw new Error('Production requires an HTTPS APP_ORIGIN.');
}
createApp({ database:process.env.DATABASE_PATH,origin,attachmentKey:process.env.ATTACHMENT_KEY }).listen(port,host,() => {
  console.log(`Open Chat listening on ${host}:${port}`);
});
