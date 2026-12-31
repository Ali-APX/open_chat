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
