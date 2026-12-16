import { NextResponse } from 'next/server';
import { jsonBody, operationApiRequest, requiredString } from '../proxy';

const walletCardCode = /^FDC1-[A-Z2-7]{26}$/u;

/** Code imprimé sur une carte Wallet (FID-78), saisi ou scanné en caisse. */
function asWalletCardCode(token: string): string | null {
  const normalized = token.trim().toUpperCase();
  return walletCardCode.test(normalized) ? normalized : null;
}

/**
 * Lecture d'un code en caisse. Le QR à usage unique de l'application suit FID-26 ; le code fixe
 * d'une carte Wallet (FID-85) passe par la lecture de carte et rend la même forme au poste.
 */
export async function POST(request: Request) {
  const body = await jsonBody(request);
  const tenantId = requiredString(body, 'tenantId');
  const storeId = requiredString(body, 'storeId');
  const token = requiredString(body, 'token');
  const code = asWalletCardCode(token);
  if (!code)
    return operationApiRequest('/business/qr-resolutions', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ tenantId, storeId, token }),
    });

  const response = await operationApiRequest('/business/wallet-card-resolutions', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ tenantId, storeId, code }),
  });
  const payload = (await response.json().catch(() => null)) as Record<string, unknown> | null;
  if (!response.ok) {
    // Même message au poste qu'un QR expiré : carte d'un autre commerce, révoquée ou inconnue.
    const invalid = payload?.code === 'WALLET_CARD_CODE_INVALID';
    return NextResponse.json(invalid ? { ...payload, code: 'QR_TOKEN_INVALID' } : (payload ?? {}), {
      status: response.status,
    });
  }
  return NextResponse.json({
    resolutionId: payload?.resolutionId,
    status: 'MEMBERSHIP_FOUND',
    membershipId: payload?.membershipId,
    membershipStatus: payload?.membershipStatus,
    expiresAt: payload?.expiresAt,
    source: 'WALLET_CARD',
  });
}
