/** Carte d'exemple, décorative. Le motif n'est pas un QR lisible : il ne peut pas être scanné. */
const finder = [
  [0, 0],
  [10, 0],
  [0, 10],
] as const;
const dots = Array.from({ length: 17 * 17 }, (_, index) => [index % 17, Math.floor(index / 17)])
  .filter(
    ([x = 0, y = 0]) =>
      !finder.some(([fx, fy]) => x >= fx - 1 && x <= fx + 7 && y >= fy - 1 && y <= fy + 7) &&
      (x * 7 + y * 11 + x * y) % 5 < 2,
  )
  .map(([x, y]) => `M${x} ${y}h1v1h-1z`)
  .join('');

function CodePattern() {
  return (
    <svg className="site-card__code" viewBox="-1.5 -1.5 20 20" focusable="false">
      <rect x="-1.5" y="-1.5" width="20" height="20" rx="2" fill="#fff" />
      <path d={dots} fill="#04191b" />
      {finder.map(([x, y]) => (
        <g key={`${x}-${y}`}>
          <rect x={x + 0.5} y={y + 0.5} width="6" height="6" fill="none" stroke="#04191b" />
          <rect x={x + 2} y={y + 2} width="3" height="3" fill="#04191b" />
        </g>
      ))}
    </svg>
  );
}

export function StampCard({
  business,
  stamps,
  filled,
  reward,
}: {
  business: string;
  stamps: number;
  filled: number;
  reward: string;
}) {
  const left = stamps - filled;
  return (
    <div className="site-card site-card--stamps" aria-hidden="true">
      <div className="site-card__head">
        <span className="site-card__badge">{business.slice(0, 1)}</span>
        <strong>{business}</strong>
        <small>Tampons</small>
      </div>
      <div className="site-card__stamps">
        {Array.from({ length: stamps }, (_, index) => (
          <span key={index} data-filled={index < filled}>
            {index < filled ? '✓' : ''}
          </span>
        ))}
      </div>
      <dl>
        <div>
          <dt>Récompense</dt>
          <dd>{reward}</dd>
        </div>
        <div>
          <dt>Il te manque</dt>
          <dd>
            {left} tampon{left > 1 ? 's' : ''}
          </dd>
        </div>
      </dl>
      <CodePattern />
    </div>
  );
}

export function PointsCard() {
  return (
    <div className="site-card site-card--points" aria-hidden="true">
      <div className="site-card__head">
        <span className="site-card__badge">B</span>
        <strong>Barbier Riad</strong>
        <small>Points</small>
      </div>
      <div className="site-card__points">
        <b>240</b>
        <span>Points</span>
        <i />
      </div>
      <dl>
        <div>
          <dt>Récompense</dt>
          <dd>Coupe offerte</dd>
        </div>
      </dl>
      <CodePattern />
    </div>
  );
}
