'use client';

/** « Télécharger l'affiche (PDF) » : l'impression du navigateur propose « Enregistrer en PDF ». */
export function PrintButton({ className }: { className?: string }) {
  return (
    <button type="button" className={className} onClick={() => window.print()}>
      Télécharger l&apos;affiche (PDF)
    </button>
  );
}
