import type {
  Birthday,
  ClaimedWalletReminder,
  WalletCardContent,
  WalletCardProviderKind,
  WalletMerchantMessageRepository,
  WalletMerchantMessagesOverview,
  WalletMessageKind,
  WalletReminderKind,
  WalletReminderMessage,
  SendWalletMerchantMessageResult,
  WalletReminderOverview,
  WalletReminderRepository,
  WalletReminderSettings,
  WalletReminderSettingsRepository,
} from '@fideleo/domain';
import { buildWalletCardContent, defaultWalletReminderSettings } from '@fideleo/domain';
import type { Pool } from 'pg';
import { withCustomerTransaction, withTenantTransaction } from './tenant-context';
import { loadWalletCardSource } from './wallet-card-sync';

/**
 * Relances Wallet automatiques (FID-88, ADR-020 proposé).
 *
 * - `workerPool` (fideleo_worker) : création des relances dues, réservation et fin, seulement
 *   par des fonctions SECURITY DEFINER.
 * - `runtimePool` (fideleo_app) : lecture de la carte, dans le contexte du Tenant, avec le même
 *   calcul que la synchronisation.
 */
export class PostgresWalletReminderRepository implements WalletReminderRepository {
  constructor(
    private readonly workerPool: Pool,
    private readonly runtimePool: Pool,
  ) {}

  async enqueueWinbacks(input: { now: Date; limit: number }): Promise<number> {
    const result = await this.workerPool.query<{ inserted: number }>(
      'SELECT fideleo_enqueue_wallet_card_winbacks($1, $2) AS inserted',
      [input.now, input.limit],
    );
    return result.rows[0]?.inserted ?? 0;
  }

  async enqueueBirthdays(input: { now: Date; limit: number }): Promise<number> {
    const result = await this.workerPool.query<{ inserted: number }>(
      'SELECT fideleo_enqueue_wallet_card_birthdays($1, $2) AS inserted',
      [input.now, input.limit],
    );
    return result.rows[0]?.inserted ?? 0;
  }

  async enqueueRewardReady(input: {
    walletCardId: string;
    provider: WalletCardProviderKind;
    now: Date;
  }): Promise<void> {
    await this.workerPool.query('SELECT fideleo_enqueue_wallet_card_reward_reminder($1, $2, $3)', [
      input.walletCardId,
      input.provider,
      input.now,
    ]);
  }

  async claimDue(input: {
    owner: string;
    now: Date;
    leaseMs: number;
    limit: number;
  }): Promise<ClaimedWalletReminder[]> {
    const result = await this.workerPool.query<{
      id: string;
      tenant_id: string;
      wallet_card_id: string;
      provider: WalletCardProviderKind;
      kind: WalletMessageKind;
      attempt_count: number;
      created_at: Date;
      welcome_enabled: boolean;
      reward_ready_enabled: boolean;
      winback_enabled: boolean;
      winback_days: number;
      birthday_enabled: boolean;
      last_sent_at: Date | null;
      sent_last_7_days: number;
      last_visit_at: Date | null;
      timezone: string;
      wallet_consent: boolean;
      merchant_header: string | null;
      merchant_body: string | null;
    }>('SELECT * FROM fideleo_claim_wallet_card_reminders($1, $2, $3, $4)', [
      input.owner,
      input.now,
      input.leaseMs,
      input.limit,
    ]);
    return result.rows.map((row) => ({
      id: row.id,
      tenantId: row.tenant_id,
      walletCardId: row.wallet_card_id,
      provider: row.provider,
      kind: row.kind,
      attemptCount: row.attempt_count,
      createdAt: row.created_at,
      settings: {
        welcomeEnabled: row.welcome_enabled,
        rewardReadyEnabled: row.reward_ready_enabled,
        winbackEnabled: row.winback_enabled,
        winbackDays: row.winback_days,
        birthdayEnabled: row.birthday_enabled,
      },
      lastSentAt: row.last_sent_at,
      sentLast7Days: row.sent_last_7_days,
      lastVisitAt: row.last_visit_at,
      timezone: row.timezone,
      walletConsent: row.wallet_consent,
      merchantMessage:
        row.merchant_header !== null && row.merchant_body !== null
          ? { header: row.merchant_header, body: row.merchant_body }
          : null,
    }));
  }

  /** Contenu actuel de la carte, ou null si elle n'existe plus. */
  loadContent(reminder: ClaimedWalletReminder, now: Date): Promise<WalletCardContent | null> {
    return withTenantTransaction(this.runtimePool, reminder.tenantId, async (client) => {
      const source = await loadWalletCardSource(
        client,
        reminder.tenantId,
        reminder.walletCardId,
        now,
      );
      return source ? buildWalletCardContent(source) : null;
    });
  }

  async complete(input: Parameters<WalletReminderRepository['complete']>[0]): Promise<void> {
    const { completion } = input;
    await this.workerPool.query(
      'SELECT fideleo_complete_wallet_card_reminder($1, $2, $3, $4, $5, $6)',
      [
        input.reminder.id,
        input.owner,
        input.now,
        completion.outcome,
        completion.outcome === 'SENT' ? null : completion.code,
        completion.outcome === 'RETRY' ? completion.retryAt : null,
      ],
    );
  }
}

/** Réglages et compteurs du commerce, lus et écrits par le runtime dans le contexte du Tenant. */
export class PostgresWalletReminderSettingsRepository implements WalletReminderSettingsRepository {
  constructor(private readonly pool: Pool) {}

  overview(tenantId: string, now: Date): Promise<WalletReminderOverview> {
    return withTenantTransaction(this.pool, tenantId, async (client) => {
      const setting = await client.query<{
        welcome_enabled: boolean;
        reward_ready_enabled: boolean;
        winback_enabled: boolean;
        winback_days: number;
        birthday_enabled: boolean;
      }>(
        `SELECT welcome_enabled, reward_ready_enabled, winback_enabled, winback_days,
                birthday_enabled
         FROM wallet_reminder_setting WHERE tenant_id = $1`,
        [tenantId],
      );
      const counts = await client.query<{ kind: WalletReminderKind; sent: string }>(
        `SELECT kind, count(*)::text AS sent
         FROM wallet_card_reminder
         WHERE tenant_id = $1 AND status = 'SENT'
           AND sent_at > $2::timestamptz - interval '30 days' AND sent_at <= $2
         GROUP BY kind`,
        [tenantId, now],
      );
      const tenant = await client.query<{ name: string }>('SELECT name FROM tenant WHERE id = $1', [
        tenantId,
      ]);
      const sent = (kind: WalletReminderKind) =>
        Number(counts.rows.find((row) => row.kind === kind)?.sent ?? '0');
      const row = setting.rows[0];
      const settings: WalletReminderSettings = row
        ? {
            welcomeEnabled: row.welcome_enabled,
            rewardReadyEnabled: row.reward_ready_enabled,
            winbackEnabled: row.winback_enabled,
            winbackDays: row.winback_days,
            birthdayEnabled: row.birthday_enabled,
          }
        : { ...defaultWalletReminderSettings };
      return {
        merchantName: tenant.rows[0]?.name ?? '',
        settings,
        sentLast30Days: {
          welcome: sent('WELCOME'),
          rewardReady: sent('REWARD_READY'),
          winback: sent('WINBACK'),
          birthday: sent('BIRTHDAY'),
        },
      };
    });
  }

  async save(input: {
    tenantId: string;
    settings: WalletReminderSettings;
    staffMembershipId: string | null;
    now: Date;
  }): Promise<void> {
    const { settings } = input;
    await withTenantTransaction(this.pool, input.tenantId, (client) =>
      client.query(
        `INSERT INTO wallet_reminder_setting (
           tenant_id, welcome_enabled, reward_ready_enabled, winback_enabled, winback_days,
           updated_by_staff_membership_id, updated_at, birthday_enabled
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         ON CONFLICT (tenant_id) DO UPDATE SET
           welcome_enabled = EXCLUDED.welcome_enabled,
           reward_ready_enabled = EXCLUDED.reward_ready_enabled,
           winback_enabled = EXCLUDED.winback_enabled,
           winback_days = EXCLUDED.winback_days,
           birthday_enabled = EXCLUDED.birthday_enabled,
           updated_by_staff_membership_id = EXCLUDED.updated_by_staff_membership_id,
           updated_at = EXCLUDED.updated_at`,
        [
          input.tenantId,
          settings.welcomeEnabled,
          settings.rewardReadyEnabled,
          settings.winbackEnabled,
          settings.winbackDays,
          input.staffMembershipId,
          input.now,
          settings.birthdayEnabled,
        ],
      ),
    );
  }
}

export type SetBirthdayResult = 'RECORDED' | 'MEMBERSHIP_NOT_FOUND' | 'CONSENT_REQUIRED';

/**
 * Date d'anniversaire donnée par le client (FID-88 étape 2), seulement avec son consentement
 * WALLET au commerce. Personne ne la relit en dehors du worker.
 */
export class PostgresMembershipBirthdayRepository {
  constructor(private readonly pool: Pool) {}

  set(input: {
    customerId: string;
    membershipId: string;
    birthday: Birthday;
    now: Date;
  }): Promise<SetBirthdayResult> {
    return withCustomerTransaction(this.pool, input.customerId, async (client) => {
      const result = await client.query<{ outcome: SetBirthdayResult }>(
        'SELECT fideleo_set_membership_birthday($1, $2, $3, $4) AS outcome',
        [input.membershipId, input.birthday.month, input.birthday.day, input.now],
      );
      return result.rows[0]!.outcome;
    });
  }
}

/**
 * Message du commerçant sur la carte Wallet (FID-89, ADR-021) : lu et envoyé par le runtime dans
 * le contexte du Tenant ; la mise en file passe par une fonction SECURITY DEFINER qui applique
 * le consentement WALLET et la règle d'un message tous les 7 jours.
 */
export class PostgresWalletMerchantMessageRepository implements WalletMerchantMessageRepository {
  constructor(private readonly pool: Pool) {}

  overview(tenantId: string, now: Date): Promise<WalletMerchantMessagesOverview> {
    return withTenantTransaction(this.pool, tenantId, async (client) => {
      const tenant = await client.query<{ name: string }>('SELECT name FROM tenant WHERE id = $1', [
        tenantId,
      ]);
      const audience = await client.query<{ audience: number }>(
        'SELECT fideleo_wallet_merchant_message_audience() AS audience',
      );
      const recent = await client.query<{
        id: string;
        header: string;
        body: string;
        created_at: Date;
        recipient_count: number;
        delivered: number;
      }>(
        `SELECT message.id, message.header, message.body, message.created_at,
                message.recipient_count,
                (SELECT count(*)::integer FROM wallet_card_reminder reminder
                 WHERE reminder.tenant_id = message.tenant_id
                   AND reminder.merchant_message_id = message.id
                   AND reminder.status = 'SENT') AS delivered
         FROM wallet_merchant_message message
         WHERE message.tenant_id = $1
         ORDER BY message.created_at DESC, message.id
         LIMIT 10`,
        [tenantId],
      );
      const last = recent.rows[0]?.created_at ?? null;
      const next = last ? new Date(last.getTime() + 7 * 24 * 60 * 60 * 1000) : null;
      return {
        merchantName: tenant.rows[0]?.name ?? '',
        audience: audience.rows[0]?.audience ?? 0,
        nextAllowedAt: next && next > now ? next : null,
        recent: recent.rows.map((row) => ({
          id: row.id,
          header: row.header,
          body: row.body,
          createdAt: row.created_at,
          recipients: row.recipient_count,
          delivered: row.delivered,
        })),
      };
    });
  }

  send(input: {
    tenantId: string;
    id: string;
    message: WalletReminderMessage;
    staffMembershipId: string;
    now: Date;
  }): Promise<SendWalletMerchantMessageResult> {
    return withTenantTransaction(this.pool, input.tenantId, async (client) => {
      const result = await client.query<{ recipients: number | null }>(
        'SELECT fideleo_send_wallet_merchant_message($1, $2, $3, $4, $5) AS recipients',
        [input.id, input.message.header, input.message.body, input.staffMembershipId, input.now],
      );
      const recipients = result.rows[0]?.recipients ?? null;
      if (recipients === null) return { status: 'TOO_SOON' };
      return recipients === 0 ? { status: 'NO_AUDIENCE' } : { status: 'SENT', recipients };
    });
  }
}
