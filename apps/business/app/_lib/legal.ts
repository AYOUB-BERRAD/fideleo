/**
 * Identité de l'éditeur affichée sur les pages légales (FID-99). Elle vient de l'exploitant ; une
 * valeur absente n'est jamais remplacée par une valeur inventée.
 */
export interface LegalOperator {
  name: string | null;
  address: string | null;
  registration: string | null;
  email: string | null;
  /** Numéro de déclaration ou d'autorisation CNDP. */
  cndp: string | null;
  host: string | null;
}

export function readLegalOperator(
  environment: Record<string, string | undefined> = process.env,
): LegalOperator {
  const value = (key: string) => environment[key]?.trim() || null;
  return {
    name: value('LEGAL_COMPANY_NAME'),
    address: value('LEGAL_COMPANY_ADDRESS'),
    registration: value('LEGAL_COMPANY_REGISTRATION'),
    email: value('LEGAL_CONTACT_EMAIL'),
    cndp: value('LEGAL_CNDP_NUMBER'),
    host: value('LEGAL_HOSTING_PROVIDER'),
  };
}
