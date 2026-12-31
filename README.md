# Open Chat

Open Chat is a self-hostable messaging application with a browser client, a Node.js HTTP and WebSocket server, and a SQLite database. This repository implements the first working release slice of the messaging specification.

## Local development

Requires Node.js 24 and npm. Chromium is required for the browser test.

```sh
npm ci
npm start
```

Open `http://localhost:3000`. Use the same hostname as `APP_ORIGIN` so cookie-authenticated requests and WebSockets pass the origin check. Accounts require a username and a password of at least 12 characters. Copy `.env.example` to `.env` when you need custom settings.

```sh
npm run build
npm test
npm run test:browser
```

There is no frontend compilation step. The build command checks JavaScript syntax. The browser test uses Chromium via Playwright. Set `CHROMIUM_PATH` when Chromium is installed elsewhere. Both integration suites provision their own accounts.

## Implemented workflows

- Account registration, login, profile and theme preferences, session listing and revocation, and recovery codes. Each successful recovery invalidates all outstanding codes and sessions for that account.
- Private direct chats, public and private groups and channels, member addition, public discovery and joining, and owner-only channel posts.
- Text messaging, replies, reaction toggles, editing, deletion, read markers, typing events, search, conversation pinning and archiving, and server-side drafts. WebSockets signal changes. The client reloads persisted state on reconnect. Sends use an idempotency key.
- Contact addition and removal from user profiles, direct-message blocking, and account reports.
- Optional PNG, JPEG, and PDF attachments, with file signatures, a 2 MiB limit, a 32 MiB user quota, encrypted storage, and membership-checked downloads. Downloads use attachment disposition.
- A separate administration interface at `/admin` for aggregate counts, report review, account suspension, and audit history. Administrative routes have no message history access.
- Responsive desktop and mobile navigation, a web app manifest, and an offline cache limited to the public application shell.

## Deploy a single instance

Provide a TLS reverse proxy, a persistent volume, and an exact HTTPS `APP_ORIGIN`. The proxy must forward WebSocket upgrades for `/live`. Keep the application listener behind the proxy. The health endpoint is `GET /api/health`.

```sh
docker build -t open-chat .
docker volume create open-chat-data
docker run -d --name open-chat \
  --mount source=open-chat-data,target=/app/data \
  -p 127.0.0.1:3000:3000 \
  -e APP_ORIGIN=https://chat.example.com \
  open-chat
```

If your build runs behind a TLS-inspecting proxy, mount its trusted CA at build time. For Codex Cloud:

```sh
docker build --secret "id=proxy_ca,src=$CODEX_PROXY_CERT" -t open-chat .
```

Set `ATTACHMENT_KEY` through your deployment secret manager to enable attachments. Generate a base64-encoded random 32-byte key using a trusted generator such as `openssl rand -base64 32`. Preserve the same key across restarts and store a protected backup. Files encrypted with a lost key become unreadable. Use SQLite's backup facilities for consistent backups of the live database, and verify restoration separately.

For initial administrator provisioning, run the following command using a password obtained from a protected secret source. Keep that value out of shell arguments and command history. Restrict access to the administration interface at the reverse proxy before exposing an instance.

```sh
docker exec -i open-chat node server/provision-admin.js operator < /path/to/protected/admin-password
```

Migrations are applied on startup. The Node process uses SQLite WAL and in-memory WebSocket fan-out and rate limits. Deploy a single application process against this database.

## Release limitations

This build is a development foundation. Messages are stored as plaintext in SQLite. Attachment encryption uses a server-held key. End-to-end encryption, device identity verification, and key distribution are unimplemented.

Other specification items remain open, including MFA and administrative role delegation, invitation and join-request management, advanced group moderation, broader file support and malware scanning, push notifications, voice and video capture, exports and account deletion, distributed operation, and load testing. The browser checks use Chromium desktop and a mobile viewport. Device, Safari, deployment, independent security review, and production-readiness checks remain outstanding.
