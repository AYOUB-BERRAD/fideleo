import type { MerchantSelection } from './merchant-context';
import { NoBusinessState } from './no-business-state';

/** Choix du commerce (FID-95) : une liste de noms, visible seulement s'il y en a plusieurs. */
export function MerchantPicker({
  selection,
  emptyMessage,
}: {
  selection: MerchantSelection;
  emptyMessage?: string;
}) {
  const { merchants, tenantId } = selection;
  if (!merchants)
    return (
      <p role="alert">
        Vos commerces ne peuvent pas être chargés pour le moment. Réessayez dans un instant.
      </p>
    );
  if (merchants.length === 0) return emptyMessage ? <p>{emptyMessage}</p> : <NoBusinessState />;
  if (merchants.length === 1) return null;
  return (
    <form method="get" className="context-form">
      <label>
        Commerce
        <select key={tenantId} name="tenantId" defaultValue={tenantId}>
          {merchants.map((merchant) => (
            <option key={merchant.tenantId} value={merchant.tenantId}>
              {merchant.tenantName}
            </option>
          ))}
        </select>
      </label>
      <button type="submit">Afficher</button>
    </form>
  );
}
