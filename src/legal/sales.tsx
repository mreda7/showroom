import type { Publisher } from '@/legal/publisher'
import { EmailLink, ExternalLink, Section } from '@/legal/section'

export const SALES_DATE = '16 décembre 2026'

/**
 * Date on which the articles of the code of commerce below were last read. A human confirms them
 * against Légifrance before the live payment keys.
 */
const CHECKED = '16 décembre 2026'
const CODE_OF_COMMERCE = 'https://www.legifrance.gouv.fr/codes/texte_lc/LEGITEXT000005634379'

const Source = () => (
  <>
    (source : <ExternalLink href={CODE_OF_COMMERCE}>code de commerce sur Légifrance</ExternalLink>,
    vérifié le {CHECKED})
  </>
)

/**
 * Terms of the paid offers. No price here: the price is the one shown before the payment, read from
 * Stripe. A new offer, or a change in what an offer gives, needs a new version.
 */
export function Sales({ publisher }: { publisher: Publisher }) {
  return (
    <>
      <Section title="1. Objet et acceptation">
        <p>
          Ces conditions s’appliquent aux achats faits dans ShowroomFlash, édité par{' '}
          {publisher.name}, «&nbsp;l’éditeur&nbsp;». Elles complètent les conditions d’utilisation.
          Le service est réservé aux professionnels : vous achetez au nom du garage que vous
          représentez.
        </p>
        <p>
          Vous les acceptez au moment de payer. La version applicable est celle en vigueur à la date
          de l’achat.
        </p>
      </Section>
      <Section title="2. Offres">
        <p>
          Une offre donne un nombre de packs, utilisables pour générer le Pack Véhicule d’un
          véhicule : photos mises en scène et annonce. L’écran des offres indique le contenu de
          chaque offre, et si elle est unique ou renouvelée. Une offre de découverte ne peut être
          achetée qu’une fois par compte.
        </p>
        <p>Le prix applicable est celui affiché avant le paiement.</p>
      </Section>
      <Section title="3. Prix">
        <p>
          Les prix sont affichés en euros, hors taxes et toutes taxes comprises. La TVA applicable
          est calculée au moment du paiement, selon votre pays et votre numéro de TVA.
        </p>
      </Section>
      <Section title="4. Paiement et factures">
        <p>
          Le paiement se fait par carte, au moment de la commande, sur la page de paiement sécurisée
          de Stripe. L’éditeur ne reçoit jamais les données de votre carte.
        </p>
        <p>
          Les factures sont émises par Stripe, au nom de l’éditeur, et envoyées par email. Vous y
          indiquez la raison sociale, l’adresse et, le cas échéant, le numéro de TVA du garage.
        </p>
      </Section>
      <Section title="5. Utilisation des packs">
        <ul>
          <li>
            Les packs achetés à l’unité n’expirent jamais, tant que le compte existe. Les packs d’un
            abonnement expirent à la fin de la période payée.
          </li>
          <li>Un pack couvre un véhicule, avec 6 photos au plus.</li>
          <li>
            Un pack est utilisé quand le Pack Véhicule est généré. Un pack non utilisé n’est pas
            remboursé, et ne peut être ni cédé ni converti en argent.
          </li>
        </ul>
      </Section>
      <Section title="6. Abonnements">
        <p>
          Un abonnement est renouvelé chaque mois, à la même date, tant qu’il n’est pas résilié. Les
          packs de la formule sont ajoutés au compte à chaque paiement, et ne sont pas reportés sur
          la période suivante. Si un paiement échoue, aucun pack n’est ajouté.
        </p>
        <p>
          Vous gérez votre carte, vos factures et la résiliation depuis le portail de paiement de
          Stripe, ouvert depuis votre compte. La résiliation prend effet à la fin de la période en
          cours : la formule et ses packs restent utilisables jusqu’à cette date. Un seul abonnement
          est possible par compte.
        </p>
      </Section>
      <Section title="7. Livraison et rétractation">
        <p>
          Les packs sont ajoutés au compte dès que Stripe confirme le paiement : la livraison est
          immédiate.
        </p>
        <p>
          L’achat est fait entre professionnels. Il n’y a donc pas de droit de rétractation, que la
          loi réserve aux consommateurs.
        </p>
      </Section>
      <Section title="8. Mentions entre professionnels">
        <ul>
          <li>
            Ces conditions sont le socle de la négociation commerciale. Elles précisent les
            conditions de vente, le prix et les conditions de règlement, comme le prévoit l’article
            L441-1 du code de commerce <Source />.
          </li>
          <li>
            Le prix est payable comptant, à la commande. Aucun escompte n’est accordé pour un
            paiement anticipé. En cas de retard de paiement, des pénalités sont dues dès le jour
            suivant la date de règlement, au taux de la Banque centrale européenne à son opération
            de refinancement la plus récente, majoré de 10 points, selon l’article L441-10 du code
            de commerce <Source />.
          </li>
          <li>
            Tout retard de paiement rend aussi due une indemnité forfaitaire pour frais de
            recouvrement de 40 €, fixée par l’article D441-5 du code de commerce <Source />.
          </li>
        </ul>
      </Section>
      <Section title="9. Responsabilité">
        <p>
          La responsabilité de l’éditeur est celle prévue à l’article 7 des conditions d’utilisation
          : chaque partie répond des dommages directs et prévisibles causés par ses manquements,
          sauf faute lourde, dol ou dommage corporel.
        </p>
        <p>
          Pour une question ou une réclamation sur un achat : <EmailLink email={publisher.email} />.
        </p>
      </Section>
      <Section title="10. Droit applicable">
        <p>
          Le droit français s’applique. En cas de désaccord, les parties cherchent d’abord une
          solution amiable. À défaut, les tribunaux français compétents selon la loi sont saisis.
        </p>
      </Section>
    </>
  )
}
