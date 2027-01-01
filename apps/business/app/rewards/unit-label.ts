/** Lu par la page (serveur) et les formulaires (navigateur) : ne pas mettre dans un fichier « use client ». */
export function unitLabel(unit: 'POINTS' | 'VISITS'): string {
  return unit === 'POINTS' ? 'points' : 'visites';
}
