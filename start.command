#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
export PATH="/usr/local/bin:/opt/homebrew/bin:$HOME/.docker/bin:$PATH"
if [[ ! -f .env ]]; then
  printf '%s\n' 'Uzupełnij .env na podstawie .env.example.'
  exit 1
fi
if ! docker compose ls >/dev/null; then
  printf '%s\n' 'Uruchom lub wznów Docker Desktop i otwórz ponownie start.command.'
  exit 1
fi
export ATLAS_UID="$(id -u)" ATLAS_GID="$(id -g)"
if [[ "$ATLAS_UID" == 0 ]]; then
  printf '%s\n' 'Uruchom start.command ze swojego zwykłego konta.'
  exit 1
fi
docker compose up -d --wait --wait-timeout 90
binding="$(docker compose port atlas 3000)"
port="${binding##*:}"
printf 'Atlas działa pod adresem http://localhost:%s\n' "$port"
if command -v open >/dev/null; then open "http://localhost:$port"; fi
