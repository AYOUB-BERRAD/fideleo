# Fonctions communes aux scripts d'exploitation ; à charger depuis infra/production.
compose() {
  docker compose --env-file .env -f compose.yaml "$@"
}

# Lit une valeur de .env sans exécuter le fichier.
setting() {
  sed -n "s/^$1=//p" .env | tail -n 1
}

fail() {
  echo "Erreur : $*" >&2
  exit 1
}

[ -f .env ] || fail "infra/production/.env est absent (copier env.example)."
database=$(setting FIDELEO_DATABASE)
database=${database:-fideleo}
