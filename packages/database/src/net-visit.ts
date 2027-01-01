/** Passage net : accepté et pas entièrement annulé depuis (ADR-006), comme dans les segments. */
export const netVisit = `activity.status = 'ACCEPTED' AND activity.earned_quantity > (
  SELECT COALESCE(sum(reversal.quantity), 0) FROM activity_reversal reversal
  WHERE reversal.tenant_id = activity.tenant_id AND reversal.activity_id = activity.id
)`;
