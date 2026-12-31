#!/bin/bash
set -euo pipefail

install -o mongodb -g mongodb -m 0400 /run/secrets/mongo_keyfile /run/open-chat-mongo-keyfile
exec /usr/local/bin/docker-entrypoint.sh mongod --replSet openchat --bind_ip_all --keyFile /run/open-chat-mongo-keyfile
