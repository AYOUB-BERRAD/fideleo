/**
 * Pages par métier du site public (FID-108, lot B8). Textes d'exemple : aucun chiffre de résultat,
 * aucun témoignage, et seulement des fonctions déjà livrées.
 */
export interface Trade {
  slug: string;
  /** Nom du métier, comme le commerçant le dit. */
  name: string;
  /** « pour … » dans les titres et la description. */
  plural: string;
  title: readonly string[];
  intro: string;
  /** Carte d'exemple, clairement fictive. */
  card: { business: string; stamps: number; filled: number; reward: string };
  problem: string;
  uses: ReadonlyArray<{ title: string; text: string }>;
  advice: string;
}

export const trades: readonly Trade[] = [
  {
    slug: 'cafe',
    name: 'Café',
    plural: 'les cafés',
    title: ['Le café du matin,', 'chez toi.', 'Pas à côté.'],
    intro:
      'Tes habitués passent plusieurs fois par semaine. Chaque café devient un tampon, et la carte reste dans leur téléphone.',
    card: { business: 'Café Atlas', stamps: 10, filled: 6, reward: 'Un café offert' },
    problem:
      'La carte en carton finit au fond d’une poche. Le client en redemande une, repart de zéro, ou laisse tomber.',
    uses: [
      {
        title: 'Un scan entre deux commandes',
        text: 'Le serveur scanne la carte avec le téléphone de la caisse. Le tampon s’ajoute tout de suite.',
      },
      {
        title: 'Le rappel au bon endroit',
        text: 'Près de ton café, le téléphone du client peut afficher sa carte sur l’écran verrouillé.',
      },
      {
        title: 'L’offre de l’heure creuse',
        text: 'Un message sur la carte pour annoncer la pâtisserie du jour, une fois par semaine au plus.',
      },
    ],
    advice: '10 passages pour un café offert : simple à expliquer, et vite atteint par un habitué.',
  },
  {
    slug: 'barbier',
    name: 'Barbier',
    plural: 'les barbiers',
    title: ['La prochaine coupe', 'est déjà', 'dans sa poche.'],
    intro:
      'Un client satisfait revient, sauf s’il oublie. Sa carte compte ses coupes et lui rappelle que tu existes.',
    card: { business: 'Barbier Riad', stamps: 8, filled: 5, reward: 'Une coupe offerte' },
    problem:
      'Tu connais les visages, mais pas les dates. Quand un régulier disparaît, tu t’en rends compte trop tard.',
    uses: [
      {
        title: 'Une relance après l’absence',
        text: 'Tu choisis le nombre de jours. Passé ce délai, la carte envoie un rappel au client.',
      },
      {
        title: 'Qui vient, et depuis quand',
        text: 'La fiche client montre ses passages, ses récompenses et les notes de ton équipe.',
      },
      {
        title: 'Un avis Google, sans pression',
        text: 'Après une visite, un lien vers ta fiche Google. Sans cadeau en échange : Google l’interdit.',
      },
    ],
    advice: '8 coupes pour une offerte, avec une relance au bout de 30 jours sans visite.',
  },
  {
    slug: 'institut-de-beaute',
    name: 'Institut de beauté',
    plural: 'les instituts et les ongleries',
    title: ['Elle repart belle.', 'Fais-la', 'revenir.'],
    intro:
      'Soin, épilation, ongles : tes clientes reviennent à un rythme régulier. La carte t’aide à garder ce rythme.',
    card: { business: 'Institut Salma', stamps: 6, filled: 4, reward: 'Un soin offert' },
    problem:
      'Entre deux rendez-vous, une cliente essaie un autre salon. Sans rappel, tu la perds sans le savoir.',
    uses: [
      {
        title: 'L’anniversaire, avec son accord',
        text: 'Si la cliente donne le jour et le mois, sa carte lui envoie ton message. Jamais l’année.',
      },
      {
        title: 'Des points selon la visite',
        text: 'Tampons ou points : tu choisis la règle qui va à tes prestations.',
      },
      {
        title: 'Des récompenses variées',
        text: 'Plusieurs récompenses dans ton catalogue, avec un stock si tu en as besoin.',
      },
    ],
    advice: '6 visites pour un soin offert. Peu de passages suffisent, car ils sont espacés.',
  },
  {
    slug: 'pressing',
    name: 'Pressing',
    plural: 'les pressings',
    title: ['Chemise propre,', 'client', 'fidèle.'],
    intro:
      'Le client passe déposer, puis récupérer. Chaque dépôt compte, et la carte ne se perd pas dans une poche de veste.',
    card: { business: 'Pressing Nour', stamps: 10, filled: 7, reward: 'Une pièce offerte' },
    problem:
      'Un pressing en vaut un autre quand rien ne retient le client. La carte lui donne une raison de revenir chez toi.',
    uses: [
      {
        title: 'Un tampon à chaque dépôt',
        text: 'Un scan au comptoir, et le client voit combien il lui reste avant sa pièce offerte.',
      },
      {
        title: 'Ça marche sans réseau',
        text: 'Connexion coupée ? La caisse garde les passages et les envoie au retour du réseau.',
      },
      {
        title: 'Plusieurs boutiques, une carte',
        text: 'Le client cumule dans tous tes magasins. Toi, tu vois les résultats de chacun.',
      },
    ],
    advice: '10 dépôts pour une pièce offerte, avec le code QR collé au comptoir.',
  },
  {
    slug: 'boulangerie',
    name: 'Boulangerie',
    plural: 'les boulangeries et pâtisseries',
    title: ['Ils viennent', 'pour le pain.', 'Chaque jour.'],
    intro:
      'Ta clientèle est la plus régulière du quartier. Récompense-la sans ralentir la file du matin.',
    card: { business: 'Boulangerie Amal', stamps: 10, filled: 8, reward: 'Une pâtisserie offerte' },
    problem:
      'Aux heures de pointe, personne n’a le temps de tamponner du carton ni de chercher un nom.',
    uses: [
      {
        title: 'Un scan, et au suivant',
        text: 'Le client montre sa carte, la caisse la lit. Pas de formulaire, pas de numéro à dicter.',
      },
      {
        title: 'Chaque caisse a son accès',
        text: 'Tu actives un téléphone ou une tablette par un lien, et tu peux le couper à tout moment.',
      },
      {
        title: 'Un passage, pas dix',
        text: 'Deux scans du même client en moins de 10 minutes ne comptent qu’une fois.',
      },
    ],
    advice:
      '10 passages pour une pâtisserie offerte. Évite les petits seuils : ils viennent tous les jours.',
  },
  {
    slug: 'restaurant-snack',
    name: 'Snack et restaurant',
    plural: 'les snacks et restaurants',
    title: ['Le prochain', 'tacos,', 'c’est chez toi.'],
    intro: 'Entre dix adresses dans la même rue, le client va là où il lui manque deux tampons.',
    card: { business: 'Snack Hamza', stamps: 8, filled: 6, reward: 'Un menu offert' },
    problem:
      'Les applis de livraison connaissent tes clients mieux que toi. Au comptoir, reprends la main.',
    uses: [
      {
        title: 'La récompense prête, annoncée',
        text: 'Quand le menu est gagné, le client reçoit un message sur sa carte et la caisse le voit.',
      },
      {
        title: 'Un code pour le retrait',
        text: 'La récompense se remet avec un code à 4 chiffres. Elle ne sert qu’une fois.',
      },
      {
        title: 'Les jours forts en clair',
        text: 'Le tableau de bord montre les passages par jour et la part des clients qui reviennent.',
      },
    ],
    advice: '8 passages pour un menu offert, affiché à côté de la caisse.',
  },
  {
    slug: 'lavage-auto',
    name: 'Lavage auto',
    plural: 'les lavages auto',
    title: ['Voiture propre.', 'Client', 'qui revient.'],
    intro:
      'Après la pluie, tout le monde vient. Le reste du mois, c’est ta carte qui ramène les clients.',
    card: { business: 'Lavage Express', stamps: 5, filled: 3, reward: 'Un lavage offert' },
    problem:
      'Le client se souvient du lavage quand la voiture est sale, pas de ton nom. La carte garde ton nom sous ses yeux.',
    uses: [
      {
        title: 'Scanné au pied de la voiture',
        text: 'N’importe quel téléphone de l’équipe peut servir de caisse. Pas de matériel à acheter.',
      },
      {
        title: 'Une relance quand il tarde',
        text: 'Tu fixes le délai, par exemple 30 jours. La carte rappelle au client de repasser.',
      },
      {
        title: 'Une offre les jours calmes',
        text: 'Un message sur la carte pour remplir le mardi, avec l’accord du client.',
      },
    ],
    advice: '5 lavages pour un offert : les visites sont espacées, le but doit rester proche.',
  },
  {
    slug: 'salle-de-sport',
    name: 'Salle de sport',
    plural: 'les salles de sport',
    title: ['Ils s’inscrivent', 'en janvier.', 'Garde-les en mars.'],
    intro:
      'Un adhérent qui vient est un adhérent qui reste. Récompense la régularité, pas seulement l’inscription.',
    card: { business: 'Atlas Gym', stamps: 12, filled: 9, reward: 'Une séance coach offerte' },
    problem:
      'L’abonnement est payé, la motivation baisse, et le client ne renouvelle pas. L’absence se voit avant le départ.',
    uses: [
      {
        title: 'Des séries et des défis',
        text: 'Trois séances par semaine, un mois sans pause : tu fixes la règle et le bonus.',
      },
      {
        title: 'Des niveaux à franchir',
        text: 'Tes réguliers montent de niveau selon tes règles. Tu le vois dans leur fiche.',
      },
      {
        title: 'Les absents repérés',
        text: 'La relance part toute seule après le nombre de jours que tu as choisi.',
      },
    ],
    advice: '12 séances pour un coaching offert, plus un défi par mois.',
  },
  {
    slug: 'toilettage',
    name: 'Toilettage',
    plural: 'les salons de toilettage',
    title: ['Le chien adore.', 'Le maître', 'revient.'],
    intro:
      'Un toilettage toutes les quelques semaines : assez pour s’attacher, assez long pour oublier. La carte fait le lien.',
    card: { business: 'Toilettage Milo', stamps: 6, filled: 4, reward: 'Un bain offert' },
    problem:
      'Le maître sait qu’il faut revenir, mais il repousse. Un rappel au bon moment suffit souvent.',
    uses: [
      {
        title: 'Le rappel après quelques semaines',
        text: 'Choisis le délai qui convient au poil. La carte prévient le client.',
      },
      {
        title: 'Tes notes, au même endroit',
        text: 'Une habitude, une précaution : l’équipe la note dans la fiche du client.',
      },
      {
        title: 'Un QR sur la porte',
        text: 'Ton affiche est prête à imprimer. Le client la scanne et prend sa carte.',
      },
    ],
    advice: '6 visites pour un bain offert, avec une relance au bout de 45 jours.',
  },
];

export function findTrade(slug: string): Trade | undefined {
  return trades.find((trade) => trade.slug === slug);
}

export function tradePath(trade: Trade): string {
  return `/fideleoo/${trade.slug}`;
}
