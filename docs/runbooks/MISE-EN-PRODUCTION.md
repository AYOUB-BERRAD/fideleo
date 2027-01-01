# Mise en production de Fideleoo

Pour un serveur Linux (ADR-012) : 2 processeurs, 4 Go de mémoire, 40 Go de disque,
Docker avec Compose, Git, OpenSSL et Node 24. Ports ouverts : 22 (administration), 80 et 443.

Cette procédure a été jouée en local, certificat local compris. Elle n'a pas encore été jouée chez
un hébergeur.

## 1. Avant de commencer

- Le domaine pointe vers l'adresse du serveur.
- WorkOS, environnement Production : application « commerçants » avec `https://<domaine>/callback`,
  application « clients » avec `https://<domaine>/join/callback`, page d'accueil `https://<domaine>`,
  Google et Apple avec de vrais identifiants.
- Double vérification du compte opérateur (à essayer d'abord dans l'environnement Staging) : dans
  WorkOS, Authentication → Features → Multi-factor auth, choisir **Optional**, jamais **Required** :
  ce mode l'imposerait aussi aux commerçants et aux clients. Créer ensuite une organisation qui
  contient le seul compte opérateur et y exiger la double vérification. Se reconnecter et vérifier
  que le code est bien demandé, y compris par Google.
- Google Wallet : accès en publication accordé.
- Pages légales relues, déclaration CNDP faite. Garder `CUSTOMER_IMPORT_ENABLED=false` tant qu'elle ne
  couvre pas l'import de listes de clients (ADR-025).

## 2. Première installation

```bash
git clone <dépôt> fideleo && cd fideleo/infra/production
cp env.example .env && chmod 600 .env        # puis remplir .env
sudo mkdir -p /etc/fideleo /var/backups/fideleo
sudo sh -c 'umask 077; openssl rand -hex 32 > /etc/fideleo/backup.key'
node check-env.mjs                            # doit finir par « Configuration prête. »
docker compose --env-file .env -f compose.yaml build
docker compose --env-file .env -f compose.yaml up -d
```

Copier `.env` et `backup.key` dans un gestionnaire de mots de passe, hors du serveur.

Les mots de passe de la base sont lus à sa création seulement : les changer ensuite dans `.env` ne
suffit pas, il faut aussi `ALTER ROLE … PASSWORD` dans PostgreSQL.

## 3. Vérifications après chaque mise en ligne

1. `docker compose --env-file .env -f compose.yaml ps` : tout est `Up`, `migrate` est terminé.
2. `https://<domaine>/status` répond 200 avec `"status":"ok"`.
3. `https://<domaine>/` sans connexion mène à `/fideleoo` ; `/fideleoo`, `/confidentialite` et `/conditions` s'affichent.
4. Sur `/fideleoo`, « Connexion » mène le compte opérateur à `/admin` et un commerçant à son espace.
5. Un commerce de test s'inscrit, un téléphone reçoit la carte, la caisse la scanne, la carte change.

## 4. Sauvegarde

Chaque nuit, avec cron (utilisateur qui a accès à Docker, au dossier et à la clé) :

```cron
30 2 * * * /chemin/fideleo/infra/production/backup.sh >> /var/log/fideleo-backup.log 2>&1
```

`backup.sh` chiffre la base, relit le fichier en entier et met à jour `effacements.jsonl` (les
clients qui ont demandé leur effacement). Le dossier entier est ensuite copié chez un autre
fournisseur. Sans cette copie, perdre le serveur fait perdre toutes les données.

## 5. Restauration

```bash
./restore.sh /var/backups/fideleo/fideleo-<date>.dump.enc
```

Le script crée une nouvelle base, applique les migrations manquantes, rejoue les effacements et
affiche la ligne à changer dans `.env`. La base en service n'est jamais touchée. À essayer une fois
par mois.

Pendant un incident où les passages doivent cesser, arrêter d'abord l'écriture :
`docker compose --env-file .env -f compose.yaml stop web api worker`.

## 6. Mise à jour

```bash
./backup.sh
git fetch && git checkout <version>
# FIDELEO_RELEASE=<version> dans .env
docker compose --env-file .env -f compose.yaml build
docker compose --env-file .env -f compose.yaml up -d
```

Les migrations passent avant l'API. Prévoir une à deux minutes de coupure. Retour en arrière sans
migration nouvelle : remettre l'ancien `FIDELEO_RELEASE` et relancer `up -d`. Avec une migration :
restaurer la sauvegarde faite juste avant.

## 7. Surveillance

- Une sonde externe appelle `https://<domaine>/status` chaque minute et prévient si la réponse n'est
  pas 200. Diagnostic : [OPS-WORKER-STALLED](OPS-WORKER-STALLED.md).
- Une tâche du worker en échec est réessayée après 1 à 15 secondes sans arrêter les autres. Après dix
  échecs de suite, le worker s'arrête et Docker le relance ; `/status` répond 503 pendant ce temps.
- `docker compose … logs api` : une erreur inattendue porte le code `API_UNEXPECTED_ERROR` et le numéro
  de requête renvoyé à l'utilisateur.

## 8. Limites connues

- Un seul serveur : une panne arrête le service.
- Les limites des formulaires publics comptent par instance web.
- Les webhooks de logiciels de caisse ne sont pas exposés. L'ouvrir au premier raccordement réel.
