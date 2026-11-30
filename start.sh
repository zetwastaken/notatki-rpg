#!/bin/sh
set -eu
cd "$(dirname "$0")"

platform="$(uname -s)"
if [ "$platform" = Darwin ]; then
  export PATH="/usr/local/bin:/opt/homebrew/bin:$HOME/.docker/bin:$PATH"
fi

# Powłoka wczytuje całą funkcję przed aktualizacją plików, w tym samego skryptu.
main() {
  if [ ! -f .env ]; then
    printf '%s\n' 'Uzupełnij .env na podstawie .env.example.' >&2
    exit 1
  fi
  if ! docker compose ls >/dev/null; then
    printf '%s\n' 'Sprawdź, czy Docker i Docker Compose działają oraz czy masz do nich dostęp.' >&2
    exit 1
  fi

  ATLAS_UID="$(id -u)"
  ATLAS_GID="$(id -g)"
  export ATLAS_UID ATLAS_GID
  if [ "$ATLAS_UID" = 0 ]; then
    printf '%s\n' 'Uruchom start.sh ze swojego zwykłego konta.' >&2
    exit 1
  fi
  if [ -e .git ] && ! git pull --ff-only; then
    printf '%s\n' 'Aktualizacja repozytorium się nie powiodła. Sprawdź komunikat Git powyżej.' >&2
    exit 1
  fi

  docker compose up -d --build --wait --wait-timeout 90 atlas
  binding="$(docker compose port atlas 3000)"
  url="http://localhost:${binding##*:}"
  printf 'Notatki RPG działają pod adresem %s\n' "$url"

  if [ "$platform" = Darwin ] && command -v open >/dev/null; then
    open "$url" >/dev/null 2>&1 &
  elif [ "$platform" = Linux ] && [ -n "${DISPLAY:-}${WAYLAND_DISPLAY:-}" ] && command -v xdg-open >/dev/null; then
    xdg-open "$url" >/dev/null 2>&1 &
  fi
}

main
