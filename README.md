# Open Chat

Open Chat is a self-hostable browser messaging application. The Node.js server uses MongoDB for application data and WebSockets for realtime updates. Standalone MongoDB works with one Open Chat process per database. Replica sets and sharded deployments use native MongoDB transactions.

## Local development

Requires Node.js 24 or later and MongoDB. With an existing MongoDB server, set the connection URI in an environment variable or in `.env`, then run `npm ci` and `npm start`. The optional local Compose configuration binds its development-only database to loopback.

```sh
docker compose -f compose.dev.yaml up -d --wait
cp .env.example .env
npm ci
npm start
```

The development stack initializes its replica set automatically and waits for a writable primary. Open `http://localhost:3000` using the exact hostname in `APP_ORIGIN`.

```sh
npm run build
npm test
npm run test:browser
```

The integration and Chromium tests each use a fresh, randomly named MongoDB database. Set `MONGODB_TEST_URI` to run against a standalone server or a different replica set and `CHROMIUM_PATH` for a custom Chromium executable.

## Features

- Accounts, profile and theme preferences, recovery codes, password changes, and session revocation.
- Direct messages, public and private groups and channels, discovery and realtime updates.
- Replies, edits, deletion, read markers, typing, reactions, and drafts. Users can opt out of sharing typing events or direct-chat read receipts. Reads recorded while sharing is off are kept private unless a newer read is later shared.
- Private conversation folders and an unread filter. Folder membership is saved per account.
- Text forwarding between conversations the user can access and write to. The forwarded copy carries the forwarding user's identity.
- Scheduled text messages with revision and cancellation. The application stores queued messages in MongoDB, checks posting permission at delivery, and resumes due messages after a restart. Failed permission checks remain visible on the scheduled list.
- Saved messages with personal notes, conversation pins, message pins, and message search by text, sender, UTC date, and message type.
- Safe message formatting with bold, italics, underlining, strikeout, code, links, lists, quotes, and spoilers. Raw HTML is displayed as text.
- Single-choice and multiple-choice polls, anonymous or public voting, vote revisions, and manual or scheduled closing.
- Optional PNG, JPEG, and PDF attachments with server-key encryption, upload validation, storage quotas, and membership-checked downloads.
- Administrator MFA, reports and suspensions, audit history, and optional privacy-preserving Web Push.

## Configuration and deployment

For a Node.js host with standalone MongoDB, follow the [standalone deployment guide](docs/mongo-startup.md#standalone-mongodb-on-a-nodejs-host). A Docker Compose host can also run the bundled private, authenticated replica set described in that guide.

Use an authenticated MongoDB server with persistent storage, TLS, backups and a restricted network. Give the app a database-scoped MongoDB account. Configure an exact HTTPS `APP_ORIGIN` and forward WebSocket upgrades for `/live`. Keep the app listener behind the TLS reverse proxy and restrict administrative routes at the proxy or access gateway. Keep the Compose loopback binding and use a MongoDB URI reachable from the application container.

Set secrets through your deployment secret manager or a protected environment file. For direct Node.js deployments, production defaults to `HOST=0.0.0.0` while local development defaults to loopback. Run `npm run diagnose` for read-only runtime, configuration, MongoDB topology, and standalone-lock checks; its output never includes the MongoDB URI or secret values.

| Variable | Purpose |
| --- | --- |
| `MONGODB_URI` | Required replica-set URI |
| `MONGODB_DATABASE` | Destination database, defaults to `open_chat` |
| `APP_ORIGIN` | Exact public HTTPS origin |
| `ATTACHMENT_KEY` | Optional base64-encoded random 32-byte key for attachment encryption |
| `ADMIN_MFA_KEY` | Separate base64-encoded random 32-byte key required for admin login |
| `VAPID_SUBJECT`, `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` | Optional Web Push keys and operator contact URI |

```sh
docker compose up --build -d
```

In a TLS-inspecting build environment such as Codex Cloud, build the image with the trusted proxy CA mounted as a BuildKit secret:

```sh
docker build --secret "id=proxy_ca,src=$CODEX_PROXY_CERT" -t open-chat .
```

Monitor `GET /api/health` through the HTTPS reverse proxy. Preserve the attachment and MFA keys independently of backups. Test backup restoration into a separate database before relying on your provider's backups. For self-hosted replica sets use MongoDB Database Tools and a consistent dump or managed snapshot. Enforce per-client abuse limits at the reverse proxy. Run a single application process until realtime fan-out and limits are shared across processes.

### Administrator enrollment

Provide the administrator password via standard input from a protected secret source. Transfer the resulting mode-0600 enrollment file securely, enroll the authenticator, store recovery codes separately, and remove the enrollment file after transfer. Use `--reset` with a new filename to rotate the password, MFA credentials and recovery codes and revoke current administrator sessions.

```sh
docker compose exec -T app node server/provision-admin.js operator /app/operator/initial-enrollment.json < /path/to/protected/admin-password
```

### Data cutover from the previous release

Quiesce writes to the previous release and take a verified backup before exporting. Use the export procedure in [the migration guide](docs/mongo-cutover.md). Import into an empty MongoDB database and preserve numeric identifiers and encryption keys. Browser sessions and push subscriptions are recreated after users sign back in and opt in again. Retain the old backup separately until acceptance is complete.

## Release limitations

Message contents are readable by the database operator. Attachment encryption uses a server-held key. End-to-end encryption, live push delivery verification, and the remaining product work are tracked in the [feature matrix](docs/feature-matrix.md).
