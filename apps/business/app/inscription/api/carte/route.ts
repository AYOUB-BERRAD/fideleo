import { NextResponse } from 'next/server';
import { publishCard, SignupFlowError } from '../../_lib/flow';
import { parseCardForm } from '../../_lib/signup';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

/** Écran 3 : programme, récompense et publication de la carte. */
export async function POST(request: Request) {
  const input = (await request.json().catch(() => null)) as { tenantId?: unknown } | null;
  const card = parseCardForm(input);
  const tenantId = typeof input?.tenantId === 'string' ? input.tenantId : '';
  if (!card || !uuid.test(tenantId))
    return NextResponse.json(
      { code: 'VALIDATION_FAILED', detail: 'Choisis un nombre valide et nomme ta récompense.' },
      { status: 422 },
    );
  try {
    return NextResponse.json(await publishCard(tenantId, card), {
      headers: { 'cache-control': 'no-store' },
    });
  } catch (error) {
    if (error instanceof SignupFlowError)
      return NextResponse.json({ detail: error.message }, { status: error.status });
    throw error;
  }
}
