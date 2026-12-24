import { NextResponse } from 'next/server';
import { putCardOnline, SignupFlowError } from '../../_lib/flow';
import { parsePublicationForm } from '../../_lib/signup';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

/** Écran 4 : met la carte en ligne avec l'accord du commerçant (FID-98). */
export async function POST(request: Request) {
  const input = (await request.json().catch(() => null)) as { tenantId?: unknown } | null;
  const form = parsePublicationForm(input);
  const tenantId = typeof input?.tenantId === 'string' ? input.tenantId : '';
  if (!form || !uuid.test(tenantId))
    return NextResponse.json(
      {
        code: 'VALIDATION_FAILED',
        detail: 'Indique la ville et l’adresse, puis donne ton accord.',
      },
      { status: 422 },
    );
  try {
    await putCardOnline(tenantId, form);
    return NextResponse.json({ online: true }, { headers: { 'cache-control': 'no-store' } });
  } catch (error) {
    if (error instanceof SignupFlowError)
      return NextResponse.json({ detail: error.message }, { status: error.status });
    throw error;
  }
}
