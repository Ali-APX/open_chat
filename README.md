# Open Chat

Open Chat is a self-hostable messaging application with a browser client, a Node.js HTTP and WebSocket server, and a SQLite database. This repository ships the messaging foundation and its first security upgrade.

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

- Account registration, login, profile and theme preferences, session listing and revocation, password changes, and recovery codes. Each successful recovery invalidates all outstanding codes and sessions for that account.
- Private direct chats, public and private groups and channels, member addition, public discovery and joining, and owner-only channel posts.
- Text messaging, replies, reaction toggles, editing, deletion, read markers, typing events, search, conversation pinning and archiving, and server-side drafts. WebSockets signal changes. The client reloads persisted state on reconnect. Sends use an idempotency key.
- Contact addition and removal from user profiles, direct-message blocking, and account reports.
- Optional PNG, JPEG, and PDF attachments, with file signatures, a 2 MiB limit, a 32 MiB user quota, encrypted storage, and membership-checked downloads. Downloads use attachment disposition.
- A separate administration interface at `/admin` for aggregate counts, report review, account suspension, and audit history. Administrative sign-in requires a password and a TOTP or single-use recovery code. Administrative routes have no message history access.
- Responsive desktop and mobile navigation, a web app manifest, and an offline cache limited to the public application shell. Optional Web Push sends generic activity notifications and respects conversation muting.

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

Alternatively, set an HTTPS `APP_ORIGIN` in a protected `.env` and run `docker compose up --build -d`. Configure your reverse proxy to terminate TLS, redirect HTTP to HTTPS, and pass WebSocket upgrades. Restrict `/admin`, `/admin.js` and `/api/admin/*` to an administrative network or access gateway. Keep the loopback binding in the Compose configuration. Monitor `/api/health` through the HTTPS proxy. Behind a shared proxy, application IP limits apply to the proxy connection. Enforce per-client abuse limits at the reverse proxy or access gateway.

### Administrator enrollment

Set `ADMIN_MFA_KEY` to a separate base64-encoded random 32-byte key in the deployment secret manager. Back up the key separately from the database. Migration 004 invalidates old administrator sessions. Existing administrators must enroll using `--reset` before signing in again.

```sh
docker compose exec -T app node server/provision-admin.js operator /app/data/admin-enrollment.json < /path/to/protected/admin-password
```

The command creates a new mode-0600 file containing the authenticator enrollment URI and recovery codes. Transfer it securely to the administrator, import the URI into an authenticator, store the recovery codes separately, and remove the enrollment file before backing up the volume. Keep the password out of command arguments and history. Authorized operators can reset access by running the same command with `--reset` and a new password and enrollment filename. Reset replaces the authenticator and recovery codes and revokes existing administrator sessions.

### Browser notifications

Set `VAPID_SUBJECT` to an operator contact URI such as `mailto:ops@example.org`. Generate VAPID keys using `npm exec -- web-push generate-vapid-keys` in a trusted terminal. Store `VAPID_PRIVATE_KEY` in your deployment secret manager and provide the paired `VAPID_PUBLIC_KEY`. Enable notifications under Settings on a supported browser using HTTPS. Signing out or revoking a session removes its subscription. The server sends an empty push payload to supported provider endpoints. The service worker displays generic activity and opens Open Chat when clicked. Delivery is best effort. Configure and verify real push delivery on your deployment before relying on it.

### Backups

Run `node server/backup.js /protected/path/chat-backup.sqlite` with `DATABASE_PATH` pointing to the live database. The helper uses SQLite's online backup API and refuses to overwrite an existing backup. Store backups in encrypted off-host storage, retain the separate deployment keys, and rehearse restoration into a fresh volume without replacing the live database. Test reading the restored database before redirecting production traffic.

Migrations are applied on startup. The Node process uses SQLite WAL and in-memory WebSocket fan-out and rate limits. Deploy a single application process against this database.

## Release limitations

This build is a development foundation. Messages are stored as plaintext in SQLite. Attachment encryption uses a server-held key. End-to-end encryption, device identity verification, and key distribution are unimplemented.

Other specification items remain open, including administrative role delegation, invitation and join-request management, advanced group moderation, broader file support and malware scanning, voice and video capture, exports and account deletion, distributed operation, and load testing. The browser checks use Chromium desktop and a mobile viewport. Device, Safari, deployment, independent security review, and production-readiness checks remain outstanding.
