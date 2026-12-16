/** Host of the application, as https://vercel.com/legal/privacy-notice names it (2026-12-14). */
export const HOST = {
  address: 'Vercel Inc., 440 N Barranca Ave #4133, Covina, CA 91723, États-Unis',
  email: 'privacy@vercel.com',
}

interface Processor {
  name: string
  company: string
  role: string
  data: string
  location: string
  transfer: string
}

/**
 * Services that receive personal data for the publisher. A new service is added here before it
 * receives any. Checked on 2026-12-14 against `vercel.json`, `docs/environments.md` and:
 * - Supabase: https://supabase.com/terms (company), https://supabase.com/legal/dpa (region 6.1,
 *   transfers 12.1);
 * - Vercel: https://vercel.com/legal/dpa.md, https://vercel.com/legal/privacy-notice;
 * - Sentry: https://sentry.io/legal/dpa/,
 *   https://docs.sentry.io/organization/data-storage-location/;
 * - OpenAI (2026-12-15, to confirm with the terms accepted for the account):
 *   https://openai.com/policies/data-processing-addendum/, https://openai.com/policies/row-terms-of-use/;
 * - Photoroom (2026-12-16, to confirm with the terms accepted for the account):
 *   https://www.photoroom.com/legal/privacy (company 1, transfers 5; API images are not used for
 *   training), https://docs.photoroom.com/getting-started/api-reference-openapi (no retention option);
 * - Stripe (2026-12-16, to confirm with the terms accepted for the account):
 *   https://stripe.com/fr/legal/dpa, https://stripe.com/fr/privacy.
 */
export const PROCESSORS: Processor[] = [
  {
    name: 'Supabase',
    company: 'Supabase Pte. Ltd., Singapour',
    role: 'Base de données, comptes et envoi des emails du compte.',
    data: 'Données du compte et du garage. Adresse IP et données techniques de chaque requête, même sans compte.',
    location:
      'Base de données et sauvegardes dans l’Union européenne. Les journaux techniques et le support peuvent être traités ailleurs.',
    transfer: 'Clauses contractuelles types de la Commission européenne.',
  },
  {
    name: 'Vercel',
    company: 'Vercel Inc., États-Unis',
    role: 'Hébergement et diffusion de l’application.',
    data: 'Adresse IP et données techniques de la requête.',
    location: 'États-Unis et serveurs de diffusion dans le monde.',
    transfer:
      'Cadre de protection des données UE–États-Unis et clauses contractuelles types de la Commission européenne.',
  },
  {
    name: 'Sentry',
    company: 'Functional Software, Inc., États-Unis',
    role: 'Détection des erreurs et mesure des temps de chargement.',
    data: 'Rapports techniques, filtrés pour retirer les emails et les identifiants. L’adresse IP sert à la transmission et n’est pas ajoutée au rapport.',
    location: 'Rapports stockés à Francfort, en Allemagne.',
    transfer:
      'Pour un accès depuis les États-Unis : cadre de protection des données UE–États-Unis, ou clauses contractuelles types de la Commission européenne.',
  },
  {
    name: 'OpenAI',
    company: 'OpenAI Ireland Limited, Irlande',
    role: 'Suggestion de la marque et du modèle à partir de la première photo d’un véhicule, rédaction de l’annonce, et détection et vérification du masquage des plaques.',
    data: 'La première photo du véhicule ; quand le masquage est activé, chaque photo du véhicule avec sa plaque avant masquage, puis la photo finale, où la plaque porte le logo ou le nom du garage ; la photo de l’essai sans compte, mise en scène par Photoroom, avec sa plaque avant masquage puis masquée ; pour l’annonce, la marque et le modèle, le carburant et la boîte, les notes, la carrosserie et la couleur. Jamais l’email, l’identifiant du compte, le téléphone ni le prix. Conservés au plus 30 jours pour la détection des abus, jamais utilisés pour l’entraînement.',
    location: 'États-Unis.',
    transfer: 'Clauses contractuelles types de la Commission européenne.',
  },
  {
    name: 'Photoroom',
    company: 'Photoroom SAS, France',
    role: 'Mise en scène des photos d’un véhicule, ou de la photo de l’essai sans compte, dans le décor choisi.',
    data: 'Les photos du véhicule, et la photo de l’essai sans compte ; quand le masquage est activé, la plaque y porte le logo ou le nom du garage. Aucune note ni identifiant du compte. Jamais utilisées pour l’entraînement.',
    location: 'France. Ses prestataires peuvent traiter les photos hors de l’Union européenne.',
    transfer:
      'Garanties appropriées prévues par le RGPD pour les prestataires hors de l’Union européenne.',
  },
  {
    name: 'Stripe',
    company: 'Stripe Payments Europe, Limited, Irlande',
    role: 'Paiement des offres et émission des factures.',
    data: 'Données de facturation : raison sociale, adresse, numéro de TVA et adresse email. Les données de la carte sont saisies chez Stripe : l’éditeur ne les reçoit jamais.',
    location: 'Irlande. Stripe peut traiter les données aux États-Unis.',
    transfer:
      'Cadre de protection des données UE–États-Unis et clauses contractuelles types de la Commission européenne.',
  },
]
