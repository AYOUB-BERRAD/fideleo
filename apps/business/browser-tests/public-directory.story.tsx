import { PublicDirectory } from '../app/discover/public-directory';
import { DirectorySettingsConsole } from '../app/directory-settings/directory-settings-console';
export function PublicDirectoryStory({
  tenantId,
  storeId,
}: {
  tenantId?: string;
  storeId?: string;
}) {
  return <PublicDirectory tenantId={tenantId} storeId={storeId} />;
}
export function DirectorySettingsStory({
  tenantId = '11111111-1111-4111-8111-111111111111',
}: {
  tenantId?: string;
}) {
  return <DirectorySettingsConsole tenantId={tenantId} />;
}
