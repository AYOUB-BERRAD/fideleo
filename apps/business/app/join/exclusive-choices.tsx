'use client';

import type { ChangeEvent, ReactNode } from 'react';

/**
 * Groupe facultatif de l'écran d'adhésion : donner son accord et le retirer s'excluent, cocher
 * l'un décoche l'autre. Sans JavaScript, le serveur garde la même règle (le retrait l'emporte).
 */
export function ExclusiveChoices({
  className,
  children,
}: {
  className?: string;
  children: ReactNode;
}) {
  function keepOne(event: ChangeEvent<HTMLFieldSetElement>) {
    const changed: EventTarget = event.target;
    if (!(changed instanceof HTMLInputElement) || changed.type !== 'checkbox' || !changed.checked)
      return;
    for (const other of event.currentTarget.querySelectorAll<HTMLInputElement>(
      'input[type="checkbox"]',
    ))
      if (other !== changed) other.checked = false;
  }
  return (
    <fieldset className={className} onChange={keepOne}>
      {children}
    </fieldset>
  );
}
