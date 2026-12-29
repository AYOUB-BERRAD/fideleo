'use client';
import type { CorrectableActivityList, LoyaltyAdjustmentResponse } from '@fideleo/contracts';
import { useEffect, useRef, useState } from 'react';

type Gain = CorrectableActivityList['items'][number];

const reasons = [
  'Passage saisi deux fois',
  'Mauvais client',
  'Achat annulé ou remboursé',
  'Autre erreur de saisie',
] as const;

export function quantityLabel(quantity: string, unit: Gain['unit']): string {
  const plural = quantity === '0' || quantity === '1' ? '' : 's';
  return `${quantity} ${unit === 'POINTS' ? 'point' : 'passage'}${plural}`;
}

/** Phrase après un refus, ou `null` quand on ne sait pas si l'annulation a été faite. */
export function correctionRefusal(status: number, code: string): string | null {
  switch (code) {
    case 'ADJUSTMENT_SOURCE_CONFLICT':
    case 'RETURN_QUANTITY_EXCEEDS_SOURCE':
      return 'Ce passage a déjà été annulé. La liste est à jour.';
    case 'LOYALTY_FIFO_ACTIVE_HOLD_CONFLICT':
      return 'Une récompense de ce client est réservée. Remettez-la ou attendez la fin de la réservation, puis recommencez.';
    case 'SESSION_EXPIRED':
      return 'Votre session a expiré. Rechargez la page puis reconnectez-vous.';
  }
  if (status === 403) return 'Votre rôle ne permet pas d’annuler ce passage.';
  if (status >= 400 && status < 500 && status !== 429)
    return 'Annulation refusée. Rien n’a été modifié.';
  return null;
}

function successMessage(result: LoyaltyAdjustmentResponse): string {
  const cancelled = `Annulé : ${quantityLabel(result.quantity, result.unit)}.`;
  return result.debt === '0'
    ? `${cancelled} Nouveau solde : ${quantityLabel(result.available, result.unit)}.`
    : `${cancelled} Le client avait déjà utilisé ce gain : ses prochains passages combleront d’abord ${quantityLabel(result.debt, result.unit)}.`;
}

/**
 * Derniers gains du client, avec l'annulation de celui saisi par erreur (FID-104). La section
 * reste absente quand le rôle n'a pas le droit de corriger.
 */
export function VisitCorrections({
  tenantId,
  membershipId,
  onCorrected,
}: {
  tenantId: string;
  membershipId: string;
  onCorrected: () => void;
}) {
  const [gains, setGains] = useState<Gain[] | null>(null);
  const [hidden, setHidden] = useState(true);
  const [selected, setSelected] = useState<string | null>(null);
  const [reason, setReason] = useState<string>(reasons[0]);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ tone: 'status' | 'alert'; text: string } | null>(null);
  const [version, setVersion] = useState(0);
  const inFlight = useRef(false);
  const confirmButton = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const response = await fetch(
          `/customers/api/corrections?tenantId=${encodeURIComponent(tenantId)}&membershipId=${encodeURIComponent(membershipId)}`,
          { cache: 'no-store' },
        );
        if (!active) return;
        if (response.status === 403) return setHidden(true);
        if (!response.ok) throw new Error('unavailable');
        const list = (await response.json()) as CorrectableActivityList;
        if (!active) return;
        setGains(list.items);
        setHidden(false);
      } catch {
        if (!active) return;
        setGains(null);
        setHidden(false);
      }
    })();
    return () => {
      active = false;
    };
  }, [membershipId, tenantId, version]);

  useEffect(() => {
    if (selected) confirmButton.current?.focus();
  }, [selected]);

  if (hidden) return null;

  async function cancel(gain: Gain) {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setFeedback(null);
    try {
      const response = await fetch('/customers/api/corrections', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          tenantId,
          activityId: gain.activityId,
          quantity: gain.remainingQuantity,
          reason,
        }),
      });
      const body = (await response.json().catch(() => ({}))) as { code?: string };
      if (response.ok) {
        setFeedback({
          tone: 'status',
          text: successMessage(body as unknown as LoyaltyAdjustmentResponse),
        });
        onCorrected();
      } else {
        setFeedback({
          tone: 'alert',
          text:
            correctionRefusal(response.status, body.code ?? '') ??
            'Résultat incertain. Vérifiez la liste avant de recommencer.',
        });
      }
    } catch {
      setFeedback({
        tone: 'alert',
        text: 'Pas de réponse du serveur. Vérifiez la liste avant de recommencer.',
      });
    } finally {
      inFlight.current = false;
      setBusy(false);
      setSelected(null);
      setVersion((value) => value + 1);
    }
  }

  return (
    <section aria-label="Derniers passages">
      <h3>Derniers passages</h3>
      <p>Un passage saisi par erreur peut être annulé. L’annulation reste dans l’historique.</p>
      {feedback ? <p role={feedback.tone}>{feedback.text}</p> : null}
      {!gains ? (
        <>
          <p role="alert">Les derniers passages sont indisponibles.</p>
          <button type="button" onClick={() => setVersion((value) => value + 1)}>
            Réessayer
          </button>
        </>
      ) : gains.length === 0 ? (
        <p>Aucun passage enregistré.</p>
      ) : (
        <ul className="visit-corrections">
          {gains.map((gain) => {
            const when = new Date(gain.occurredAt).toLocaleString('fr-FR', {
              dateStyle: 'short',
              timeStyle: 'short',
            });
            const cancelled = gain.remainingQuantity === '0';
            return (
              <li key={gain.activityId}>
                <p>
                  <strong>{when}</strong> · {gain.storeName} ·{' '}
                  {quantityLabel(gain.earnedQuantity, gain.unit)}
                  {cancelled
                    ? ' · Annulé'
                    : gain.remainingQuantity !== gain.earnedQuantity
                      ? ` · Annulé en partie, reste ${quantityLabel(gain.remainingQuantity, gain.unit)}`
                      : ''}
                </p>
                {cancelled ? null : gain.source === 'POS' ? (
                  <p>À annuler depuis le logiciel de caisse.</p>
                ) : selected === gain.activityId ? (
                  <div className="visit-corrections__confirm">
                    <label htmlFor={`reason-${gain.activityId}`}>Motif</label>
                    <select
                      id={`reason-${gain.activityId}`}
                      value={reason}
                      disabled={busy}
                      onChange={(event) => setReason(event.target.value)}
                    >
                      {reasons.map((label) => (
                        <option key={label}>{label}</option>
                      ))}
                    </select>
                    <button
                      ref={confirmButton}
                      type="button"
                      disabled={busy}
                      onClick={() => void cancel(gain)}
                    >
                      {busy
                        ? 'Annulation…'
                        : `Confirmer : retirer ${quantityLabel(gain.remainingQuantity, gain.unit)}`}
                    </button>
                    <button type="button" disabled={busy} onClick={() => setSelected(null)}>
                      Garder ce passage
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      setFeedback(null);
                      setReason(reasons[0]);
                      setSelected(gain.activityId);
                    }}
                  >
                    Annuler ce passage <span className="sr-only">du {when}</span>
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
