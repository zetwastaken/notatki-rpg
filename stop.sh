#!/bin/sh
set -eu
cd "$(dirname "$0")"

if [ "$(uname -s)" = Darwin ]; then
  export PATH="/usr/local/bin:/opt/homebrew/bin:$HOME/.docker/bin:$PATH"
fi

docker compose rm --stop --force atlas
