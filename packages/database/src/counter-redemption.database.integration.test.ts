import { createLedgerEntry, encodeWalletCardCode, RedemptionError } from '@fideleo/domain';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PostgresLoyaltyLedgerRepository } from './loyalty-ledger';
import { PostgresRedemptionGateway } from './redemptions';
import { PostgresRewardCatalogGateway } from './rewards';
import { withTenantTransaction } from './tenant-context';
import { PostgresWalletCardRepository } from './wallet-cards';

const runtimeUrl =
  process.env.DATABASE_URL ?? 'postgresql://fideleo_app:local_dev_only@localhost:5432/fideleo';
const ownerUrl =
  process.env.DATABASE_MIGRATION_URL ??
  'postgresql://fideleo_owner:local_owner_only@localhost:5432/fideleo';
const prefix = `fid85-${randomUUID().slice(0, 8)}`;
const base = new Date(Date.now() - 60_000);
const hours = {
  monday: [],
  tuesday: [],
  wednesday: [],
  thursday: [],
  friday: [],
  saturday: [],
  sunday: [],
};
const hash = (code: string) => createHash('sha256').update(code, 'utf8').digest('hex');

describe('PostgreSQL counter redemption with a Wallet card (FID-85)', () => {
  const owner = new Pool({ connectionString: ownerUrl });
  const runtime = new Pool({ connectionString: runtimeUrl, max: 6 });
  const redemptions = new PostgresRedemptionGateway(runtime);
  const cards = new PostgresWalletCardRepository(runtime);
  const rewards = new PostgresRewardCatalogGateway(runtime);
  const ledger = new PostgresLoyaltyLedgerRepository(runtime);
  const tenantId = randomUUID();
  const storeId = randomUUID();
  const programId = randomUUID();
  const programVersionId = randomUUID();
  const staffUserId = randomUUID();
  const staffMembershipId = randomUUID();
  const actorRef = `staff-membership:${staffMembershipId}`;
  const customerId = randomUUID();
  const membershipId = randomUUID();
  const accountId = randomUUID();
  let cardCode = '';

  async function withdrawalCode(): Promise<string> {
    const result = await owner.query<{ code: string }>(
      'SELECT code FROM membership_withdrawal_code WHERE tenant_id=$1 AND membership_id=$2',
      [tenantId, membershipId],
    );
    return result.rows[0]!.code;
  }

  async function readCard(): Promise<string> {
    const resolutionId = randomUUID();
    const now = new Date();
    const resolved = await cards.resolve({
      codeHash: hash(cardCode),
      tenantId,
      storeId,
      staffMembershipId,
      resolutionId,
      now,
      expiresAt: new Date(now.getTime() + 180_000),
    });
    expect(resolved?.membershipId).toBe(membershipId);
    return resolutionId;
  }

  function redeem(resolutionId: string, code: string, idempotencyKey = randomUUID()) {
    return redemptions.redeemAtCounter({
      tenantId,
      storeId,
      staffMembershipId,
      resolutionId,
      withdrawalCode: code,
      idempotencyKey,
      actorRef,
      requestId: randomUUID(),
    });
  }

  async function credit(quantity: bigint) {
    await ledger.transaction(tenantId, (transaction) =>
      transaction.postEntry(
        createLedgerEntry({
          id: randomUUID(),
          tenantId,
          accountId,
          entryKind: 'CREDIT',
          quantity,
          sourceKey: `${prefix}:credit:${randomUUID()}`,
          occurredAt: new Date(),
          recordedAt: new Date(),
        }),
      ),
    );
  }

  function wrongCode(code: string): string {
    return String((Number(code) + 1) % 10000).padStart(4, '0');
  }

  beforeAll(async () => {
    await owner.query(
      `INSERT INTO tenant(id,name,slug,status,locale,brand_config,created_at,updated_at,suspended_at)
       VALUES($1,'FID-85',$2,'ACTIVE','fr-FR',$3,$4,$4,NULL)`,
      [tenantId, prefix, { primaryColor: '#00838F' }, base],
    );
    await owner.query(
      `INSERT INTO store(id,tenant_id,name,code,timezone,status,hours,created_at,updated_at)
       VALUES($1,$2,'Centre',$3,'UTC','ACTIVE',$4,$5,$5)`,
      [storeId, tenantId, prefix, hours, base],
    );
    await owner.query(
      `INSERT INTO loyalty_program(id,tenant_id,name,status,created_at,updated_at)
       VALUES($1,$2,'Points','ACTIVE',$3,$3)`,
      [programId, tenantId, base],
    );
    await owner.query(
      `INSERT INTO staff_user(id,provider,subject,display_name,status,created_at,updated_at)
       VALUES($1,'workos',$2,'Caisse FID-85','ACTIVE',$3,$3)`,
      [staffUserId, `${prefix}-staff`, base],
    );
    await owner.query(
      `INSERT INTO staff_membership(id,tenant_id,staff_user_id,role,status,all_stores,
         created_at,updated_at,revoked_at)
       VALUES($1,$2,$3,'CASHIER','ACTIVE',false,$4,$4,NULL)`,
      [staffMembershipId, tenantId, staffUserId, base],
    );
    await owner.query(
      `INSERT INTO staff_store_scope(id,tenant_id,staff_membership_id,store_id,created_at)
       VALUES($1,$2,$3,$4,$5)`,
      [randomUUID(), tenantId, staffMembershipId, storeId, base],
    );
    await owner.query(
      `INSERT INTO program_version(id,tenant_id,program_id,version,mode,status,timezone,effective_from,
         expires_after_days,created_at,updated_at,published_at,retired_at)
       VALUES($1,$2,$3,1,'POINTS','DRAFT','UTC',$4,NULL,$4,$4,NULL,NULL)`,
      [programVersionId, tenantId, programId, base],
    );
    await owner.query(
      `INSERT INTO earning_rule(id,tenant_id,program_version_id,priority,trigger,config,created_at,updated_at)
       VALUES($1,$2,$3,1,'QUALIFYING_ACTIVITY',$4,$5,$5)`,
      [randomUUID(), tenantId, programVersionId, { type: 'FIXED_POINTS', units: 1 }, base],
    );
    await withTenantTransaction(runtime, tenantId, (client) =>
      client.query('SELECT fideleo_publish_program_version($1,$2,$3,0,$4)', [
        tenantId,
        programId,
        programVersionId,
        base,
      ]),
    );
    await owner.query(
      `INSERT INTO customer(id,provider,subject,verified_email,email_verified_at,status,created_at,updated_at,closed_at)
       VALUES($1,'workos',$2,$3,$4,'ACTIVE',$4,$4,NULL)`,
      [customerId, `${prefix}-customer`, `${prefix}@example.test`, base],
    );
    await owner.query(
      `INSERT INTO membership(id,tenant_id,customer_id,status,created_at,updated_at,suspended_at,closed_at,reactivated_at)
       VALUES($1,$2,$3,'ACTIVE',$4,$4,NULL,NULL,NULL)`,
      [membershipId, tenantId, customerId, base],
    );
    await owner.query(
      `INSERT INTO loyalty_account(id,tenant_id,membership_id,program_id,unit,balance,version,created_at,updated_at)
       VALUES($1,$2,$3,$4,'POINTS',0,0,$5,$5)`,
      [accountId, tenantId, membershipId, programId, base],
    );
    const created = await rewards.create({
      tenantId,
      idempotencyKey: randomUUID(),
      actorRef: 'staff:test',
      requestId: randomUUID(),
      programId,
      name: 'Café offert',
      unit: 'POINTS',
      description: 'Un café au choix',
      costUnits: 5n,
      conditions: { kind: 'ALWAYS' },
    });
    const rewardId = created.result.reward.id;
    await rewards.publish({
      tenantId,
      rewardId,
      versionId: created.result.versions[0]!.id,
      expectedPublishedVersion: 0,
      idempotencyKey: randomUUID(),
      actorRef: 'staff:test',
      requestId: randomUUID(),
    });
    await rewards.updateStock({
      tenantId,
      rewardId,
      storeId,
      expectedRevision: 0n,
      idempotencyKey: randomUUID(),
      actorRef: 'staff:test',
      requestId: randomUUID(),
      mode: 'UNLIMITED',
      remainingQuantity: null,
      reason: 'FID-85 fixture',
    });
    cardCode = encodeWalletCardCode(randomBytes(16));
    await cards.issue({
      id: randomUUID(),
      customerId,
      membershipId,
      codeHash: hash(cardCode),
      issuedAt: new Date(),
    });
  });

  afterAll(async () => {
    await Promise.all([owner.end(), runtime.end()]);
  });

  it('gives every Membership a 4-digit withdrawal code, readable only through the card', async () => {
    expect(await withdrawalCode()).toMatch(/^[0-9]{4}$/u);
    await expect(
      runtime.query('SELECT * FROM membership_withdrawal_code LIMIT 1'),
    ).rejects.toMatchObject({ code: '42501' });
    await withTenantTransaction(runtime, randomUUID(), async (client) => {
      const other = await client.query(
        'SELECT fideleo_wallet_card_withdrawal_code($1,$2) AS code',
        [tenantId, membershipId],
      );
      expect(other.rows[0].code).toBeNull();
    });
  });

  it('refuses a card without an available reward', async () => {
    const resolutionId = await readCard();
    await expect(redeem(resolutionId, await withdrawalCode())).rejects.toMatchObject({
      code: 'REDEMPTION_COUNTER_NO_REWARD',
    });
  });

  it('locks withdrawals for 15 minutes after five wrong codes', async () => {
    const code = await withdrawalCode();
    for (let attempt = 1; attempt <= 4; attempt += 1) {
      const resolutionId = await readCard();
      await expect(redeem(resolutionId, wrongCode(code))).rejects.toMatchObject({
        code: 'REDEMPTION_COUNTER_CODE_INVALID',
      });
    }
    const fifth = await readCard();
    await expect(redeem(fifth, wrongCode(code))).rejects.toMatchObject({
      code: 'REDEMPTION_COUNTER_CODE_LOCKED',
    });
    // Même le bon code est refusé pendant le blocage.
    await expect(redeem(await readCard(), code)).rejects.toMatchObject({
      code: 'REDEMPTION_COUNTER_CODE_LOCKED',
    });
    await owner.query(
      'UPDATE membership_withdrawal_code SET locked_until=NULL WHERE tenant_id=$1 AND membership_id=$2',
      [tenantId, membershipId],
    );
  });

  it('reserves and fulfills the card reward once, then changes the code', async () => {
    await credit(7n);
    const code = await withdrawalCode();
    const resolutionId = await readCard();
    const key = randomUUID();
    const first = await redeem(resolutionId, code, key);
    expect(first.replayed).toBe(false);
    expect(first.result).toMatchObject({
      membershipId,
      storeId,
      rewardName: 'Café offert',
      status: 'FULFILLED',
      costUnits: 5n,
    });
    // Rejeu de la même opération : même résultat, sans second retrait.
    const replay = await redeem(resolutionId, code, key);
    expect(replay).toMatchObject({ replayed: true, result: { id: first.result.id } });

    // La lecture ne sert qu'une fois, et l'ancien code ne vaut plus rien.
    await expect(redeem(resolutionId, code)).rejects.toMatchObject({
      code: 'REDEMPTION_COUNTER_READING_INVALID',
    });
    const next = await withdrawalCode();
    expect(next).toMatch(/^[0-9]{4}$/u);
    const failures = await owner.query<{ failed_attempts: number }>(
      'SELECT failed_attempts FROM membership_withdrawal_code WHERE tenant_id=$1 AND membership_id=$2',
      [tenantId, membershipId],
    );
    expect(failures.rows[0]?.failed_attempts).toBe(0);
    const balance = await owner.query<{ balance: string }>(
      'SELECT balance::text FROM loyalty_account WHERE id=$1',
      [accountId],
    );
    expect(balance.rows[0]?.balance).toBe('2');
  });

  it('refuses an expired card reading', async () => {
    const resolutionId = await readCard();
    await owner.query(
      `UPDATE wallet_card_resolution SET created_at=created_at-interval '1 hour',
         expires_at=created_at-interval '1 hour'+interval '1 second' WHERE id=$1`,
      [resolutionId],
    );
    const error = await redeem(resolutionId, await withdrawalCode()).catch((cause) => cause);
    expect(error).toBeInstanceOf(RedemptionError);
    expect(error).toMatchObject({ code: 'REDEMPTION_COUNTER_READING_INVALID' });
  });
});
