import { useState } from 'react';
import { CampaignsConsole } from '../app/campaigns/campaigns-console';
export function CampaignsConsoleStory() {
  const [tenant, setTenant] = useState('11111111-1111-4111-8111-111111111111');
  return (
    <div className="business-screen">
      <button onClick={() => setTenant('99999999-9999-4999-8999-999999999999')}>
        Changer de tenant
      </button>
      <CampaignsConsole tenantId={tenant} />
    </div>
  );
}
