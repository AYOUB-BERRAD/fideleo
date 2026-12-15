import { NextResponse } from 'next/server';
import { createBusiness, SignupFlowError } from '../../_lib/flow';
import { parseBusinessForm } from '../../_lib/signup';

/** Écran 2 : crée (ou reprend) l'enseigne puis ouvre le magasin principal. */
export async function POST(request: Request) {
  const form = parseBusinessForm(await request.json().catch(() => null));
  if (!form)
    return NextResponse.json(
      { code: 'VALIDATION_FAILED', detail: 'Vérifie le nom, la ville et le numéro WhatsApp.' },
      { status: 422 },
    );
  try {
    return NextResponse.json(await createBusiness(form), {
      headers: { 'cache-control': 'no-store' },
    });
  } catch (error) {
    if (error instanceof SignupFlowError)
      return NextResponse.json({ detail: error.message }, { status: error.status });
    throw error;
  }
}
