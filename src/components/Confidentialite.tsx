import { ArrowLeft, ShieldCheck } from 'lucide-react'
import informations from '../data/informations-legales.json'

type Item = { label?: string; text: string }
type Section = {
  title: string
  paragraphs?: string[]
  items?: Item[]
  after?: string[]
  links?: { label: string; url: string; prefix: string }[]
}

const email = informations.site.contactEmail

function Texte({ value }: { value: string }) {
  const texte = value.replaceAll('{{responsable}}', informations.legalNotice.publisher.name)
  const parts = texte.split(email)
  return <>{parts.map((part, index) => <span key={index}>{part}{index < parts.length - 1 && <a href={`mailto:${email}`}>{email}</a>}</span>)}</>
}

function Bloc({ section }: { section: Section }) {
  return (
    <section className="confid-bloc">
      <h2 className="confid-bloc-titre">{section.title}</h2>
      <div className="confid-texte">
        {section.paragraphs?.map((paragraph, index) => <p key={index}><Texte value={paragraph} /></p>)}
        {section.items && <ul>{section.items.map((item, index) => (
          <li key={index}>{item.label && <><b>{item.label}</b> — </>}<Texte value={item.text} /></li>
        ))}</ul>}
        {section.after?.map((paragraph, index) => <p key={index}><Texte value={paragraph} /></p>)}
        {section.links?.map((link) => <p key={link.url}>{link.prefix}<a href={link.url} target="_blank" rel="noreferrer">{link.label}</a>.</p>)}
      </div>
    </section>
  )
}

/** Politique de confidentialité et mentions légales alimentées par informations-legales.json. */
export default function Confidentialite({ integrated = false, onRetour }: { integrated?: boolean; onRetour?: () => void }) {
  const { legalNotice, privacy } = informations
  const adresseEditeur = legalNotice.publisher.postalAddress.trim()

  return (
    <div className="confid">
      {!integrated && <header className="confid-header">
        <a className="confid-brand" href="/" aria-label="StackMonsters, accueil">
          <img src="/images/logo-badge.svg" alt="" />
          <span>STACK<em>MONSTERS</em></span>
        </a>
        <span className="confid-header-label"><ShieldCheck size={15} /> INFORMATIONS &amp; TRANSPARENCE</span>
      </header>}
      <div className="confid-main">
        <div className="confid-shell">
          <section className="confid-hero">
            <span className="confid-eyebrow"><ShieldCheck size={15} /> TES DONNÉES, TES DROITS</span>
            <h1>Confidentialité <em>&amp; mentions légales.</em></h1>
            <p>Comprendre quelles informations sont utilisées, pourquoi elles le sont et comment tu gardes le contrôle.</p>
            <span className="confid-updated">Dernière mise à jour : {privacy.lastUpdated}</span>
          </section>
          <div className="confid-sections">
            {privacy.sections.map((section) => (
              <Bloc key={section.title} section={section} />
            ))}
            <section className="confid-bloc">
              <h2 className="confid-bloc-titre">Informations de l’éditeur</h2>
              <div className="confid-texte">
                <ul>
                  <li><b>Éditeur et directeur de la publication</b> — {legalNotice.publisher.name}, {legalNotice.publisher.capacity} — directeur de la publication : {legalNotice.publisher.publicationDirector}.</li>
                  <li><b>Adresse postale de l’éditeur</b> — {adresseEditeur || 'À renseigner par l’éditeur.'}</li>
                  <li><b>Contact</b> — <a href={`mailto:${legalNotice.publisher.email}`}>{legalNotice.publisher.email}</a>.</li>
                  <li><b>Hébergeur</b> — {legalNotice.hosting.name}, {legalNotice.hosting.postalAddress}.</li>
                </ul>
                <p>{legalNotice.independence}</p>
              </div>
            </section>
          </div>
          <div className="confid-retour">
            <button className="confid-back" onClick={() => onRetour ? onRetour() : (window.location.hash = '')}>
              <ArrowLeft size={18} /> {integrated ? 'Retour au site vitrine' : 'Retour à l’application'}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
