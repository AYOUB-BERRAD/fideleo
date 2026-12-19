# FID-90 — Pages client et carte Wallet en arabe (lot A8)

## Goal

Proposer au client l'adhésion, la page de sa carte, la carte Google Wallet et les relances
automatiques en arabe, comme Fidelix et Trohet.

## Scope

- `/join/{storeId}` et `/join/{storeId}/carte` en français ou en arabe (RTL, Cairo), bouton de
  changement, langue du navigateur par défaut, langue gardée jusqu'à la page de la carte.
- Consentement WALLET arabe enregistré comme version `wallet-marketing-v1-ar`.
- Carte Google Wallet et relances (bienvenue, récompense prête, retour, anniversaire) avec
  traduction arabe choisie par le téléphone.
- Hors périmètre : darija (B2), espace commerçant, message libre du commerçant (reste tel quel),
  Apple Wallet (A1).

## Dependencies

- Jira : FID-90. Plan lot A (16/12). ADR-022 proposé, validation ayoub attendue.

## Durable decisions

- Pas de langue stockée en base ; la carte se traduit par les `translatedValues` de Google.
- Les noms saisis par le commerçant ne sont jamais traduits.

## Textes arabes à relire

| Où | Français | Arabe |
| --- | --- | --- |
| Adhésion, étiquette | sans appli, en quelques secondes | بدون تطبيق، في ثوانٍ |
| Adhésion, titre | Ta carte fidélité | بطاقة الوفاء |
| Adhésion, intro | Connecte-toi pour créer ta carte. Elle se retrouve sur n’importe quel téléphone. | سجّل الدخول لإنشاء بطاقتك. ستجدها على أي هاتف. |
| Erreur connexion | La connexion a été annulée ou a expiré. Tu peux réessayer. | أُلغي تسجيل الدخول أو انتهت صلاحيته. يمكنك المحاولة من جديد. |
| Erreur service | Le service est momentanément indisponible. Réessaie dans un instant. | الخدمة غير متاحة مؤقتًا. حاول مرة أخرى بعد قليل. |
| Erreur commerce fermé | Ce commerce n’accepte pas de nouvelles cartes pour le moment. | هذا المتجر لا يقبل بطاقات جديدة حاليًا. |
| Encadré | Facultatif | اختياري |
| Consentement | J’accepte de recevoir sur ma carte Wallet les messages de ce commerçant, dont un message pour mon anniversaire. | أوافق على تلقي رسائل هذا التاجر على بطاقتي في Wallet، ومنها رسالة بمناسبة عيد ميلادي. |
| Anniversaire | Mon anniversaire / Jour / Mois | عيد ميلادي / اليوم / الشهر |
| Mois | janvier … décembre | يناير، فبراير، مارس، أبريل، ماي، يونيو، يوليوز، غشت، شتنبر، أكتوبر، نونبر، دجنبر |
| Note | Gardé seulement avec ton accord, jamais montré au commerçant. Tu peux retirer ton accord à tout moment. | لا نحتفظ به إلا بموافقتك، ولا يُعرض على التاجر أبدًا. يمكنك سحب موافقتك في أي وقت. |
| Boutons | Continuer avec Google / Apple ; Recevoir un code par e-mail | المتابعة عبر Google / Apple ؛ استلام رمز عبر البريد الإلكتروني |
| Bas de page | Tes données restent chez X. Aucune offre sans ton accord. Confidentialité | تبقى بياناتك لدى X. لا عروض دون موافقتك. الخصوصية |
| Carte prête | bienvenue / Ta carte est prête | مرحبًا / بطاقتك جاهزة |
| Carte prête, intro | Ajoute-la à ton téléphone. Montre-la en caisse à chaque passage, même sans internet. | أضفها إلى هاتفك. أظهرها عند الصندوق في كل زيارة، حتى بدون إنترنت. |
| Carte prête | CODE CARTE / Ajouter à Google Wallet | رمز البطاقة / إضافة إلى Google Wallet |
| Carte prête | L’ajout au Wallet arrive bientôt. En attendant, garde ce code : le caissier peut le saisir. | الإضافة إلى Wallet قريبًا. في الأثناء، احتفظ بهذا الرمز: يمكن لأمين الصندوق إدخاله. |
| Carte prête | Apple Wallet : bientôt disponible. | Apple Wallet: قريبًا. |
| Carte Wallet | Tampons / Points | الطوابع / النقاط |
| Carte Wallet | Carte / Prochaine récompense / Code de retrait | البطاقة / المكافأة القادمة / رمز الاستلام |
| Carte Wallet | Pas de récompense à retirer | لا توجد مكافأة للاستلام |
| Carte Wallet | Café offert : encore 3 tampons / : disponible | Café offert · الطوابع المتبقية: 3 / Café offert: متاحة |
| Carte Wallet, avis | Donner votre avis sur Google | شارك رأيك على Google |
| Relance bienvenue | Bienvenue chez X — Votre carte est prête. Montrez-la à chaque passage pour cumuler vos tampons. | مرحبًا بك في X — بطاقتك جاهزة. أظهرها في كل زيارة لجمع الطوابع. |
| Relance récompense | Votre récompense est prête — R vous attend chez X. Donnez votre code de retrait au comptoir. | مكافأتك جاهزة — R في انتظارك لدى X. قدّم رمز الاستلام عند الصندوق. |
| Relance retour | X pense à vous — Cela fait un moment ! Votre carte vous attend avec 7/10 tampons. | X في انتظارك — مرّ وقت على زيارتك الأخيرة! بطاقتك في انتظارك (الطوابع: 7/10). |
| Relance anniversaire | Joyeux anniversaire ! — Toute l’équipe de X vous souhaite un très joyeux anniversaire. | عيد ميلاد سعيد! — يتمنى لك فريق X عيد ميلاد سعيدًا. |

## Current state

- Domaine (traductions de la carte et des relances, version de consentement arabe), adaptateur
  Google Wallet (champs localisés), pages `/join` bilingues. ADR-022 proposé.

## Verification

- Tests : domaine (textes, consentement), adaptateur Google, pages `/join` (langue, redirections,
  textes identiques au domaine). Captures d'écran manuelles en arabe et en français.

## Risks / deferred work

- Traductions à relire par ayoub avant le merge.
- Le nombre de tampons restants s'écrit « الطوابع المتبقية: 3 » pour éviter les accords du pluriel.
