# MongoDB startup

The standalone startup error means Open Chat reached MongoDB, but the server does not support the multi-document transactions used by the app. A missing `.env` message is informational when the host injects environment variables.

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
