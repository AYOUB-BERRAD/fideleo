import { getSignUpUrl } from '@workos-inc/authkit-nextjs';
import { redirect } from 'next/navigation';
import { loginHint } from '../_lib/signup';

/** Envoie vers la page d'inscription WorkOS, puis revient sur l'écran 2 « ton commerce ». */
export async function GET(request: Request) {
  const email = loginHint(new URL(request.url).searchParams.get('email'));
  redirect(
    await getSignUpUrl({
      returnTo: '/inscription/commerce',
      ...(email ? { loginHint: email } : {}),
    }),
  );
}
