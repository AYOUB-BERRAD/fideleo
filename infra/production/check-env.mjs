import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';

const databasePasswords = [
  'FIDELEO_OWNER_DB_PASSWORD',
  'FIDELEO_APP_DB_PASSWORD',
  'FIDELEO_WORKER_DB_PASSWORD',
];
const applicationSecrets = [
  'WORKOS_COOKIE_PASSWORD',
  'JOIN_COOKIE_SECRET',
  'CRM_CURSOR_SECRET',
  'WALLET_CARD_CODE_SECRET',
];
const workOs = [
  'WORKOS_API_KEY',
  'WORKOS_CLIENT_ID',
  'WORKOS_CUSTOMER_API_KEY',
  'WORKOS_CUSTOMER_CLIENT_ID',
];

/**
 * Relit la configuration avant une mise en production (FID-99). Les messages nomment la variable,
 * jamais sa valeur. Une erreur bloque ; un avertissement signale une fonction éteinte.
 */
export function checkProductionEnvironment(environment) {
  const errors = [];
  const warnings = [];
  const value = (key) => environment[key]?.trim() ?? '';

  const domain = value('FIDELEO_DOMAIN');
  if (!/^(?=.{4,253}$)([a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/u.test(domain))
    errors.push('FIDELEO_DOMAIN : domaine attendu, en minuscules, sans https:// ni barre finale.');

  for (const key of databasePasswords)
    if (!/^[A-Za-z0-9]{32,}$/u.test(value(key)))
      errors.push(`${key} : 32 lettres ou chiffres au moins (openssl rand -hex 32).`);
  for (const key of applicationSecrets)
    if (value(key).length < 32)
      errors.push(`${key} : 32 caractères au moins (openssl rand -hex 32).`);
  const secrets = [...databasePasswords, ...applicationSecrets].map(value).filter(Boolean);
  if (new Set(secrets).size !== secrets.length)
    errors.push('Deux secrets sont identiques : chacun doit avoir sa propre valeur.');

  for (const key of workOs) if (!value(key)) errors.push(`${key} : valeur manquante.`);
  for (const key of ['WORKOS_API_KEY', 'WORKOS_CUSTOMER_API_KEY'])
    if (value(key).startsWith('sk_test_'))
      errors.push(`${key} : clé de test, il faut celle de l'environnement Production.`);
  if (value('WORKOS_CLIENT_ID') && value('WORKOS_CLIENT_ID') === value('WORKOS_CUSTOMER_CLIENT_ID'))
    errors.push('WorkOS : les commerçants et les clients ont deux applications différentes.');
  for (const [key, content] of Object.entries(environment))
    if (/example|replace-with|local_only/iu.test(content))
      errors.push(`${key} : valeur d'exemple.`);

  if (!value('FIDELEO_PLATFORM_OPERATORS')) warnings.push('Console superadmin fermée à tous.');
  if (!value('GOOGLE_WALLET_ISSUER_ID') || !value('GOOGLE_WALLET_SERVICE_ACCOUNT_KEY_BASE64'))
    warnings.push('Google Wallet désactivé.');
  else if (value('GOOGLE_WALLET_ORIGINS') !== `https://${domain}`)
    errors.push('GOOGLE_WALLET_ORIGINS : doit être https:// suivi du domaine.');
  if (!value('PASSINSTANCE_API_KEY') || !value('PASSINSTANCE_TEMPLATE_ID'))
    warnings.push('Apple Wallet désactivé.');
  if (!value('LEGAL_COMPANY_NAME') || !value('LEGAL_CONTACT_EMAIL'))
    warnings.push('Pages légales sans éditeur ni contact : à remplir avant d’ouvrir au public.');
  if (!value('FIDELEO_CONTACT_WHATSAPP'))
    warnings.push('Aucun contact WhatsApp sur le site public.');
  if (!value('LEGAL_CNDP_NUMBER')) warnings.push('Aucun numéro CNDP affiché.');
  if (!value('BACKUP_KEY_FILE') || !value('BACKUP_DIRECTORY'))
    errors.push('BACKUP_KEY_FILE et BACKUP_DIRECTORY : la sauvegarde n’est pas réglée.');
  return { errors, warnings };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const file = process.argv[2] ?? path.join(import.meta.dirname, '.env');
  const { errors, warnings } = checkProductionEnvironment(parseEnv(readFileSync(file, 'utf8')));
  for (const warning of warnings) console.log(`À savoir : ${warning}`);
  for (const error of errors) console.error(`À corriger : ${error}`);
  if (errors.length > 0) process.exitCode = 1;
  else console.log('Configuration prête.');
}
