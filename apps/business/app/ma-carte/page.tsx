import { BusinessAppShell } from '../components/business-app-shell';
import { PageHeader } from '../components/page-header';
import { CardDesignPanel } from './card-design-panel';

export default function CardDesignPage() {
  return (
    <BusinessAppShell>
      {/* Styles de nom proposés sur la carte (ADR-026) ; l'API dessine avec les mêmes polices. */}
      <link
        rel="stylesheet"
        href="https://fonts.googleapis.com/css2?family=Anton&family=Cairo:wght@700&family=Caveat:wght@700&family=Fredoka:wght@600&family=Playfair+Display:wght@700&family=Poppins:wght@700&display=swap"
      />
      <div className="business-screen">
        <PageHeader
          eyebrow="Fidélité"
          title="Ma carte"
          description="Choisis les couleurs, le logo et le tampon de ta carte. L'aperçu change tout de suite."
        />
        <CardDesignPanel />
      </div>
    </BusinessAppShell>
  );
}
