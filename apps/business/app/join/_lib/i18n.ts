/**
 * Langue des pages client (FID-90, ADR-022) : français ou arabe. Le choix explicite (`?langue=`)
 * l'emporte ; sinon la première langue du navigateur ; sinon le français.
 */
export const joinLanguages = ['fr', 'ar'] as const;
export type JoinLanguage = (typeof joinLanguages)[number];

export function isJoinLanguage(value: unknown): value is JoinLanguage {
  return value === 'fr' || value === 'ar';
}

export function pickJoinLanguage(
  requested: string | string[] | undefined,
  acceptLanguage: string | null,
): JoinLanguage {
  if (isJoinLanguage(requested)) return requested;
  const first = acceptLanguage?.split(',')[0]?.trim().toLowerCase() ?? '';
  return first === 'ar' || first.startsWith('ar-') ? 'ar' : 'fr';
}

/** Ajoute la langue au chemin quand ce n'est pas le français (le défaut). */
export function withJoinLanguage(path: string, language: JoinLanguage | undefined): string {
  if (language !== 'ar') return path;
  return `${path}${path.includes('?') ? '&' : '?'}langue=ar`;
}

/** Version du texte de consentement WALLET réellement affiché, enregistrée comme preuve. */
export function walletConsentVersion(language: JoinLanguage | undefined): string {
  return language === 'ar' ? 'wallet-marketing-v1-ar' : 'wallet-marketing-v1';
}

export interface JoinTexts {
  direction: 'ltr' | 'rtl';
  switchLabel: string;
  thisMerchant: string;
  tagline: string;
  title: (merchant: string) => string[];
  lead: string;
  errors: Record<'connexion' | 'indisponible' | 'ferme', string>;
  optional: string;
  walletConsent: string;
  birthday: string;
  day: string;
  month: string;
  dayLabel: string;
  monthLabel: string;
  months: readonly string[];
  optInNote: string;
  withdraw: string;
  withdrawn: string;
  google: string;
  apple: string;
  email: string;
  fine: (merchant: string) => string;
  privacy: string;
  welcome: string;
  readyTitle: string[];
  readyLead: string;
  cardCode: string;
  addGoogle: string;
  addApple: string;
  walletSoon: string;
  appleSoon: string;
}

export const joinTexts: Record<JoinLanguage, JoinTexts> = {
  fr: {
    direction: 'ltr',
    switchLabel: 'العربية',
    thisMerchant: 'ce commerce',
    tagline: 'sans appli, en quelques secondes',
    title: (merchant) => ['Ta carte', 'fidélité', merchant],
    lead: 'Connecte-toi pour créer ta carte. Elle se retrouve sur n’importe quel téléphone.',
    errors: {
      connexion: 'La connexion a été annulée ou a expiré. Tu peux réessayer.',
      indisponible: 'Le service est momentanément indisponible. Réessaie dans un instant.',
      ferme: 'Ce commerce n’accepte pas de nouvelles cartes pour le moment.',
    },
    optional: 'Facultatif',
    walletConsent:
      'J’accepte de recevoir sur ma carte Wallet les messages de ce commerçant, dont un message pour mon anniversaire.',
    birthday: 'Mon anniversaire',
    day: 'Jour',
    month: 'Mois',
    dayLabel: 'Jour de mon anniversaire',
    monthLabel: 'Mois de mon anniversaire',
    months: [
      'janvier',
      'février',
      'mars',
      'avril',
      'mai',
      'juin',
      'juillet',
      'août',
      'septembre',
      'octobre',
      'novembre',
      'décembre',
    ],
    optInNote:
      'Gardé seulement avec ton accord, jamais montré au commerçant. Tu peux retirer ton accord à tout moment.',
    withdraw: 'J’ai déjà donné mon accord et je veux le retirer.',
    withdrawn: 'C’est noté : tu ne recevras plus les messages de ce commerçant sur ta carte.',
    google: 'Continuer avec Google',
    apple: 'Continuer avec Apple',
    email: 'Recevoir un code par e-mail',
    fine: (merchant) =>
      `Tes données servent à gérer ta carte chez ${merchant}. Aucune offre sans ton accord.`,
    privacy: 'Confidentialité',
    welcome: 'bienvenue',
    readyTitle: ['Ta carte', 'est prête'],
    readyLead:
      'Ajoute-la à ton téléphone. Montre-la en caisse à chaque passage, même sans internet.',
    cardCode: 'CODE CARTE',
    addGoogle: 'Ajouter à Google Wallet',
    addApple: 'Ajouter à Apple Wallet',
    walletSoon:
      'L’ajout au Wallet arrive bientôt. En attendant, garde ce code : le caissier peut le saisir.',
    appleSoon: 'Apple Wallet : bientôt disponible.',
  },
  ar: {
    direction: 'rtl',
    switchLabel: 'Français',
    thisMerchant: 'هذا المتجر',
    tagline: 'بدون تطبيق، في ثوانٍ',
    title: (merchant) => ['بطاقة', 'الوفاء', merchant],
    lead: 'سجّل الدخول لإنشاء بطاقتك. ستجدها على أي هاتف.',
    errors: {
      connexion: 'أُلغي تسجيل الدخول أو انتهت صلاحيته. يمكنك المحاولة من جديد.',
      indisponible: 'الخدمة غير متاحة مؤقتًا. حاول مرة أخرى بعد قليل.',
      ferme: 'هذا المتجر لا يقبل بطاقات جديدة حاليًا.',
    },
    optional: 'اختياري',
    walletConsent:
      'أوافق على تلقي رسائل هذا التاجر على بطاقتي في Wallet، ومنها رسالة بمناسبة عيد ميلادي.',
    birthday: 'عيد ميلادي',
    day: 'اليوم',
    month: 'الشهر',
    dayLabel: 'يوم عيد ميلادي',
    monthLabel: 'شهر عيد ميلادي',
    // Noms des mois en usage au Maroc.
    months: [
      'يناير',
      'فبراير',
      'مارس',
      'أبريل',
      'ماي',
      'يونيو',
      'يوليوز',
      'غشت',
      'شتنبر',
      'أكتوبر',
      'نونبر',
      'دجنبر',
    ],
    optInNote: 'لا نحتفظ به إلا بموافقتك، ولا يُعرض على التاجر أبدًا. يمكنك سحب موافقتك في أي وقت.',
    withdraw: 'سبق أن وافقت وأريد سحب موافقتي.',
    withdrawn: 'تم: لن تصلك بعد الآن رسائل هذا التاجر على بطاقتك.',
    google: 'المتابعة عبر Google',
    apple: 'المتابعة عبر Apple',
    email: 'استلام رمز عبر البريد الإلكتروني',
    fine: (merchant) => `تُستعمل بياناتك لإدارة بطاقتك لدى ${merchant}. لا عروض دون موافقتك.`,
    privacy: 'الخصوصية',
    welcome: 'مرحبًا',
    readyTitle: ['بطاقتك', 'جاهزة'],
    readyLead: 'أضفها إلى هاتفك. أظهرها عند الصندوق في كل زيارة، حتى بدون إنترنت.',
    cardCode: 'رمز البطاقة',
    addGoogle: 'إضافة إلى Google Wallet',
    addApple: 'إضافة إلى Apple Wallet',
    walletSoon:
      'الإضافة إلى Wallet قريبًا. في الأثناء، احتفظ بهذا الرمز: يمكن لأمين الصندوق إدخاله.',
    appleSoon: 'Apple Wallet: قريبًا.',
  },
};
