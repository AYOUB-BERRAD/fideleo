import {
  defaultWalletCardDesign,
  type WalletCardDesign,
  type WalletCardFont,
  type WalletCardPattern,
  type WalletCardStampIcon,
} from '@fideleo/contracts';
import type { Pool, PoolClient } from 'pg';
import { withTenantTransaction } from './tenant-context';

export interface StoredWalletCardDesign {
  merchantName: string;
  /** 0 : rien d'enregistré, apparence par défaut. */
  version: number;
  design: WalletCardDesign;
  logoPng: Buffer | null;
  updatedAt: Date | null;
}

/** Apparence de la carte Wallet d'un commerce (FID-114, ADR-026). */
export class PostgresWalletCardDesignRepository {
  constructor(private readonly pool: Pool) {}

  find(tenantId: string): Promise<StoredWalletCardDesign | null> {
    return withTenantTransaction(this.pool, tenantId, (client) => read(client, tenantId));
  }

  save(input: {
    tenantId: string;
    design: WalletCardDesign;
    /** undefined : logo inchangé ; null : logo retiré. */
    logoPng: Buffer | null | undefined;
    staffMembershipId: string;
    now: Date;
  }): Promise<StoredWalletCardDesign | null> {
    const { design, tenantId } = input;
    return withTenantTransaction(this.pool, tenantId, async (client) => {
      await client.query(
        `INSERT INTO wallet_card_design (
           tenant_id, version, card_color, stamp_color, font, pattern, stamp_icon, logo_png,
           updated_by_staff_membership_id, updated_at
         ) VALUES ($1, 1, $2, $3, $4, $5, $6, $7, $9, $10)
         ON CONFLICT (tenant_id) DO UPDATE SET
           version = wallet_card_design.version + 1,
           card_color = EXCLUDED.card_color,
           stamp_color = EXCLUDED.stamp_color,
           font = EXCLUDED.font,
           pattern = EXCLUDED.pattern,
           stamp_icon = EXCLUDED.stamp_icon,
           logo_png = CASE WHEN $8 THEN wallet_card_design.logo_png ELSE EXCLUDED.logo_png END,
           updated_by_staff_membership_id = EXCLUDED.updated_by_staff_membership_id,
           updated_at = EXCLUDED.updated_at`,
        [
          tenantId,
          design.cardColor,
          design.stampColor,
          design.font,
          design.pattern,
          design.stampIcon,
          input.logoPng ?? null,
          input.logoPng === undefined,
          input.staffMembershipId,
          input.now,
        ],
      );
      return read(client, tenantId);
    });
  }
}

async function read(client: PoolClient, tenantId: string): Promise<StoredWalletCardDesign | null> {
  const result = await client.query<{
    name: string;
    brand_color: string;
    version: number | null;
    card_color: string;
    stamp_color: string;
    font: WalletCardFont;
    pattern: WalletCardPattern;
    stamp_icon: WalletCardStampIcon;
    logo_png: Buffer | null;
    updated_at: Date | null;
  }>(
    `SELECT tenant.name, tenant.brand_config ->> 'primaryColor' AS brand_color, design.version,
            design.card_color, design.stamp_color, design.font, design.pattern, design.stamp_icon,
            design.logo_png, design.updated_at
     FROM tenant
     LEFT JOIN wallet_card_design design ON design.tenant_id = tenant.id
     WHERE tenant.id = $1`,
    [tenantId],
  );
  const row = result.rows[0];
  if (!row) return null;
  return {
    merchantName: row.name,
    version: row.version ?? 0,
    design:
      row.version === null
        ? defaultWalletCardDesign(row.brand_color)
        : {
            cardColor: row.card_color,
            stampColor: row.stamp_color,
            font: row.font,
            pattern: row.pattern,
            stampIcon: row.stamp_icon,
          },
    logoPng: row.logo_png,
    updatedAt: row.updated_at,
  };
}
