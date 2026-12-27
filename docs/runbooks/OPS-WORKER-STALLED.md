# OPS-WORKER-STALLED — Worker en échec ou sans heartbeat

## Signal sûr

Interroger `GET /v1/health/operations`. Cette route publique ne contient ni tenant, ni identifiant
d'instance, ni payload métier. Elle répond `200` uniquement avec `status: ok`; `degraded`, `stalled`,
`unknown` et une indisponibilité de la lecture opérationnelle répondent `503`.

Les codes exploitables sont :

- `WORKER_COMPONENT_FAILED` : un composant a échoué dans la fenêtre courante ;
- `WORKER_HEARTBEAT_STALE` : aucune instance n'a écrit de heartbeat assez récent ;
- `WORKER_HEARTBEAT_MISSING` : aucun worker n'a encore écrit d'observation ;
- `WORKER_HEALTH_UNAVAILABLE` : l'API ne peut pas lire l'état opérationnel PostgreSQL.

Un échec isolé est réessayé après 1 à 15 secondes, sans arrêter les autres tâches. Dix échecs de suite
arrêtent le processus (`WORKER_FATAL`) : le superviseur le relance avec des connexions neuves.

La fenêtre locale par défaut est `WORKER_HEARTBEAT_MAX_AGE_MS=120000`. C'est un réglage technique,
pas un SLA accepté. Le fournisseur d'alertes et le routage d'astreinte restent à décider avec
l'hébergement.

## Diagnostic

1. Vérifier `/v1/health/ready`. Si PostgreSQL ou Redis est `down`, rétablir cette dépendance avant de
   relancer le worker.
2. Lire `failureCode` et `failedComponent` dans `/v1/health/operations`. Ne copier aucun secret,
   chaîne de connexion ou payload client dans un ticket ou un journal.
3. Vérifier que le processus worker utilise le même release que l'API et que
   `DATABASE_WORKER_URL`, `DATABASE_URL` et `REDIS_URL` existent dans son magasin de secrets. Ne pas
   afficher leurs valeurs.
4. Consulter les logs structurés par `operation_id`. Les seuls événements attendus sont
   `WORKER_ITERATION_COMPLETED`, `WORKER_ITERATION_FAILED` et `WORKER_FATAL`; aucun message d'erreur
   fournisseur ou contenu métier ne doit y figurer.

## Reprise testable

1. Arrêter proprement le worker avec `SIGTERM` et attendre la fermeture PostgreSQL/Redis.
2. Redémarrer une seule instance du même release.
3. Dans les deux minutes, vérifier que `GET /v1/health/operations` passe à `200` avec
   `status: ok`, un `observedAt` récent et des compteurs numériques bornés.
4. Vérifier que la file durable reprend sans mutation manuelle : les compteurs `processed` peuvent
   progresser, tandis que les retries/idempotency existants restent la source de reprise.
5. Si le statut reste `stalled`, tester la connexion du rôle worker sans imprimer l'URL, puis
   escalader avec le code fixe et les `x-request-id` / `x-correlation-id` de la réponse.

Une observation stale ne doit jamais servir à autoriser une mutation. Cette projection est réservée
au diagnostic et à un futur mécanisme d'alerte.
