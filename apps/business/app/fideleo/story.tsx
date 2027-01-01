'use client';

import { useEffect, useRef } from 'react';
import type { SampleCard } from './story-art';
import { progress, scenePosition, show } from './story-progress';

const fonts = ['40px Anton', '700 24px Inter', '500 16px Inter', '700 34px Caveat'];

/** Sans 3D : une image fixe, et les textes suivent quand même le défilement. */
function followWithoutScene(root: HTMLElement, stamps: number, filled: number): () => void {
  root.dataset.mode = 'still';
  const follow = () => {
    const p = progress(root);
    show(root, p, scenePosition(p) > 1.5 ? stamps : filled);
  };
  window.addEventListener('scroll', follow, { passive: true });
  follow();
  return () => window.removeEventListener('scroll', follow);
}

/** L'économie de données du téléphone évite de télécharger la 3D. */
function savesData(): boolean {
  const { connection } = navigator as Navigator & { connection?: { saveData?: boolean } };
  return connection?.saveData === true;
}

/**
 * Accroche de l'accueil (FID-111) : la carte de fidélité raconte le produit pendant le défilement.
 * Les textes sont du HTML rendu par le serveur ; la 3D est décorative et arrive ensuite.
 */
export function Story({ main, others }: { main: SampleCard; others: readonly SampleCard[] }) {
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    const root = ref.current;
    if (!root) return;
    let stopped = false;
    let stop: (() => void) | null = null;
    const still = () => {
      if (!stopped) stop = followWithoutScene(root, main.stamps, main.filled);
    };
    async function start(element: HTMLElement) {
      if (savesData()) return still();
      try {
        // Les lettres des cartes attendent les polices, mais pas plus de trois secondes.
        const ready = Promise.allSettled(fonts.map((font) => document.fonts.load(font, 'éfA')));
        const [scene] = await Promise.all([
          import('./story-scene'),
          Promise.race([ready, new Promise((resolve) => setTimeout(resolve, 3000))]),
        ]);
        if (stopped) return;
        stop = scene.startStory(element, main, others, still);
        if (stop) element.dataset.mode = 'live';
        else still();
      } catch {
        still();
      }
    }
    void start(root);
    return () => {
      stopped = true;
      stop?.();
    };
  }, [main, others]);

  return (
    <section ref={ref} className="story" data-scene="0" aria-labelledby="titre">
      <span id="etapes" className="story__anchor" />
      <div className="story__stage">
        <div className="story__still" aria-hidden="true" />
        <canvas aria-hidden="true" />
        <div className="story__scene story__hero">
          <h1 id="titre">
            <span className="story__line">
              <em>Tes</em> <em>clients</em>
            </span>{' '}
            <span className="story__line">reviennent.</span>
          </h1>
          <div className="story__go">
            <p>
              Une carte de fidélité dans leur téléphone. Ils scannent ton QR, tu scannes leur carte,
              et la récompense se débloque.
            </p>
            <a className="site-button site-button--yellow" href="/inscription">
              Créer ma carte
            </a>
          </div>
        </div>
        <div className="story__scene story__side story__side--light">
          <h2>Il scanne ton QR.</h2>
          <p>La carte arrive dans son téléphone. Il n’a aucune appli à installer.</p>
        </div>
        <div className="story__scene story__side">
          <h2>Tu scannes sa carte.</h2>
          <p>N’importe quel téléphone de l’équipe devient ta caisse, même quand le réseau coupe.</p>
          <div className="story__count" aria-hidden="true">
            <b>{main.filled}</b>/ {main.stamps} tampons
          </div>
        </div>
        <div className="story__scene story__side">
          <h2>Son café est offert.</h2>
          <p>
            Le dernier tampon débloque la récompense, avec un code à 4 chiffres utilisable une seule
            fois.
          </p>
        </div>
        <div className="story__scene story__end">
          <h2>Une carte pour chaque commerce.</h2>
          <p>Tu choisis la règle et la récompense. Cartes d’exemple.</p>
        </div>
      </div>
    </section>
  );
}
