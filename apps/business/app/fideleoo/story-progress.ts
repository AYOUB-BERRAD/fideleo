/** Lien entre le défilement et les cinq scènes de l'accueil (FID-111), sans dépendance à la 3D. */
const grounds = ['#00838f', '#04191b', '#d3ecec', '#ffd84d', '#00838f'];
/** Début de chaque transition, puis sa fin : entre deux transitions, la scène ne bouge presque plus. */
const moves = [
  [0, 0.19],
  [0.29, 0.43],
  [0.55, 0.67],
  [0.79, 0.93],
] as const;

/** Avancement de 0 à 1 dans la section haute qui contient la scène fixe. */
export function progress(root: HTMLElement): number {
  const box = root.getBoundingClientRect();
  return Math.min(1, Math.max(0, -box.top / Math.max(1, box.height - window.innerHeight)));
}

/** Position entre les scènes, de 0 (accroche) à 4 (éventail des métiers). */
export function scenePosition(p: number): number {
  return moves.reduce(
    (sum, [start, end]) => sum + Math.min(1, Math.max(0, (p - start) / (end - start))),
    0,
  );
}

/** Scène dont le texte est lisible, ou `null` au milieu d'une transition. */
export function readableScene(position: number): number | null {
  const nearest = Math.round(position);
  return Math.abs(position - nearest) < 0.32 ? nearest : null;
}

/** Applique l'avancement aux textes, au compteur et au fond. */
export function show(root: HTMLElement, p: number, stamps: number): void {
  const position = scenePosition(p);
  const index = Math.min(3, Math.floor(position));
  const t = Math.min(1, Math.max(0, (position - index - 0.25) / 0.5));
  const cut = `${(t * t * (3 - 2 * t) * 100).toFixed(2)}%`;
  const stage = root.querySelector<HTMLElement>('.story__stage');
  // La couleur suivante monte du bas de l'écran.
  if (stage)
    stage.style.background = `linear-gradient(to top, ${grounds[index + 1]} ${cut}, ${grounds[index]} ${cut})`;
  const scene = String(readableScene(position) ?? '');
  if (root.dataset.scene !== scene) root.dataset.scene = scene;
  const count = root.querySelector('.story__count b');
  if (count && count.textContent !== String(stamps)) count.textContent = String(stamps);
}
