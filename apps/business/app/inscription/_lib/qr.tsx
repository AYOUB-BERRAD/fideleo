import QRCode from 'qrcode';

/** Tracé SVG des modules sombres d'un QR (un carré 1×1 par module). */
export function qrPath(value: string): { size: number; path: string } {
  const { modules } = QRCode.create(value, { errorCorrectionLevel: 'M' });
  const parts: string[] = [];
  for (let y = 0; y < modules.size; y += 1)
    for (let x = 0; x < modules.size; x += 1)
      if (modules.get(y, x)) parts.push(`M${x} ${y}h1v1h-1z`);
  return { size: modules.size, path: parts.join('') };
}

/** QR d'adhésion dessiné en SVG côté serveur, sans HTML injecté. */
export function QrCode({ value, label }: { value: string; label: string }) {
  const { size, path } = qrPath(value);
  const quiet = 2;
  return (
    <svg
      role="img"
      aria-label={label}
      viewBox={`${-quiet} ${-quiet} ${size + quiet * 2} ${size + quiet * 2}`}
      shapeRendering="crispEdges"
      xmlns="http://www.w3.org/2000/svg"
    >
      <rect
        x={-quiet}
        y={-quiet}
        width={size + quiet * 2}
        height={size + quiet * 2}
        fill="#FFFFFF"
      />
      <path d={path} fill="#04191B" />
    </svg>
  );
}
