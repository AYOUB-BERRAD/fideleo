import {
  encodeStoreTerminalActivationCode,
  formatStoreTerminalActivationCode,
  isStoreTerminalActivationToken,
  isStoreTerminalCredential,
  normalizeStoreTerminalActivationCode,
  normalizeStoreTerminalLabel,
  STORE_TERMINAL_ACTIVATION_TTL_MS,
  storeTerminalCredential,
  StoreTerminalError,
  type ActivatedStoreTerminal,
  type AuthenticatedStoreTerminal,
  type StoreTerminal,
  type StoreTerminalRepository,
} from '@fideleo/domain';
import { createHash, randomBytes as nodeRandomBytes } from 'node:crypto';

/** FID-80 (ADR-015, proposé) : caisses activées par lien ou code. */
export interface StoreTerminalDependencies {
  repository: StoreTerminalRepository;
  newId: () => string;
  now: () => Date;
  randomBytes?: (size: number) => Uint8Array;
}

/** Empreinte SHA-256 (hex) d'un secret de caisse : lien, code ou identifiant de poste. */
export function hashStoreTerminalSecret(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

function base64Url(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('base64url');
}

export interface CreatedStoreTerminal {
  terminal: StoreTerminal;
  /** Jeton du lien d'activation, renvoyé une seule fois (à placer dans le fragment `#`). */
  activationToken: string;
  /** Code d'activation `XXXX-XXXX`, renvoyé une seule fois. */
  activationCode: string;
  activationExpiresAt: Date;
}

/** Création d'une caisse par un Staff déjà autorisé (`staff.manage`, session revalidée). */
export class CreateStoreTerminal {
  constructor(private readonly dependencies: StoreTerminalDependencies) {}

  async execute(input: {
    tenantId: string;
    storeId: string;
    label: string;
    creatorMembershipId: string;
    requestId: string;
  }): Promise<CreatedStoreTerminal> {
    const label = normalizeStoreTerminalLabel(input.label);
    const random = this.dependencies.randomBytes ?? nodeRandomBytes;
    const activationToken = base64Url(random(32));
    const code = encodeStoreTerminalActivationCode(random(5));
    const now = this.dependencies.now();
    const activationExpiresAt = new Date(now.getTime() + STORE_TERMINAL_ACTIVATION_TTL_MS);
    const terminal = await this.dependencies.repository.create({
      terminalId: this.dependencies.newId(),
      staffUserId: this.dependencies.newId(),
      staffMembershipId: this.dependencies.newId(),
      storeScopeId: this.dependencies.newId(),
      tenantId: input.tenantId,
      storeId: input.storeId,
      label,
      creatorMembershipId: input.creatorMembershipId,
      activationTokenHash: hashStoreTerminalSecret(activationToken),
      activationCodeHash: hashStoreTerminalSecret(code),
      activationExpiresAt,
      auditId: this.dependencies.newId(),
      requestId: input.requestId,
      now,
    });
    return {
      terminal,
      activationToken,
      activationCode: formatStoreTerminalActivationCode(code),
      activationExpiresAt,
    };
  }
}

export class ListStoreTerminals {
  constructor(private readonly dependencies: Pick<StoreTerminalDependencies, 'repository'>) {}

  execute(input: { tenantId: string; storeId?: string }): Promise<readonly StoreTerminal[]> {
    return this.dependencies.repository.list(input);
  }
}

/** Révocation : la caisse perd l'accès dès la requête suivante. Idempotente. */
export class RevokeStoreTerminal {
  constructor(private readonly dependencies: StoreTerminalDependencies) {}

  execute(input: {
    tenantId: string;
    terminalId: string;
    actorMembershipId: string;
    requestId: string;
  }): Promise<boolean> {
    return this.dependencies.repository.revoke({
      ...input,
      auditId: this.dependencies.newId(),
      now: this.dependencies.now(),
    });
  }
}

export interface StoreTerminalActivation extends ActivatedStoreTerminal {
  /** Identifiant secret de la caisse, renvoyé une seule fois. */
  credential: string;
}

/**
 * Activation sur l'appareil par le jeton du lien OU par le code. Toute erreur (format, échéance,
 * usage déjà fait, caisse révoquée) donne la même réponse.
 */
export class ActivateStoreTerminal {
  constructor(private readonly dependencies: StoreTerminalDependencies) {}

  async execute(input: {
    activationToken?: string;
    activationCode?: string;
  }): Promise<StoreTerminalActivation> {
    const invalid = () =>
      new StoreTerminalError(
        'STORE_TERMINAL_ACTIVATION_INVALID',
        'The activation link or code cannot be used.',
      );
    let activationTokenHash: string | null = null;
    let activationCodeHash: string | null = null;
    if (input.activationToken !== undefined && input.activationCode === undefined) {
      if (!isStoreTerminalActivationToken(input.activationToken)) throw invalid();
      activationTokenHash = hashStoreTerminalSecret(input.activationToken);
    } else if (input.activationCode !== undefined && input.activationToken === undefined) {
      const code = normalizeStoreTerminalActivationCode(input.activationCode);
      if (!code) throw invalid();
      activationCodeHash = hashStoreTerminalSecret(code);
    } else {
      throw invalid();
    }
    const credential = storeTerminalCredential(
      base64Url((this.dependencies.randomBytes ?? nodeRandomBytes)(32)),
    );
    const activated = await this.dependencies.repository.activate({
      activationTokenHash,
      activationCodeHash,
      credentialHash: hashStoreTerminalSecret(credential),
      auditId: this.dependencies.newId(),
      now: this.dependencies.now(),
    });
    if (!activated) throw invalid();
    return { ...activated, credential };
  }
}

/** Authentifie une requête de caisse ; null si l'identifiant est inconnu, révoqué ou mal formé. */
export class AuthenticateStoreTerminal {
  constructor(
    private readonly dependencies: Pick<StoreTerminalDependencies, 'repository' | 'now'>,
  ) {}

  async execute(credential: string): Promise<AuthenticatedStoreTerminal | null> {
    if (!isStoreTerminalCredential(credential)) return null;
    return this.dependencies.repository.authenticate({
      credentialHash: hashStoreTerminalSecret(credential),
      now: this.dependencies.now(),
    });
  }
}
