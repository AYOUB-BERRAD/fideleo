#!/bin/bash
# Sauvegarde chiffrée de la base (à lancer chaque nuit par cron). Contient des données
# personnelles : le fichier est chiffré avant d'être écrit sur le disque.
set -euo pipefail
cd "$(dirname "$0")"
. ./common.sh
umask 077

key_file=$(setting BACKUP_KEY_FILE)
directory=$(setting BACKUP_DIRECTORY)
days=$(setting BACKUP_RETENTION_DAYS)
[ -s "$key_file" ] || fail "BACKUP_KEY_FILE est absent ou vide."
[ -n "$directory" ] || fail "BACKUP_DIRECTORY est vide."
[[ "${days:=14}" =~ ^[0-9]+$ ]] || fail "BACKUP_RETENTION_DAYS doit être un nombre."
mkdir -p "$directory"

name="fideleo-$(date -u +%Y%m%dT%H%M%SZ).dump.enc"
partial="$directory/.$name.partial"
trap 'rm -f "$partial"' EXIT
compose exec -T postgres pg_dump -U fideleo_owner -Fc "$database" \
  | openssl enc -aes-256-cbc -pbkdf2 -iter 600000 -salt -pass "file:$key_file" -out "$partial"

# Relecture complète : une sauvegarde illisible ne compte pas comme une sauvegarde.
openssl enc -d -aes-256-cbc -pbkdf2 -iter 600000 -pass "file:$key_file" -in "$partial" \
  | compose exec -T postgres pg_restore -f /dev/null
mv "$partial" "$directory/$name"

# Effacements demandés par des clients : rejoués après une restauration, sinon une ancienne
# sauvegarde ferait revenir leurs données. Aucune donnée personnelle, un identifiant et une date.
compose run --rm --no-deps -T migrate node dist/erasure-journal-cli.js export \
  > "$directory/.effacements.partial"
mv "$directory/.effacements.partial" "$directory/effacements.jsonl"

# Seules les sauvegardes créées par ce script expirent, et seulement après une réussite.
find "$directory" -maxdepth 1 -type f -name 'fideleo-*.dump.enc' -mtime "+$days" -delete
echo "Sauvegarde terminée : $directory/$name"
