import type { Publisher } from '@/legal/publisher'
import { EmailLink, Section } from '@/legal/section'

export const TERMS_DATE = '14 décembre 2026'

/** Covers what the application does today; `sales.tsx` covers the paid offers. A new feature needs a new version. */
export function Terms({ publisher }: { publisher: Publisher }) {
  return (
    <>
      <Section title="1. Objet">
        <p>
          Ces conditions fixent les règles d’utilisation de ShowroomFlash, une application destinée
          aux professionnels de la vente de véhicules. Elle est éditée par {publisher.name},
          «&nbsp;l’éditeur&nbsp;», présenté dans les mentions légales.
        </p>
        <p>
          En créant un compte, vous acceptez ces conditions au nom du garage que vous représentez,
          et vous déclarez en avoir le pouvoir.
        </p>
      </Section>
      <Section title="2. Service">
        <p>
          L’application ouvre progressivement. Elle permet aujourd’hui de créer le compte d’un
          garage et d’y accéder. Les fonctions annoncées comme à venir ne sont pas un engagement de
          date.
        </p>
        <p>
          La création du compte est gratuite. Aucune somme n’est due sans votre accord préalable sur
          un prix et sur les conditions de l’offre concernée.
        </p>
      </Section>
      <Section title="3. Compte">
        <ul>
          <li>Le service est réservé aux professionnels.</li>
          <li>Vous donnez des informations exactes et une adresse email que vous consultez.</li>
          <li>Vous gardez votre mot de passe secret. Le compte est utilisé sous votre contrôle.</li>
          <li>
            Vous prévenez l’éditeur sans attendre si une autre personne accède à votre compte.
          </li>
        </ul>
      </Section>
      <Section title="4. Règles d’utilisation">
        <p>Vous vous engagez à ne pas :</p>
        <ul>
          <li>
            utiliser le service de façon illégale ou trompeuse, ou porter atteinte à un tiers ;
          </li>
          <li>contourner les mesures de sécurité, ou accéder aux données d’un autre garage ;</li>
          <li>surcharger le service, ou en extraire le contenu de façon automatisée.</li>
        </ul>
      </Section>
      <Section title="5. Vos contenus">
        <p>
          Vous gardez vos droits sur les informations que vous enregistrez. Vous autorisez l’éditeur
          à les héberger et à les afficher, uniquement pour vous fournir le service et tant que le
          compte existe. Vous garantissez avoir le droit de les utiliser.
        </p>
      </Section>
      <Section title="6. Disponibilité">
        <p>
          L’éditeur met en œuvre les moyens raisonnables pour assurer l’accès au service et sa
          sécurité, sans garantir une disponibilité continue. Il peut l’interrompre pour une
          maintenance ou une raison de sécurité.
        </p>
      </Section>
      <Section title="7. Responsabilité">
        <p>
          Chaque partie répond des dommages directs et prévisibles causés par ses manquements.
          L’éditeur ne répond pas d’une utilisation contraire à ces conditions, ni d’un événement de
          force majeure.
        </p>
        <p>
          Rien dans ces conditions ne limite une responsabilité que la loi interdit de limiter,
          notamment en cas de faute lourde, de dol ou de dommage corporel.
        </p>
      </Section>
      <Section title="8. Fin du compte">
        <p>
          Vous pouvez demander la suppression de votre compte à tout moment, sans motif, à{' '}
          <EmailLink email={publisher.email} />.
        </p>
        <p>
          En cas de manquement grave, l’éditeur peut suspendre ou fermer un compte. Il vous en
          informe par email, avec le motif, et vous laisse un délai raisonnable pour y remédier,
          sauf urgence de sécurité ou obligation légale.
        </p>
      </Section>
      <Section title="9. Données personnelles">
        <p>
          La politique de confidentialité décrit les données utilisées, leurs destinataires et vos
          droits.
        </p>
      </Section>
      <Section title="10. Modification">
        <p>
          L’éditeur peut modifier ces conditions. Il vous informe par email d’un changement
          important au moins 30 jours avant son application. Si vous le refusez, vous pouvez
          supprimer votre compte avant cette date.
        </p>
      </Section>
      <Section title="11. Droit applicable">
        <p>
          Le droit français s’applique. En cas de désaccord, les parties cherchent d’abord une
          solution amiable. À défaut, les tribunaux français compétents selon la loi sont saisis.
        </p>
      </Section>
    </>
  )
}
