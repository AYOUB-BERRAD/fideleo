#!/bin/bash
# Restaure une sauvegarde dans une NOUVELLE base. La base en service n'est jamais modifiée : on
# bascule ensuite en changeant FIDELEO_DATABASE dans .env (et on revient en arrière de même).
set -euo pipefail
cd "$(dirname "$0")"
. ./common.sh

file=${1:-}
[ -f "$file" ] || fail "usage : ./restore.sh /chemin/fideleo-….dump.enc"
key_file=$(setting BACKUP_KEY_FILE)
journal="$(setting BACKUP_DIRECTORY)/effacements.jsonl"
[ -s "$key_file" ] || fail "BACKUP_KEY_FILE est absent ou vide."
[ -f "$journal" ] || fail "journal des effacements introuvable : $journal"

target="fideleo_restore_$(date -u +%Y%m%d%H%M%S)"
compose exec -T postgres createdb -U fideleo_owner "$target"
openssl enc -d -aes-256-cbc -pbkdf2 -iter 600000 -pass "file:$key_file" -in "$file" \
  | compose exec -T postgres pg_restore -U fideleo_owner --exit-on-error -d "$target"

in_target() {
  FIDELEO_DATABASE="$target" compose run --rm --no-deps -T migrate "$@"
}
in_target node dist/cli.js up
in_target node dist/erasure-journal-cli.js replay < "$journal"

cat <<TEXT

Restauration prête dans la base « $target ».
Pour la mettre en service :
  1. dans infra/production/.env : FIDELEO_DATABASE=$target
  2. docker compose --env-file .env -f compose.yaml up -d
La base précédente « $database » est intacte.
TEXT
