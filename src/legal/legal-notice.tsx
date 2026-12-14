import { HOST } from '@/legal/processors'
import type { Publisher } from '@/legal/publisher'
import { EmailLink, Section } from '@/legal/section'

export const LEGAL_NOTICE_DATE = '14 décembre 2026'

const describe = ({ name, status }: Publisher) =>
  status.kind === 'company'
    ? `${name}, ${status.form} au capital de ${status.capital.replaceAll(' ', '\u00a0')}`
    : `${name}, entrepreneur individuel (EI)`

/** Required facts: https://entreprendre.service-public.gouv.fr/vosdroits/F37351 (2026-12-14). */
export function LegalNotice({ publisher }: { publisher: Publisher }) {
  return (
    <>
      <Section title="Éditeur">
        <p>ShowroomFlash est édité par {describe(publisher)}.</p>
        <ul>
          <li>Adresse : {publisher.address}</li>
          <li>Immatriculation : {publisher.registration}</li>
          {publisher.vatNumber && <li>Numéro de TVA : {publisher.vatNumber}</li>}
          <li>
            Email : <EmailLink email={publisher.email} />
          </li>
          <li>Téléphone : {publisher.phone}</li>
        </ul>
      </Section>
      <Section title="Directeur de la publication">
        <p>{publisher.director}</p>
      </Section>
      <Section title="Hébergeur">
        <p>{HOST.address}</p>
        <ul>
          <li>
            Email : <EmailLink email={HOST.email} />
          </li>
          {publisher.hostPhone && <li>Téléphone : {publisher.hostPhone}</li>}
        </ul>
        <p>
          La base de données est fournie par Supabase Pte. Ltd., 65 Chulia Street #38-02/03, OCBC
          Centre, Singapore 049513.
        </p>
      </Section>
      <Section title="Propriété intellectuelle">
        <p>
          L’application, son nom, ses textes et ses éléments graphiques sont protégés. Leur
          reproduction demande l’accord écrit de l’éditeur, sauf exception prévue par la loi. Les
          marques citées appartiennent à leurs propriétaires.
        </p>
      </Section>
    </>
  )
}
