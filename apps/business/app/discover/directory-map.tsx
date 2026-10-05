'use client';
import { Component, useEffect, useState, type ReactNode } from 'react';
import type { PublicStore } from '@fideleo/contracts';
export class DirectoryMapBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    return this.state.failed ? (
      <p role="status">
        La carte est indisponible. Tous les commerces restent consultables dans la liste.
      </p>
    ) : (
      this.props.children
    );
  }
}
export function DirectoryMap({ stores }: { stores: PublicStore[] }) {
  const [supported, setSupported] = useState(true);
  useEffect(() => setSupported(typeof window.SVGSVGElement !== 'undefined'), []);
  const points = stores.filter((s) => s.latitude !== null && s.longitude !== null);
  if (!supported)
    return <p role="status">La carte est indisponible. Utilisez la liste complète ci-dessous.</p>;
  if (!points.length) return <p>Aucune position cartographique publiée pour ces résultats.</p>;
  const center = points[0]!.longitude!;
  const longitude = (n: number) => center + ((n - center + 540) % 360) - 180;
  const west = Math.min(...points.map((p) => longitude(p.longitude!))) - 0.02,
    east = Math.max(...points.map((p) => longitude(p.longitude!))) + 0.02;
  const south = Math.max(-90, Math.min(...points.map((p) => p.latitude!)) - 0.02),
    north = Math.min(90, Math.max(...points.map((p) => p.latitude!)) + 0.02);
  const cosine = Math.max(0.01, Math.cos((((north + south) / 2) * Math.PI) / 180)),
    scale = Math.min(860 / ((east - west) * cosine), 420 / (north - south));
  const x = (lon: number) => 480 + (longitude(lon) - (west + east) / 2) * cosine * scale,
    y = (lat: number) => 260 - (lat - (north + south) / 2) * scale;
  return (
    <figure style={{ margin: 0 }}>
      <svg
        viewBox="0 0 960 520"
        role="img"
        aria-labelledby="directory-map-title directory-map-description"
        style={{ width: '100%', background: '#ecf2ee', borderRadius: 16 }}
      >
        <title id="directory-map-title">Carte géographique des commerces affichés</title>
        <desc id="directory-map-description">
          Nord en haut. Activez une position pour retrouver sa fiche dans la liste. Carte des
          positions sans fond de rue.
        </desc>
        <path d="M40 40H920V480H40Z M40 260H920 M480 40V480" fill="none" stroke="#bbc9c0" />
        <text x="48" y="65" fill="#344d42">
          N ↑
        </text>
        <text x="48" y="468" fill="#344d42">
          Positions publiées · distances à vol d’oiseau
        </text>
        <text x="910" y="65" textAnchor="end" fill="#344d42">
          {north.toFixed(3)}° N
        </text>
        <text x="910" y="468" textAnchor="end" fill="#344d42">
          {south.toFixed(3)}° N
        </text>
        {points.map((s, index) => (
          <a key={s.id} href={`#store-${s.id}`} aria-label={`Voir ${s.name} dans la liste`}>
            <circle
              cx={x(s.longitude!)}
              cy={y(s.latitude!)}
              r={17}
              fill="#146447"
              stroke="white"
              strokeWidth={3}
            />
            <text
              x={x(s.longitude!)}
              y={y(s.latitude!) + 5}
              textAnchor="middle"
              fill="white"
              fontSize={14}
            >
              {stores.indexOf(s) + 1 || index + 1}
            </text>
            <title>
              {s.name} · {s.city}
            </title>
          </a>
        ))}
      </svg>
      <figcaption>
        Les positions sont renseignées par les commerces. Cette carte ne fournit pas d’itinéraire.
      </figcaption>
    </figure>
  );
}
