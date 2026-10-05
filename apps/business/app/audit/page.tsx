import { withAuth } from '@workos-inc/authkit-nextjs';
import { BusinessAppShell } from '../components/business-app-shell';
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
  const { user } = await withAuth({ ensureSignedIn: true });
  const { tenantId = '', membershipId, segmentId, segmentVersion } = await searchParams;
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
        <form method="get" className="context-form">
          <label htmlFor="audit-tenant">Tenant</label>
          <input id="audit-tenant" name="tenantId" defaultValue={tenantId} required />
          <button type="submit">Charger</button>
        </form>
        {tenantId ? (
          <CrmGovernanceConsole key={tenantId} tenantId={tenantId} initialSource={source} />
        ) : (
          <p>Sélectionnez votre tenant.</p>
        )}
      </div>
    </BusinessAppShell>
  );
}
