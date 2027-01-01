# MongoDB startup

Older builds reject standalone MongoDB. The current build detects it and supports it through a single-process write journal. A missing `.env` message is informational when the host injects environment variables.

## Standalone MongoDB on a Node.js host

For a fresh deployment on Runflare or another Node.js host:

1. Set `MONGODB_URI` to the host-provided standalone connection string. Remove any manually appended `replicaSet` parameter. Set `MONGODB_DATABASE` to your intended database name and `APP_ORIGIN` to your public HTTPS URL (an origin only, without a path). Production now defaults to `HOST=0.0.0.0`; set it explicitly only when your host requires a different bind address.
2. Run `npm ci` for install and `npm start` for startup. Run **one app instance** against the database. Use stop-first deployments so the old process releases the database lock before the new process starts. A fresh database needs no import.
3. Run `npm run diagnose` to perform read-only checks of the runtime, configuration, MongoDB topology, and standalone lock state. It never prints the connection URI or secrets.
3. Check `GET /api/health`. Create a test account and verify messaging before inviting users.

Standalone uses a durable undo log and serializes database operations within the app process. The application database account needs write permission for the lock and journal collections. Other processes must not write directly to the app database while Open Chat is running. Stop the app before using maintenance scripts that open the database through the application adapter. MongoDB must support journaled writes.

After an idle stop, a new process waits for the old lease to expire and then takes ownership automatically. A lock from the previous release without a lease gets one short grace period. A forced stop during a write or an ambiguous write failure can still leave the exclusive lock in place. Stop **every** instance using that database, then run `npm run recover:standalone -- --all-instances-stopped` with the same `MONGODB_URI` and an explicitly set `MONGODB_DATABASE`. The command reverses incomplete writes and removes the stale lock. Start one app instance again. Never run recovery while an instance is still running. Standalone mode does not support overlapping deployments or multiple app replicas.

## Server selection timeout

At startup the driver waits up to 30 seconds for a suitable MongoDB server. If it times out, verify that the MongoDB service is healthy, and that Open Chat and MongoDB share the same private network on your host. Use the connection address supplied to the Node.js service by the provider. Run connectivity checks from the Node.js service, where private hostnames are expected to resolve. For example, check a private hostname and port without including credentials:

```sh
node -e 'const s=require("node:net").connect(27017,process.argv[1]);s.setTimeout(5000,()=>s.destroy(new Error("TCP connection timed out")));s.once("connect",()=>{console.log("MongoDB port reachable");s.end()});s.once("error",e=>{console.error(e.code||e.message);process.exitCode=1})' mongo-private-hostname
```

If TCP is reachable, check the provider's TLS, authentication database, and topology options. Use the existing standalone URI without an added `replicaSet` option. A successful TCP check alone does not confirm MongoDB authentication.

## Managed deployment

Use a replica set or sharded MongoDB service and copy its connection URI into `MONGODB_URI` in the Open Chat service settings. Keep `MONGODB_DATABASE` set to the intended database. Restart the app and check `GET /api/health`.

## Existing self-managed database

Back up the current database before changing its topology. Keep the existing data volume. Configure MongoDB with a replica set name, for example `replication.replSetName: openchat` in its configuration file or `--replSet openchat` in its container command. Keep database access private and preserve authentication. Authenticated self-managed replica sets need supported internal member authentication, such as a keyfile.

Restart MongoDB with the new configuration. From an authorized MongoDB shell, initialize the set once using a stable hostname that MongoDB and the app can reach:

```javascript
rs.initiate({
  _id: "openchat",
  members: [{ _id: 0, host: "mongo:27017" }]
})
db.hello().isWritablePrimary
```

Here `mongo` is an example Docker service name. Replace it with the actual reachable hostname. After the shell reports a writable primary, update the existing application URI with `replicaSet=openchat`, preserving credentials and connection options. For example, an unauthenticated development-only URI on a private Docker network is `mongodb://mongo:27017/?replicaSet=openchat`. Inside the app container, `localhost` refers to that container.

## Local development

Run `docker compose -f compose.dev.yaml up -d --wait`. The initialization service applies only to the loopback-bound development stack. Use the URI from `.env.example` when running the app on the host.

## Fresh bundled database on a Docker Compose host

If your provider only offers standalone MongoDB and supports Docker Compose, the bundled stack can initialize a separate authenticated single-node replica set. It uses a persistent volume and does not publish a MongoDB port. It does not import data from the managed database.

In a private directory on the Docker host, create the keyfile from the repository root:

```sh
(umask 077; openssl rand -base64 756 > mongo-keyfile)
```

Set `OPEN_CHAT_MONGO_ADMIN` to an administrator username other than `openchat`. Generate two separate random passwords with `openssl rand -hex 32` and set `OPEN_CHAT_MONGO_ADMIN_PASSWORD` and `OPEN_CHAT_MONGO_PASSWORD` in your protected Compose environment. Use a URL-safe application password, since it is inserted into the internal MongoDB URI. Set `APP_ORIGIN` to the public HTTPS address and keep any existing application secrets.

```sh
docker compose -f compose.yaml -f compose.mongo.yaml up -d --build --wait
```

The overlay sets `MONGODB_URI` only for this Compose deployment. Keep the keyfile, credentials, and named database volume across restarts. On a host that only runs a single Node.js service, ask the provider whether it supports a private Docker Compose stack or run this stack on a Compose-capable host. A single-node replica set provides transactions and needs backups. It provides no database failover.
