import Link from 'next/link';
import { MerchantOnboardingWizard } from './wizard';

export default function OnboardingPage() {
  return (
    <main style={{ marginInline: 'auto', maxInlineSize: 1120, padding: 24 }}>
      <MerchantOnboardingWizard />
      <p>
        <Link href="/">Quitter et reprendre plus tard</Link>
      </p>
    </main>
  );
}
