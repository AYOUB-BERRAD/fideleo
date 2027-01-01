import { expect, test } from '@playwright/experimental-ct-react';
import { CrmGovernanceStory } from './crm-governance.story';
import type { CrmExportJob, CrmPolicy } from '@fideleo/contracts';
const at = '2026-10-05T12:00:00.000Z',
  id = '33333333-3333-4333-8333-333333333333';
const policy: CrmPolicy = {
  exportAccessSeconds: 600,
  maxRows: 1000,
  maxBytes: 4194304,
  filePersistence: false,
  automaticDeletion: false,
  retentionStatus: 'PENDING_REVIEW',
  retentionDays: { notes: null, noteRevisions: null, audit: null, exportMetadata: null },
  canReadAudit: true,
};
const job: CrmExportJob = {
  id,
  requestedBy: '44444444-4444-4444-8444-444444444444',
  source: { source: 'MEMBERSHIP', membershipId: '22222222-2222-4222-8222-222222222222' },
  status: 'READY',
  createdAt: at,
  expiresAt: '2026-10-05T12:10:00.000Z',
  preparedAt: at,
  preparedCount: 1,
  failureCode: null,
  fields: ['membershipId', 'status', 'joinedAt', 'verifiedEmail'],
  canDownload: true,
};
test('B23 prepares asynchronously with idempotent retry and downloads only a ready export', async ({
  page,
  mount,
}) => {
  let created = false,
    attempts = 0;
  const keys: string[] = [];
  await page.route('**/audit/api/**', async (route) => {
    const url = route.request().url();
    if (route.request().method() === 'POST') {
      keys.push(route.request().headers()['idempotency-key']!);
      attempts++;
      if (attempts === 1) return route.abort('failed');
      created = true;
      return route.fulfill({ status: 202, json: { ...job, status: 'QUEUED', canDownload: false } });
    }
    if (url.includes('/policy')) return route.fulfill({ json: policy });
    if (url.includes('/download')) return route.fulfill({ json: { schemaVersion: 1, items: [] } });
    if (url.includes('/audit?'))
      return route.fulfill({ json: { items: [], nextCursor: null, asOf: at } });
    return route.fulfill({ json: { items: created ? [job] : [], nextCursor: null, asOf: at } });
  });
  const component = await mount(<CrmGovernanceStory />);
  await expect(component.getByText('Aucun export accessible.')).toBeVisible();
  await component.getByRole('button', { name: 'Préparer l’export minimal' }).click();
  await expect(component.getByRole('alert')).toBeVisible();
  await component.getByRole('button', { name: 'Préparer l’export minimal' }).click();
  await expect.poll(() => keys[1]).toBe(keys[0]);
  await expect(component.getByRole('cell', { name: 'Prêt', exact: true })).toBeVisible();
  const downloaded = page.waitForEvent('download');
  await component.getByRole('button', { name: /Télécharger l’export/u }).click();
  expect((await downloaded).suggestedFilename()).toBe(`fideleo-crm-${id}.json`);
});
test('B23 Manager sees own jobs without tenant journal and expiration disables download', async ({
  page,
  mount,
}) => {
  let expired = false;
  const requested: string[] = [];
  await page.route('**/audit/api/**', async (route) => {
    const url = route.request().url();
    requested.push(url);
    if (url.includes('/policy')) return route.fulfill({ json: { ...policy, canReadAudit: false } });
    if (url.includes('/download')) {
      expired = true;
      return route.fulfill({ status: 410, json: { code: 'CRM_EXPORT_EXPIRED' } });
    }
    return route.fulfill({ json: { items: [job], nextCursor: null, asOf: at } });
  });
  const component = await mount(<CrmGovernanceStory />);
  await expect(component.getByRole('heading', { name: 'Exports', exact: true })).toBeVisible();
  await expect(component.getByRole('heading', { name: 'Journal des accès' })).toHaveCount(0);
  expect(requested.some((url) => url.includes('/audit?'))).toBe(false);
  await component.getByRole('button', { name: /Télécharger l’export/u }).click();
  await expect(component.getByRole('alert')).toContainText('expiré');
  await expect(component.getByRole('button', { name: /Télécharger l’export/u })).toHaveCount(0);
  expect(expired).toBe(true);
});
test('B23 purges protected state after revocation and can reload after recovery', async ({
  page,
  mount,
}) => {
  let revoked = false;
  await page.route('**/audit/api/**', async (route) => {
    const url = route.request().url();
    if (revoked) return route.fulfill({ status: 403, json: {} });
    if (url.includes('/policy')) return route.fulfill({ json: policy });
    return route.fulfill({
      json: { items: url.includes('/audit?') ? [] : [job], nextCursor: null, asOf: at },
    });
  });
  const component = await mount(<CrmGovernanceStory />);
  await expect(component.getByRole('cell', { name: 'Prêt', exact: true })).toBeVisible();
  revoked = true;
  await component.getByRole('button', { name: 'Actualiser' }).click();
  await expect(component.getByRole('alert')).toContainText('accès a changé');
  await expect(component.getByRole('cell', { name: 'Prêt', exact: true })).toHaveCount(0);
  await expect(component.getByRole('heading', { name: 'Journal des accès' })).toHaveCount(0);
  revoked = false;
  await component.getByRole('button', { name: 'Actualiser' }).click();
  await expect(component.getByRole('cell', { name: 'Prêt', exact: true })).toBeVisible();
});
test('B23 Owner filters paginated metadata without revealing note contents', async ({
  page,
  mount,
}) => {
  const event = {
    id,
    staffMembershipId: job.requestedBy,
    kind: 'NOTE_CREATED',
    membershipId: job.source.source === 'MEMBERSHIP' ? job.source.membershipId : null,
    exportId: null,
    itemCount: 1,
    requestId: id,
    occurredAt: at,
  };
  await page.route('**/audit/api/**', async (route) => {
    const url = route.request().url();
    if (url.includes('/policy')) return route.fulfill({ json: policy });
    if (url.includes('/audit?'))
      return route.fulfill({
        json: {
          items: url.includes('cursor=')
            ? [{ ...event, id: job.requestedBy, kind: 'NOTE_UPDATED' }]
            : [event],
          nextCursor: url.includes('cursor=') ? null : 'opaque-cursor',
          asOf: at,
        },
      });
    return route.fulfill({ json: { items: [], nextCursor: null, asOf: at } });
  });
  const component = await mount(<CrmGovernanceStory />);
  await expect(component.getByRole('heading', { name: 'Journal des accès' })).toBeVisible();
  await component.getByLabel('Type d’action').selectOption('NOTE_CREATED');
  await component.getByRole('button', { name: 'Actions suivantes' }).click();
  await expect(component.getByRole('listitem').filter({ hasText: 'Note modifiée' })).toBeVisible();
  await expect(component.getByText(/Aucune suppression automatique/u)).toBeVisible();
});
test('B23 keeps queue and failure states visible on mobile', async ({ page, mount }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.route('**/audit/api/**', async (route) => {
    const url = route.request().url();
    if (url.includes('/policy')) return route.fulfill({ json: { ...policy, canReadAudit: false } });
    return route.fulfill({
      json: {
        items: [
          { ...job, status: 'QUEUED', canDownload: false, preparedCount: null },
          {
            ...job,
            id: job.requestedBy,
            status: 'FAILED',
            canDownload: false,
            failureCode: 'ACCESS_CHANGED',
          },
        ],
        nextCursor: null,
        asOf: at,
      },
    });
  });
  const component = await mount(<CrmGovernanceStory />);
  await expect(component.getByRole('cell', { name: 'En attente', exact: true })).toBeVisible();
  await expect(
    component.getByRole('cell').filter({ hasText: 'Prépare une nouvelle demande' }),
  ).toBeVisible();
  await expect(component.getByRole('button', { name: /Télécharger/u })).toHaveCount(0);
});
