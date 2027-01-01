/** Dessins 2D posés sur les cartes en 3D de l'accueil (FID-111). Cartes d'exemple, décoratives. */
export interface SampleCard {
  business: string;
  stamps: number;
  filled: number;
  reward: string;
}

interface Look {
  bg: string;
  zone: string;
  ink: string;
  pop: string;
  onPop: string;
  stamp: string;
}

export const colors = {
  encre: '#04191b',
  turquoise: '#00838f',
  creme: '#f2f7f4',
  brume: '#d3ecec',
  jaune: '#ffd84d',
} as const;
const C = colors;

/** Carte principale, puis les cartes de l'éventail à tour de rôle. */
export const mainLook: Look = {
  bg: C.encre,
  zone: '#0b3438',
  ink: '#ffffff',
  pop: C.jaune,
  onPop: C.encre,
  stamp: C.jaune,
};
export const fanLooks: readonly Look[] = [
  {
    bg: C.creme,
    zone: C.turquoise,
    ink: C.encre,
    pop: C.turquoise,
    onPop: '#ffffff',
    stamp: C.jaune,
  },
  { bg: C.jaune, zone: C.encre, ink: C.encre, pop: C.encre, onPop: C.jaune, stamp: C.jaune },
  {
    bg: C.brume,
    zone: '#005f68',
    ink: C.encre,
    pop: '#005f68',
    onPop: '#ffffff',
    stamp: '#ffffff',
  },
];

/** Centre d'un tampon sur la face de la carte (400 × 620). */
export const spot = (i: number, n: number): readonly [number, number] => {
  const cols = n === 5 ? 5 : n === 12 ? 6 : n === 6 ? 3 : n === 8 ? 4 : 5;
  const gap = cols === 6 ? 58 : 70;
  return [
    200 + ((i % cols) - (cols - 1) / 2) * gap,
    190 + Math.floor(i / cols) * 76 + (n === 5 ? 38 : 0),
  ];
};
const logo = (
  g: CanvasRenderingContext2D,
  x: number,
  y: number,
  size: number,
  ink: string,
  dot: string,
) => {
  g.font = `${size}px Anton`;
  g.textAlign = 'left';
  g.fillStyle = ink;
  g.fillText('fideleoo', x, y);
  const w = g.measureText('fideleoo').width;
  g.fillStyle = dot;
  g.beginPath();
  g.arc(x + w + size * 0.2, y - size * 0.3, size * 0.15, 0, 7);
  g.fill();
};
export function drawFoot(g: CanvasRenderingContext2D, reward: string, look: Look) {
  g.fillStyle = look.ink;
  g.textAlign = 'left';
  g.font = '500 16px Inter';
  g.fillText('Récompense', 30, 378);
  g.font = '700 23px Inter';
  g.fillText(reward, 30, 407);
  logo(g, 30, 586, 40, look.ink, look.pop);
}
/** `real` : la carte principale reçoit de vrais tampons en relief, ils ne sont pas dessinés. */
export function drawFront(
  { business: name, stamps: n, filled, reward }: SampleCard,
  look: Look,
  real: boolean,
) {
  return (g: CanvasRenderingContext2D) => {
    g.fillStyle = look.bg;
    g.fillRect(0, 0, 400, 620);
    g.fillStyle = look.pop;
    g.beginPath();
    g.roundRect(30, 32, 50, 50, 14);
    g.fill();
    g.fillStyle = look.onPop;
    g.font = '28px Anton';
    g.textAlign = 'center';
    g.fillText(name.slice(0, 1), 55, 68);
    g.fillStyle = look.ink;
    g.textAlign = 'left';
    g.font = '700 24px Inter';
    g.fillText(name, 94, 66);
    g.fillStyle = look.zone;
    g.fillRect(0, 122, 400, 212);
    for (let i = 0; i < n; i++) {
      const [x, y] = spot(i, n),
        r = n === 12 ? 23 : 27;
      g.beginPath();
      g.arc(x, y, r, 0, 7);
      if (!real && i < filled) {
        g.fillStyle = look.stamp;
        g.fill();
        g.strokeStyle = look.zone;
        g.lineWidth = 4;
        g.beginPath();
        g.moveTo(x - 9, y + 1);
        g.lineTo(x - 2, y + 8);
        g.lineTo(x + 10, y - 7);
        g.stroke();
      } else {
        g.strokeStyle = look.ink;
        g.globalAlpha = 0.6;
        g.lineWidth = 2;
        g.setLineDash([6, 5]);
        g.stroke();
        g.setLineDash([]);
        g.globalAlpha = 1;
      }
    }
    if (!real) drawFoot(g, reward, look);
  };
}
/** Motif décoratif : ce n'est pas un QR lisible. */
export const drawBack = (business: string) => (g: CanvasRenderingContext2D) => {
  g.fillStyle = C.creme;
  g.fillRect(0, 0, 400, 620);
  g.fillStyle = C.encre;
  g.textAlign = 'center';
  g.font = '34px Anton';
  g.fillText(business.toUpperCase(), 200, 78);
  const u = 300 / 17,
    ox = 50,
    oy = 118,
    eye = [
      [0, 0],
      [10, 0],
      [0, 10],
    ] as const;
  for (let y = 0; y < 17; y++)
    for (let x = 0; x < 17; x++) {
      if (
        eye.some(([a, b]) => x >= a - 1 && x <= a + 7 && y >= b - 1 && y <= b + 7) ||
        (x * 7 + y * 11 + x * y) % 5 >= 3
      )
        continue;
      g.beginPath();
      g.roundRect(ox + x * u + 1, oy + y * u + 1, u - 2, u - 2, 4);
      g.fill();
    }
  for (const [a, b] of eye) {
    g.lineWidth = u;
    g.strokeStyle = C.turquoise;
    g.beginPath();
    g.roundRect(ox + (a + 0.5) * u, oy + (b + 0.5) * u, u * 6, u * 6, 16);
    g.stroke();
    g.beginPath();
    g.roundRect(ox + (a + 2) * u, oy + (b + 2) * u, u * 3, u * 3, 9);
    g.fill();
  }
  g.font = '700 34px Caveat';
  g.fillText('Scanne, ta carte est prête', 200, 480);
  logo(g, 135, 574, 40, C.encre, C.turquoise);
};
