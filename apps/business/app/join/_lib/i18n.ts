/**
 * Langue des pages client (FID-90, ADR-022 ; darija : FID-106, ADR-024) : français, darija
 * (`ary`, code ISO 639-3 de l'arabe marocain, en lettres arabes) ou arabe standard. Le choix
 * explicite (`?langue=`) l'emporte ; sinon la première langue du navigateur (arabe du Maroc =
 * darija) ; sinon le français.
 */
export const joinLanguages = ['fr', 'ary', 'ar'] as const;
export type JoinLanguage = (typeof joinLanguages)[number];

export function isJoinLanguage(value: unknown): value is JoinLanguage {
  return (joinLanguages as readonly unknown[]).includes(value);
}

export function pickJoinLanguage(
  requested: string | string[] | undefined,
  acceptLanguage: string | null,
): JoinLanguage {
  if (isJoinLanguage(requested)) return requested;
  const first = acceptLanguage?.split(',')[0]?.trim().toLowerCase() ?? '';
  if (first === 'ary' || first.startsWith('ary-') || first === 'ar-ma') return 'ary';
  return first === 'ar' || first.startsWith('ar-') ? 'ar' : 'fr';
}

/** Ajoute la langue au chemin quand ce n'est pas le français (le défaut). */
export function withJoinLanguage(path: string, language: JoinLanguage | undefined): string {
  if (!language || language === 'fr') return path;
  return `${path}${path.includes('?') ? '&' : '?'}langue=${language}`;
}

/** Version du texte de consentement WALLET réellement affiché, enregistrée comme preuve. */
export function walletConsentVersion(language: JoinLanguage | undefined): string {
  return language && language !== 'fr' ? `wallet-marketing-v1-${language}` : 'wallet-marketing-v1';
}

/** Nom de chaque langue, écrit dans cette langue (boutons de changement). */
export const joinLanguageNames: Record<JoinLanguage, string> = {
  fr: 'Français',
  ary: 'الدارجة',
  ar: 'العربية',
};

// Noms des mois en usage au Maroc, communs à la darija et à l'arabe.
const moroccanMonths = [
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
] as const;

export interface JoinTexts {
  direction: 'ltr' | 'rtl';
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
  ary: {
    direction: 'rtl',
    thisMerchant: 'هاد المحل',
    tagline: 'بلا تطبيق، فشي ثواني',
    title: (merchant) => ['الكارط', 'ديال الوفاء', merchant],
    lead: 'تسجّل باش تصاوب الكارط ديالك. غادي تلقاها فأي تيليفون.',
    errors: {
      connexion: 'الدخول تلغى ولا سالا الوقت ديالو. تقدر تعاود تجرّب.',
      indisponible: 'الخدمة واقفة دابا. عاود جرّب من بعد شوية.',
      ferme: 'هاد المحل ما كيقبلش كارطات جداد دابا.',
    },
    optional: 'ماشي ضروري',
    walletConsent:
      'كنقبل توصلني على الكارط ديالي فـ Wallet الميساجات ديال هاد المحل، ومنها ميساج فعيد الميلاد ديالي.',
    birthday: 'عيد الميلاد ديالي',
    day: 'النهار',
    month: 'الشهر',
    dayLabel: 'نهار عيد الميلاد ديالي',
    monthLabel: 'شهر عيد الميلاد ديالي',
    months: moroccanMonths,
    optInNote:
      'كنحتافظو بيه غير إلا وافقتي، وعمرو ما كيبان لمول المحل. تقدر ترجع فالموافقة ديالك فأي وقت.',
    withdraw: 'كنت وافقت من قبل وبغيت نحيّد الموافقة ديالي.',
    withdrawn: 'صافي: ما غاديش يبقاو يوصلوك الميساجات ديال هاد المحل على الكارط ديالك.',
    google: 'كمّل بـ Google',
    apple: 'كمّل بـ Apple',
    email: 'صيفطو ليا كود فالإيميل',
    fine: (merchant) =>
      `المعلومات ديالك كنستعملوها باش نسيّرو الكارط ديالك عند ${merchant}. حتى عرض ما غادي يوصلك بلا موافقتك.`,
    privacy: 'الخصوصية',
    welcome: 'مرحبا بيك',
    readyTitle: ['الكارط ديالك', 'واجدة'],
    readyLead: 'زيدها فالتيليفون ديالك. ورّيها فلاكيس كل مرة تجي، واخا ما يكونش عندك الأنترنيت.',
    cardCode: 'كود الكارط',
    addGoogle: 'زيدها فـ Google Wallet',
    addApple: 'زيدها فـ Apple Wallet',
    walletSoon: 'قريب غادي تقدر تزيدها فـ Wallet. دابا احتافظ بهاد الكود: مول لاكيس يقدر يدخّلو.',
    appleSoon: 'Apple Wallet: قريب.',
  },
  ar: {
    direction: 'rtl',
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
    months: moroccanMonths,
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
