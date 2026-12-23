import type { MerchantOption } from '../app/components/merchant-context';
import { MerchantPicker } from '../app/components/merchant-picker';

/** Données de test du composant, jamais affichées comme réelles dans l'application. */
export function MerchantPickerStory({ names }: { names: string[] | null }) {
  const merchants: MerchantOption[] | null =
    names?.map((tenantName, index) => ({
      tenantId: `${index + 1}1111111-1111-4111-8111-111111111111`,
      tenantName,
      role: 'OWNER',
    })) ?? null;
  return (
    <main>
      <MerchantPicker selection={{ merchants, tenantId: merchants?.at(-1)?.tenantId ?? '' }} />
    </main>
  );
}
