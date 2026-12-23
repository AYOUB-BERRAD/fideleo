import { withAuth } from '@workos-inc/authkit-nextjs';
import { BusinessAppShell } from '../components/business-app-shell';
import { loadMerchantSelection } from '../components/merchant-context';
import { MerchantPicker } from '../components/merchant-picker';
import { PageHeader } from '../components/page-header';
import { CrmGovernanceConsole } from './crm-governance-console';
export default async function AuditPage({
  searchParams,
}: {
  searchParams: Promise<{
    tenantId?: string;
    membershipId?: string;
    segmentId?: string;
    segmentVersion?: string;
  }>;
}) {
  const { accessToken, user } = await withAuth({ ensureSignedIn: true });
  const { tenantId: requested = '', membershipId, segmentId, segmentVersion } = await searchParams;
  const selection = await loadMerchantSelection(accessToken, requested);
  const { tenantId } = selection;
  const source = membershipId
    ? { source: 'MEMBERSHIP' as const, membershipId }
    : segmentId && segmentVersion
      ? { source: 'SEGMENT' as const, segmentId, segmentVersion: Number(segmentVersion) }
      : undefined;
  return (
    <BusinessAppShell
      user={{ firstName: user.firstName, lastName: user.lastName, email: user.email }}
    >
      <div className="business-screen">
        <PageHeader
          eyebrow="Relation client"
          title="Audit et exports"
          description="Préparez une extraction limitée et suivez les accès sensibles de votre enseigne."
        />
        <MerchantPicker selection={selection} />
        {tenantId ? (
          <CrmGovernanceConsole key={tenantId} tenantId={tenantId} initialSource={source} />
        ) : null}
      </div>
    </BusinessAppShell>
  );
}
