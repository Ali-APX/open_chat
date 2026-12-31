# MongoDB cutover

The current app runs entirely on MongoDB. The following one-time procedure is for installations migrating data from the old release. Run the exporter separately against a protected backup. It does not run in the current app or container.

1. Pause writes on the old installation and take a verified backup.
2. Run the following in a protected directory. Pass the old database backup path and a new export filename to Python. The exporter reads a consistent snapshot, keeps numeric IDs and converts binary attachment fields to Extended JSON.

```sh
python3 - /protected/previous-backup.sqlite /protected/open-chat-export.ndjson <<'PY'
import base64
import json
import os
import pathlib
import sqlite3
import sys

names = (
    "users", "rooms", "members", "messages", "attachments", "reactions",
    "contacts", "blocks", "reports", "admins", "audit", "recovery_codes",
    "admin_recovery_codes", "message_bookmarks", "polls", "poll_options", "poll_votes",
)

def encode(value):
    if isinstance(value, bytes):
        return {"$binary": {"base64": base64.b64encode(value).decode(), "subType": "00"}}
    raise TypeError("Unsupported export value")

source = sqlite3.connect(pathlib.Path(sys.argv[1]).resolve().as_uri() + "?mode=ro", uri=True)
source.row_factory = sqlite3.Row
destination = os.open(sys.argv[2], os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
try:
    with os.fdopen(destination, "w", encoding="utf-8") as output:
        source.execute("BEGIN")
        existing = {row[0] for row in source.execute("SELECT name FROM sqlite_master WHERE type='table'")}
        for name in names:
            if name in existing:
                for record in source.execute(f'SELECT * FROM "{name}"'):
                    output.write(json.dumps({"collection": name, "record": dict(record)}, default=encode) + "\n")
except BaseException:
    pathlib.Path(sys.argv[2]).unlink()
    raise
finally:
    source.close()
PY
```

3. Set `MONGODB_URI` and explicitly set `MONGODB_DATABASE` to an empty destination. Ensure the app is stopped while importing.

```sh
node --env-file-if-exists=.env tools/import-mongo.js /protected/open-chat-export.ndjson
```

4. Verify collection totals, check representative conversations and an attachment against the old backup, and verify that new record IDs advance beyond imported IDs. For pre-MFA administrators, run the operator enrollment reset before accepting admin traffic. Retain the same server-held attachment and MFA keys. Old browser and push sessions are deliberately excluded from the export.
5. Start the new application against the imported database. Verify authenticating and sending a message between accounts before exposing the new deployment. Keep the old source and the protected export out of the web root and deployment image. If an import fails after a committed batch, retry into another empty database.

Rollback before accepting new writes by routing back to the previous release and preserved database. After accepting writes on MongoDB, reconcile new writes before any rollback to avoid losing messages. Store backups and exports in encrypted storage with restricted access.
