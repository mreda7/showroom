import { PROCESSORS } from '@/legal/processors'
import type { Publisher } from '@/legal/publisher'
import { EmailLink, ExternalLink, Section } from '@/legal/section'

export const PRIVACY_DATE = '17 décembre 2026'

/**
 * Describes what the application does today: change it in the same pull request as a new use of
 * personal data. Longest retention of each service, checked on 2026-12-14:
 * https://supabase.com/docs/guides/platform/backups,
 * https://supabase.com/docs/guides/telemetry/logs, https://vercel.com/docs/logs/runtime and
 * https://docs.sentry.io/security-legal-pii/security/data-retention-periods/. Accounting records
 * and their supporting documents, invoices included: 10 years, article L123-22 of the code of
 * commerce (2026-12-16).
 */
export function Privacy({ publisher }: { publisher: Publisher }) {
  return (
    <>
      <Section title="Responsable du traitement">
        <p>
          {publisher.name}, {publisher.address}, décide de l’utilisation de vos données dans
          ShowroomFlash. Pour toute question : <EmailLink email={publisher.email} />.
        </p>
      </Section>
      <Section title="Données utilisées">
        <ul>
          <li>
            Compte : adresse email, mot de passe (conservé sous forme chiffrée irréversible), dates
            de création et de connexion.
          </li>
          <li>Garage : nom du garage.</li>
          <li>
            Origine de votre inscription : la source, le support et la campagne indiqués dans
            l’adresse qui vous a amené (paramètres utm), enregistrés avec le compte.
          </li>
          <li>
            Étapes de votre utilisation : essai, inscription, premier pack gratuit, début de
            paiement et paiement, avec leur date.
          </li>
          <li>
            Crédits : historique des crédits reçus et utilisés, dont le crédit d’essai gratuit.
          </li>
          <li>
            Facturation, si vous achetez une offre : raison sociale, adresse, numéro de TVA et
            adresse email du garage, saisis sur la page de paiement de Stripe. L’application ne
            garde que les identifiants Stripe du client et de l’achat.
          </li>
          <li>
            Connexion avec Google, si vous la choisissez : adresse email, nom, photo de profil et
            identifiant Google, transmis par Google.
          </li>
          <li>
            Données techniques, même sans compte : adresse IP, navigateur, date et page demandée.
            L’adresse IP et le navigateur sont aussi liés à chaque session ouverte.
          </li>
          <li>
            Essai sans compte : la photo envoyée et le décor choisi, traités par Photoroom puis
            OpenAI pour créer l’aperçu ; l’aperçu avec filigrane ; une empreinte de votre adresse
            IP, calculée avec une clé secrète, sans l’adresse elle-même.
          </li>
          <li>
            Rapports d’erreur et temps de chargement, filtrés pour retirer les emails, les
            identifiants et les paramètres des adresses.
          </li>
        </ul>
        <p>
          L’adresse email et un mot de passe, ou un compte Google, sont nécessaires pour créer un
          compte, comme le nom du garage. Sans eux, le service ne peut pas être fourni.
        </p>
      </Section>
      <Section title="Pourquoi, et sur quelle base">
        <ul>
          <li>
            Créer votre compte, vous connecter et vous envoyer les emails du compte : exécution du
            contrat, c’est-à-dire des conditions d’utilisation.
          </li>
          <li>
            Protéger le service contre les abus, dont les adresses email jetables et un second essai
            gratuit avec la même adresse : intérêt légitime à assurer la sécurité.
          </li>
          <li>
            Créer l’aperçu de l’essai sans compte, et le limiter à un essai gratuit par connexion
            pour empêcher les abus : intérêt légitime à présenter le service et à assurer sa
            sécurité.
          </li>
          <li>
            Corriger les erreurs et mesurer les temps de chargement : intérêt légitime à fournir un
            service fiable.
          </li>
          <li>
            Encaisser le paiement d’une offre : exécution du contrat, c’est-à-dire des conditions de
            vente. Émettre la facturation et la conserver : obligation légale.
          </li>
          <li>
            Mesurer quelles campagnes amènent des inscriptions, sans traceur publicitaire : intérêt
            légitime.
          </li>
          <li>Répondre à vos demandes sur vos droits : obligation légale.</li>
        </ul>
        <p>
          Vos données ne sont ni vendues, ni utilisées pour de la publicité. Aucune décision
          produisant un effet juridique n’est prise de façon entièrement automatisée.
        </p>
      </Section>
      <Section title="Sous-traitants et localisation">
        <p>
          L’éditeur accède aux données dont il a besoin pour gérer le service. Ces sociétés les
          traitent pour son compte :
        </p>
        <ul aria-label="Sous-traitants" className="space-y-3">
          {PROCESSORS.map(({ name, company, role, data, location, transfer }) => (
            <li key={name} className="space-y-1 rounded-xl border bg-raised p-4">
              <h3 className="text-base">{name}</h3>
              <p>{company}</p>
              <p>Rôle : {role}</p>
              <p>Données : {data}</p>
              <p>Localisation : {location}</p>
              <p>Transfert hors de l’Union européenne : {transfer}</p>
            </li>
          ))}
        </ul>
        <p>
          Si vous choisissez la connexion avec Google, Google Ireland Limited (Gordon House, Barrow
          Street, Dublin 4, Irlande) traite aussi vos données, sous sa propre responsabilité et
          selon{' '}
          <ExternalLink href="https://policies.google.com/privacy?hl=fr">
            ses règles de confidentialité
          </ExternalLink>
          .
        </p>
        <p>
          Vous pouvez demander une copie des garanties de transfert à{' '}
          <EmailLink email={publisher.email} />.
        </p>
      </Section>
      <Section title="Durée de conservation">
        <ul>
          <li>
            Compte et garage : tant que le compte existe, puis suppression dans le mois qui suit
            votre demande.
          </li>
          <li>Origine de l’inscription : avec le compte.</li>
          <li>Étapes d’utilisation : 13 mois ; le lien avec le compte disparaît avec lui.</li>
          <li>
            Historique des crédits : tant que le compte existe ; après sa suppression, conservé sans
            lien avec le compte jusqu’à 10 ans après chaque opération, comme pièce comptable.
          </li>
          <li>
            Données de facturation et factures : 10 ans après la fin de l’exercice de l’achat, même
            après la suppression du compte, durée de conservation des pièces comptables fixée par
            l’article L123-22 du code de commerce.
          </li>
          <li>
            Empreinte de l’adresse email qui a reçu l’essai gratuit, sans l’adresse elle-même : 3
            ans, même après la suppression du compte, pour empêcher un second essai gratuit.
          </li>
          <li>Empreinte de l’adresse IP de l’essai sans compte : 24 heures, puis suppression.</li>
          <li>
            Campagne de l’adresse de l’essai sans compte : conservée avec l’essai 24 heures, puis
            suppression ; seule l’étape « essai » la garde, sans lien avec un compte.
          </li>
          <li>
            Photo et aperçu de l’essai sans compte : la photo n’est pas conservée après la création
            de l’aperçu, et l’aperçu est supprimé au bout de 24 heures. Leur conservation chez
            OpenAI et Photoroom est indiquée dans la liste des sous-traitants.
          </li>
          <li>
            Sauvegardes de la base de données : 30 jours au plus. Une donnée supprimée disparaît
            donc des sauvegardes 30 jours plus tard au plus.
          </li>
          <li>
            Adresse IP et navigateur d’une session : avec la session, et au plus tard avec le
            compte.
          </li>
          <li>Journaux techniques de la base de données et des comptes : 90 jours au plus.</li>
          <li>Journaux d’exécution de l’hébergeur : 30 jours au plus.</li>
          <li>Rapports d’erreur : 90 jours au plus.</li>
          <li>Temps de chargement : 90 jours, puis un échantillon pendant 13 mois au plus.</li>
        </ul>
      </Section>
      <Section title="Stockage sur votre appareil">
        <p>
          L’application n’utilise ni cookie publicitaire, ni mesure d’audience. Elle enregistre
          seulement, dans votre navigateur, ce qui est nécessaire à son fonctionnement : votre
          session, jusqu’à la déconnexion, l’état d’une connexion ou d’un changement de mot de passe
          en cours, la position de défilement des pages, jusqu’à la fermeture de l’onglet, et les
          fichiers de l’application pour l’ouvrir sans réseau. Ce stockage ne demande pas de
          consentement. Les campagnes sont mesurées seulement à partir des paramètres de l’adresse,
          sans rien enregistrer sur votre appareil.
        </p>
      </Section>
      <Section title="Vos droits">
        <p>
          Vous pouvez demander l’accès à vos données, leur rectification, leur effacement, la
          limitation de leur traitement et leur portabilité. Vous pouvez vous opposer aux
          traitements fondés sur l’intérêt légitime, et donner des directives sur vos données après
          votre décès.
        </p>
        <p>
          Écrivez à <EmailLink email={publisher.email} />. La réponse arrive dans un délai d’un
          mois, que la loi permet de prolonger pour une demande complexe.
        </p>
        <p>
          Vous pouvez aussi adresser une plainte à la CNIL :{' '}
          <ExternalLink href="https://www.cnil.fr/fr/plaintes">cnil.fr/fr/plaintes</ExternalLink>.
        </p>
      </Section>
      <Section title="Modification">
        <p>
          Cette politique change avec le service. La date de la version figure en haut de la page,
          et un changement important est annoncé par email.
        </p>
      </Section>
    </>
  )
}
