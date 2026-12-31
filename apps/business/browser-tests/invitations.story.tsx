import type { CustomerContact, CustomerContactStatus } from '@fideleo/contracts';
import { InvitationsPanel, type InvitationStore } from '../app/invitations/invitations-panel';

declare global {
  interface Window {
    invitationCalls?: unknown[];
  }
}

const tenantId = '10000000-0000-4000-8000-000000000001';

/** Données de test du composant, jamais affichées comme réelles dans l'application. */
export function InvitationsStory({
  enabled = true,
  published = true,
}: {
  enabled?: boolean;
  published?: boolean;
}) {
  window.invitationCalls = [];
  const contacts: CustomerContact[] = [];
  const store: InvitationStore = {
    storeId: '30000000-0000-4000-8000-000000000001',
    storeName: 'Maârif',
    merchantName: 'Café Atlas',
    joinUrl: published ? 'https://app.test/join/30000000-0000-4000-8000-000000000001' : null,
    publishHref: '/directory-settings',
  };
  const count = (status: CustomerContactStatus) =>
    contacts.filter((contact) => contact.status === status).length;
  return (
    <InvitationsPanel
      tenantId={tenantId}
      stores={[store]}
      transport={{
        list: async ({ status }) => ({
          tenantId,
          enabled,
          counts: {
            pending: count('PENDING'),
            invited: count('INVITED'),
            optedOut: count('OPTED_OUT'),
          },
          items: contacts
            .filter((contact) => contact.status === status)
            .map((item) => ({ ...item })),
          nextCursor: null,
        }),
        import: async (input) => {
          window.invitationCalls?.push(['import', input.contacts]);
          for (const contact of input.contacts)
            contacts.push({
              ...contact,
              id: `20000000-0000-4000-8000-${String(contacts.length).padStart(12, '0')}`,
              status: 'PENDING',
              importedAt: '2026-12-31T10:00:00.000Z',
              invitedAt: null,
              expiresAt: '2027-03-31T10:00:00.000Z',
            });
          return { added: input.contacts.length, alreadyKnown: 0, optedOut: 0 };
        },
        setStatus: async ({ contactId, status }) => {
          window.invitationCalls?.push(['status', status]);
          const contact = contacts.find(({ id }) => id === contactId)!;
          contact.status = status;
          contact.invitedAt = status === 'INVITED' ? '2026-12-31T11:00:00.000Z' : null;
          if (status === 'OPTED_OUT') contact.name = null;
        },
        remove: async (input) => {
          window.invitationCalls?.push(['remove', 'all' in input]);
          contacts.splice(0, contacts.length, ...contacts.filter((c) => c.status === 'OPTED_OUT'));
        },
      }}
    />
  );
}
