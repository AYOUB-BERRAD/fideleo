import { defaultWalletReminderSettings, encodeWalletCardCode } from '@fideleo/domain';
import type { ClaimedWalletReminder } from '@fideleo/domain';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PostgresActivityCommandGateway } from './activities';
import { PostgresConsentRepository } from './consents';
import { withCustomerTransaction, withTenantTransaction } from './tenant-context';
import { PostgresWalletCardRepository } from './wallet-cards';
import {
  PostgresMembershipBirthdayRepository,
  PostgresWalletMerchantMessageRepository,
  PostgresWalletReminderRepository,
  PostgresWalletReminderSettingsRepository,
} from './wallet-reminders';

const runtimeUrl =
  process.env.DATABASE_URL ?? 'postgresql://fideleo_app:local_dev_only@localhost:5432/fideleo';
const workerUrl =
  process.env.DATABASE_WORKER_URL ??
  'postgresql://fideleo_worker:local_worker_only@localhost:5432/fideleo';
const migrationUrl =
  process.env.DATABASE_MIGRATION_URL ??
  'postgresql://fideleo_owner:local_owner_only@localhost:5432/fideleo';
const testPrefix = `fid88-${randomUUID().slice(0, 8)}`;
const setupTime = new Date('2026-12-01T09:00:00.000Z');
const minute = 60_000;
const day = 24 * 60 * minute;
const hash = (code: string) => createHash('sha256').update(code, 'utf8').digest('hex');

describe('PostgreSQL Wallet reminders (FID-88)', () => {
  const runtimePool = new Pool({ connectionString: runtimeUrl, max: 2 });
  const workerPool = new Pool({ connectionString: workerUrl, max: 2 });
  const ownerPool = new Pool({ connectionString: migrationUrl });
  const cards = new PostgresWalletCardRepository(runtimePool);
  const reminders = new PostgresWalletReminderRepository(workerPool, runtimePool);
  const settings = new PostgresWalletReminderSettingsRepository(runtimePool);
  const birthdays = new PostgresMembershipBirthdayRepository(runtimePool);
  const consents = new PostgresConsentRepository(runtimePool);
  const merchantMessages = new PostgresWalletMerchantMessageRepository(runtimePool);
  const tenantId = randomUUID();
  const otherTenantId = randomUUID();
  const storeId = randomUUID();
  const customerId = randomUUID();
  const membershipId = randomUUID();
  const owner = `${testPrefix}-worker`;
  let card = '';
  // Les déclencheurs et les visites suivent l'horloge réelle.
  const start = Date.now();

  async function rows(kind?: string) {
    const result = await ownerPool.query<{
      kind: string;
      dedupe_key: string;
      status: string;
      due_at: Date;
      outcome_code: string | null;
    }>(
      `SELECT kind, dedupe_key, status, due_at, outcome_code FROM wallet_card_reminder
       WHERE wallet_card_id = $1 AND ($2::text IS NULL OR kind = $2) ORDER BY created_at, kind`,
      [card, kind ?? null],
    );
    return result.rows;
  }

  async function claimOwn(at: Date): Promise<ClaimedWalletReminder | undefined> {
    const claimed = await reminders.claimDue({ owner, now: at, leaseMs: 60_000, limit: 100 });
    for (const other of claimed.filter((reminder) => reminder.walletCardId !== card))
      await reminders.complete({
        reminder: other,
        owner,
        now: at,
        completion: { outcome: 'SKIPPED', code: 'TEST_OTHER_CARD' },
      });
    return claimed.find((reminder) => reminder.walletCardId === card);
  }

  beforeAll(async () => {
    for (const [id, name] of [
      [tenantId, 'Café Relance'],
      [otherTenantId, 'Autre café'],
    ] as const)
      await ownerPool.query(
        `INSERT INTO tenant (
           id, name, slug, status, locale, brand_config, created_at, updated_at, suspended_at
         ) VALUES ($1, $2, $3, 'ACTIVE', 'fr-FR', $4, $5, $5, NULL)`,
        [id, name, `${testPrefix}-${id.slice(0, 8)}`, { primaryColor: '#00838F' }, setupTime],
      );
    await ownerPool.query(
      `INSERT INTO customer (
         id, provider, subject, verified_email, email_verified_at,
         status, created_at, updated_at, closed_at
       ) VALUES ($1, 'workos', $2, $3, $4, 'ACTIVE', $4, $4, NULL)`,
      [customerId, `${testPrefix}-customer`, `${customerId}@example.test`, setupTime],
    );
    await ownerPool.query(
      `INSERT INTO membership (
         id, tenant_id, customer_id, status, created_at, updated_at,
         suspended_at, closed_at, reactivated_at
       ) VALUES ($1, $2, $3, 'ACTIVE', $4, $4, NULL, NULL, NULL)`,
      [membershipId, tenantId, customerId, setupTime],
    );
    await ownerPool.query(
      `INSERT INTO store (id, tenant_id, name, code, timezone, status, hours,
         created_at, updated_at)
       VALUES ($1, $2, 'Relance centre', 'relance', 'Africa/Casablanca', 'ACTIVE', $3, $4, $4)`,
      [
        storeId,
        tenantId,
        {
          monday: [],
          tuesday: [],
          wednesday: [],
          thursday: [],
          friday: [],
          saturday: [],
          sunday: [],
        },
        setupTime,
      ],
    );
    const programId = randomUUID();
    const versionId = randomUUID();
    await ownerPool.query(
      `INSERT INTO loyalty_program (id, tenant_id, name, status, created_at, updated_at)
       VALUES ($1, $2, 'Carte café', 'ACTIVE', $3, $3)`,
      [programId, tenantId, setupTime],
    );
    await ownerPool.query(
      `INSERT INTO program_version (
         id, tenant_id, program_id, version, mode, status, timezone, effective_from,
         expires_after_days, created_at, updated_at, published_at, retired_at
       ) VALUES ($1, $2, $3, 1, 'VISITS', 'DRAFT', 'UTC', $4, NULL, $4, $4, NULL, NULL)`,
      [versionId, tenantId, programId, setupTime],
    );
    await ownerPool.query(
      `INSERT INTO earning_rule (
         id, tenant_id, program_version_id, priority, trigger, config, created_at, updated_at
       ) VALUES ($1, $2, $3, 1, 'QUALIFYING_ACTIVITY', $4, $5, $5)`,
      [randomUUID(), tenantId, versionId, { type: 'FIXED_VISIT' }, setupTime],
    );
    await withTenantTransaction(runtimePool, tenantId, (client) =>
      client.query('SELECT fideleo_publish_program_version($1, $2, $3, 0, $4)', [
        tenantId,
        programId,
        versionId,
        setupTime,
      ]),
    );
    card = randomUUID();
    await cards.issue({
      id: card,
      customerId,
      membershipId,
      codeHash: hash(encodeWalletCardCode(randomBytes(16))),
      issuedAt: new Date(start),
    });
  });

  afterAll(async () => {
    await Promise.all([runtimePool.end(), workerPool.end(), ownerPool.end()]);
  });

  it('plans a welcome 10 minutes after the Google registration only', async () => {
    for (const provider of ['APPLE_WALLET', 'GOOGLE_WALLET'])
      await withCustomerTransaction(runtimePool, customerId, (client) =>
        client.query('SELECT fideleo_register_wallet_card_sync($1, $2, $3, true)', [
          card,
          provider,
          new Date(start),
        ]),
      );
    expect(await rows()).toEqual([
      {
        kind: 'WELCOME',
        dedupe_key: 'welcome',
        status: 'PENDING',
        due_at: new Date(start + 10 * minute),
        outcome_code: null,
      },
    ]);
    await expect(claimOwn(new Date(start + 5 * minute))).resolves.toBeUndefined();
  });

  it('claims with the default settings, then records the sending', async () => {
    const at = new Date(start + 11 * minute);
    const claimed = await claimOwn(at);
    expect(claimed).toMatchObject({
      tenantId,
      provider: 'GOOGLE_WALLET',
      kind: 'WELCOME',
      attemptCount: 0,
      settings: defaultWalletReminderSettings,
      lastSentAt: null,
      sentLast7Days: 0,
      lastVisitAt: null,
      timezone: 'Africa/Casablanca',
    });
    if (!claimed) throw new Error('expected welcome');
    // Bail exclusif.
    await expect(claimOwn(at)).resolves.toBeUndefined();
    await expect(reminders.loadContent(claimed, at)).resolves.toMatchObject({
      merchantName: 'Café Relance',
      state: 'ACTIVE',
    });
    // Un autre worker ne peut pas terminer la relance.
    await reminders.complete({
      reminder: claimed,
      owner: 'someone-else',
      now: at,
      completion: { outcome: 'SENT' },
    });
    expect((await rows('WELCOME'))[0]).toMatchObject({ status: 'PENDING' });
    await reminders.complete({
      reminder: claimed,
      owner,
      now: at,
      completion: { outcome: 'SENT' },
    });
    expect((await rows('WELCOME'))[0]).toMatchObject({ status: 'SENT' });
  });

  it('asks for the reward reminder once per withdrawal code cycle', async () => {
    const at = new Date(start + 20 * minute);
    await reminders.enqueueRewardReady({ walletCardId: card, provider: 'GOOGLE_WALLET', now: at });
    await reminders.enqueueRewardReady({ walletCardId: card, provider: 'GOOGLE_WALLET', now: at });
    await reminders.enqueueRewardReady({ walletCardId: card, provider: 'APPLE_WALLET', now: at });
    expect(await rows('REWARD_READY')).toHaveLength(1);
    // Retrait fait : nouveau code, nouveau cycle.
    await ownerPool.query(
      `UPDATE membership_withdrawal_code SET rotated_at = rotated_at + interval '1 hour'
       WHERE tenant_id = $1 AND membership_id = $2`,
      [tenantId, membershipId],
    );
    await reminders.enqueueRewardReady({ walletCardId: card, provider: 'GOOGLE_WALLET', now: at });
    const reward = await rows('REWARD_READY');
    expect(reward).toHaveLength(2);
    expect(reward.every((row) => /^reward:\d+$/u.test(row.dedupe_key))).toBe(true);

    const claimed = await claimOwn(new Date(start + 21 * minute));
    expect(claimed).toMatchObject({
      kind: 'REWARD_READY',
      lastSentAt: new Date(start + 11 * minute),
      sentLast7Days: 1,
    });
    if (!claimed) throw new Error('expected reward reminder');
    await reminders.complete({
      reminder: claimed,
      owner,
      now: new Date(start + 21 * minute),
      completion: {
        outcome: 'RETRY',
        code: 'WALLET_REMINDER_RECENTLY_SENT',
        retryAt: new Date(start + 2 * day),
      },
    });
    const retried = await ownerPool.query<{ status: string; attempt_count: number }>(
      `SELECT status, attempt_count FROM wallet_card_reminder WHERE id = $1`,
      [claimed.id],
    );
    expect(retried.rows[0]).toEqual({ status: 'PENDING', attempt_count: 1 });
  });

  it('plans a winback after the configured absence, once per last visit', async () => {
    await new PostgresActivityCommandGateway(runtimePool).record({
      tenantId,
      idempotencyKey: `${testPrefix}:visit`,
      requestId: randomUUID(),
      actorRef: `${testPrefix}:staff`,
      membershipId,
      storeId,
      kind: 'VISIT',
      source: 'STAFF',
      sourceRef: `${testPrefix}:visit`,
      occurredAt: new Date(Date.now() - 1000),
      observedMinor: null,
      currency: null,
    });
    await reminders.enqueueWinbacks({ now: new Date(Date.now() + 20 * day), limit: 1000 });
    expect(await rows('WINBACK')).toHaveLength(0);

    await settings.save({
      tenantId,
      settings: { ...defaultWalletReminderSettings, winbackEnabled: false },
      staffMembershipId: null,
      now: new Date(),
    });
    await reminders.enqueueWinbacks({ now: new Date(Date.now() + 31 * day), limit: 1000 });
    expect(await rows('WINBACK')).toHaveLength(0);

    await settings.save({
      tenantId,
      settings: { ...defaultWalletReminderSettings, winbackDays: 21 },
      staffMembershipId: null,
      now: new Date(),
    });
    await reminders.enqueueWinbacks({ now: new Date(Date.now() + 22 * day), limit: 1000 });
    await reminders.enqueueWinbacks({ now: new Date(Date.now() + 23 * day), limit: 1000 });
    const winback = await rows('WINBACK');
    expect(winback).toHaveLength(1);
    expect(winback[0]!.dedupe_key).toMatch(/^winback:[0-9a-f-]{36}$/u);

    // Plus d'un an d'absence : on ne relance plus.
    await ownerPool.query(
      `DELETE FROM wallet_card_reminder WHERE wallet_card_id = $1 AND kind = 'WINBACK'`,
      [card],
    );
    await reminders.enqueueWinbacks({ now: new Date(Date.now() + 400 * day), limit: 1000 });
    expect(await rows('WINBACK')).toHaveLength(0);
  });

  it('shows each merchant only its own settings and counts', async () => {
    await expect(settings.overview(otherTenantId, new Date())).resolves.toEqual({
      merchantName: 'Autre café',
      settings: defaultWalletReminderSettings,
      sentLast30Days: { welcome: 0, rewardReady: 0, winback: 0, birthday: 0 },
    });
    await expect(settings.overview(tenantId, new Date(start + 12 * minute))).resolves.toEqual({
      merchantName: 'Café Relance',
      settings: { ...defaultWalletReminderSettings, winbackDays: 21 },
      sentLast30Days: { welcome: 1, rewardReady: 0, winback: 0, birthday: 0 },
    });
    // Le runtime ne voit jamais les relances d'un autre commerce, ni n'écrit dans la file.
    await expect(
      withTenantTransaction(runtimePool, otherTenantId, (client) =>
        client.query(
          'SELECT count(*)::int AS n FROM wallet_card_reminder WHERE wallet_card_id = $1',
          [card],
        ),
      ),
    ).resolves.toMatchObject({ rows: [{ n: 0 }] });
    await expect(
      withTenantTransaction(runtimePool, tenantId, (client) =>
        client.query(`UPDATE wallet_card_reminder SET status = 'SENT' WHERE wallet_card_id = $1`, [
          card,
        ]),
      ),
    ).rejects.toMatchObject({ code: '42501' });
    await expect(workerPool.query('SELECT * FROM wallet_reminder_setting')).rejects.toMatchObject({
      code: '42501',
    });
  });

  it('sends the merchant message to consenting cards, once per 7 days (FID-89)', async () => {
    const staffUserId = randomUUID();
    const staffMembershipId = randomUUID();
    await ownerPool.query(
      `INSERT INTO staff_user (id, provider, subject, display_name, status, created_at, updated_at)
       VALUES ($1, 'workos', $2, 'Gérant', 'ACTIVE', $3, $3)`,
      [staffUserId, `${testPrefix}-staff`, setupTime],
    );
    await ownerPool.query(
      `INSERT INTO staff_membership (id, tenant_id, staff_user_id, role, status, all_stores,
         created_at, updated_at, revoked_at)
       VALUES ($1, $2, $3, 'OWNER', 'ACTIVE', true, $4, $4, NULL)`,
      [staffMembershipId, tenantId, staffUserId, setupTime],
    );
    const message = { header: 'Offre du jour', body: 'Un café offert pour deux achetés.' };
    const sentAt = new Date(Date.now() + 60 * day);

    // Sans consentement WALLET, personne ne reçoit le message : rien n'est gardé.
    const empty = await merchantMessages.overview(tenantId, sentAt);
    expect(empty).toMatchObject({ merchantName: 'Café Relance', audience: 0, nextAllowedAt: null });
    await expect(
      merchantMessages.send({
        tenantId,
        id: randomUUID(),
        message,
        staffMembershipId,
        now: sentAt,
      }),
    ).resolves.toEqual({ status: 'NO_AUDIENCE' });
    expect((await merchantMessages.overview(tenantId, sentAt)).recent).toEqual([]);

    await consents.recordForCustomer({
      id: randomUUID(),
      customerId,
      membershipId,
      channel: 'WALLET',
      decision: 'GRANTED',
      policyVersion: 'wallet-marketing-v1',
      policyText: 'Texte de test.',
      source: 'CUSTOMER_APP',
    });
    const nextWeek = new Date(sentAt.getTime() + minute);
    const ready = await merchantMessages.overview(tenantId, nextWeek);
    expect(ready).toMatchObject({ audience: 1, nextAllowedAt: null });
    const messageId = randomUUID();
    await expect(
      merchantMessages.send({ tenantId, id: messageId, message, staffMembershipId, now: nextWeek }),
    ).resolves.toEqual({ status: 'SENT', recipients: 1 });
    const queued = await rows('MERCHANT');
    expect(queued).toHaveLength(1);
    expect(queued[0]!.dedupe_key).toBe(`merchant:${messageId}`);

    const claimed = (
      await reminders.claimDue({
        owner,
        now: new Date(nextWeek.getTime() + 1000),
        leaseMs: 60_000,
        limit: 100,
      })
    ).find((reminder) => reminder.kind === 'MERCHANT' && reminder.walletCardId === card);
    expect(claimed).toMatchObject({ walletConsent: true, merchantMessage: message });
    await reminders.complete({
      reminder: claimed!,
      owner,
      now: new Date(nextWeek.getTime() + 2000),
      completion: { outcome: 'SENT' },
    });
    const after = await merchantMessages.overview(tenantId, new Date(nextWeek.getTime() + 3000));
    expect(after.nextAllowedAt).toEqual(new Date(nextWeek.getTime() + 7 * day));
    expect(after.recent[0]).toMatchObject({ id: messageId, recipients: 1, delivered: 1 });
    // Un second message attend 7 jours.
    await expect(
      merchantMessages.send({
        tenantId,
        id: randomUUID(),
        message,
        staffMembershipId,
        now: new Date(nextWeek.getTime() + 6 * day),
      }),
    ).resolves.toEqual({ status: 'TOO_SOON' });

    // Un autre commerce ne voit ni ne compte ces messages, et le client n'y a pas accès.
    expect(await merchantMessages.overview(otherTenantId, nextWeek)).toMatchObject({
      audience: 0,
      recent: [],
    });
    await expect(
      withCustomerTransaction(runtimePool, customerId, (client) =>
        client.query('SELECT fideleo_send_wallet_merchant_message($1, $2, $3, $4, $5)', [
          randomUUID(),
          'x',
          'y',
          staffMembershipId,
          nextWeek,
        ]),
      ),
    ).rejects.toMatchObject({ code: '42501' });
    // La table reste en lecture seule pour le runtime.
    await expect(
      withTenantTransaction(runtimePool, tenantId, (client) =>
        client.query('DELETE FROM wallet_merchant_message'),
      ),
    ).rejects.toMatchObject({ code: '42501' });

    // Retire le consentement pour laisser le test d'anniversaire partir d'un état neutre.
    await consents.recordForCustomer({
      id: randomUUID(),
      customerId,
      membershipId,
      channel: 'WALLET',
      decision: 'DENIED',
      policyVersion: 'wallet-marketing-v1',
      policyText: 'Texte de test.',
      source: 'CUSTOMER_APP',
    });
  });

  it('keeps the birthday only with the Wallet consent and wishes it once a year (step 2)', async () => {
    // Date du jour dans le fuseau du magasin du commerce.
    const local = (at: Date) =>
      new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Casablanca' }).format(at);
    const later = new Date(Date.now() + 40 * day);
    const [, month, dayOfMonth] = local(later).split('-').map(Number) as [number, number, number];
    const birthday = { month, day: dayOfMonth };
    await expect(
      birthdays.set({ customerId, membershipId, birthday, now: new Date() }),
    ).resolves.toBe('CONSENT_REQUIRED');
    await expect(
      birthdays.set({ customerId: randomUUID(), membershipId, birthday, now: new Date() }),
    ).resolves.toBe('MEMBERSHIP_NOT_FOUND');

    const consent = (decision: 'GRANTED' | 'DENIED') =>
      consents.recordForCustomer({
        id: randomUUID(),
        customerId,
        membershipId,
        channel: 'WALLET',
        decision,
        policyVersion: 'wallet-marketing-v1',
        policyText: 'Texte de test.',
        source: 'CUSTOMER_APP',
      });
    await consent('GRANTED');
    await expect(
      birthdays.set({ customerId, membershipId, birthday, now: new Date() }),
    ).resolves.toBe('RECORDED');
    // Ni le runtime ni le worker ne lisent la date directement.
    await expect(
      withTenantTransaction(runtimePool, tenantId, (client) =>
        client.query('SELECT * FROM membership_birthday'),
      ),
    ).rejects.toMatchObject({ code: '42501' });

    await reminders.enqueueBirthdays({ now: new Date(later.getTime() - 2 * day), limit: 1000 });
    expect(await rows('BIRTHDAY')).toHaveLength(0);
    await reminders.enqueueBirthdays({ now: later, limit: 1000 });
    await reminders.enqueueBirthdays({ now: later, limit: 1000 });
    const wished = await rows('BIRTHDAY');
    expect(wished).toHaveLength(1);
    expect(wished[0]!.dedupe_key).toBe(`birthday:${local(later).slice(0, 4)}`);

    const all = await reminders.claimDue({
      owner,
      now: new Date(later.getTime() + 1000),
      leaseMs: 60_000,
      limit: 100,
    });
    const claimed = all.find(
      (reminder) => reminder.walletCardId === card && reminder.kind === 'BIRTHDAY',
    );
    expect(claimed).toMatchObject({
      kind: 'BIRTHDAY',
      walletConsent: true,
      settings: { birthdayEnabled: true },
    });

    // Retrait du consentement : la date est effacée.
    await consent('DENIED');
    const stored = await ownerPool.query(
      'SELECT 1 FROM membership_birthday WHERE membership_id = $1',
      [membershipId],
    );
    expect(stored.rowCount).toBe(0);
    await expect(
      birthdays.set({ customerId, membershipId, birthday: { month: 2, day: 30 }, now: new Date() }),
    ).rejects.toMatchObject({ code: 'P4784' });

    // Compte client fermé : la date est effacée aussi.
    await consent('GRANTED');
    await birthdays.set({ customerId, membershipId, birthday, now: new Date() });
    await ownerPool.query(
      `UPDATE customer SET status = 'CLOSED', closed_at = now(), updated_at = now() WHERE id = $1`,
      [customerId],
    );
    const closed = await ownerPool.query(
      'SELECT 1 FROM membership_birthday WHERE membership_id = $1',
      [membershipId],
    );
    expect(closed.rowCount).toBe(0);
  });
});
