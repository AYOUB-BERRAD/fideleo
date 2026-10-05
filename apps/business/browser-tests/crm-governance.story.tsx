import { CrmGovernanceConsole } from '../app/audit/crm-governance-console';
export function CrmGovernanceStory() {
  return (
    <CrmGovernanceConsole
      tenantId="11111111-1111-4111-8111-111111111111"
      initialSource={{ source: 'MEMBERSHIP', membershipId: '22222222-2222-4222-8222-222222222222' }}
    />
  );
}
