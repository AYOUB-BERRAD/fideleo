import { PosterSheet } from '../app/affiches/_lib/poster-sheet';

/** Données de test du composant, jamais affichées comme réelles dans l'application. */
export function PosterStory({ published = true }: { published?: boolean }) {
  return (
    <PosterSheet
      url="https://fideleoo.ma/join/11111111-1111-4111-8111-111111111111"
      store={{
        tenantId: '22222222-2222-4222-8222-222222222222',
        tenantName: 'Café Atlas',
        storeId: '11111111-1111-4111-8111-111111111111',
        storeName: 'Gueliz',
        published,
        city: 'Marrakech',
        benefits: published ? 'Un café offert après 10 passages' : null,
      }}
    />
  );
}
