import { ArrowRight, LogIn, UserPlus } from 'lucide-react'
import PiedPublic from './PiedPublic'

type Props = {
  surInscription: () => void
  surConnexion: () => void
  surVisite: () => void
  serviceIndisponible: boolean
  /** Information à montrer en arrivant (m2 : confirmation de la demande de suppression). */
  information?: string | null
}

/** Page d'accueil des visiteurs sans session : accroche puis inscription. */
export default function AccueilPublic({
  surInscription,
  surConnexion,
  surVisite,
  serviceIndisponible,
  information = null,
}: Props) {
  return (
    <div className="accueil-public app-public">
      <header className="accueil-public-entete app-public-header">
        <a className="sv-brand app-brand" href="/" aria-label="StackMonsters, accueil">
          <img className="sv-brand-logo" src="/images/logo-badge.svg" alt="" />
          <span>STACK<em>MONSTERS</em></span>
        </a>
        <span className="app-header-label">TON ESPACE COLLECTIONNEUR</span>
      </header>

      <main className="accueil-public-contenu app-public-content">
        <section className="accueil-public-hero accueil-public-hero-seul app-public-hero">
          <div className="accueil-public-texte app-public-copy">
            <span className="sv-eyebrow"><span /> L’UNIVERS DES COLLECTIONNEURS DE CANETTES</span>
            <h1 className="accueil-public-description app-public-title">
              Ta passion mérite<br />une <b>collection</b><br />à sa hauteur.
            </h1>
            <p className="app-public-intro">Découvre, collectionne et retrouve toutes tes canettes au même endroit. StackMonsters t’accompagne, une canette après l’autre.</p>
            <div className="accueil-public-trait" aria-hidden="true" />
          </div>
        </section>

        {information && (
          <p className="accueil-public-info" role="status">
            {information}
          </p>
        )}

        {serviceIndisponible && (
          <p className="accueil-public-alerte" role="status">
            Le service est momentanément indisponible. Réessaie dans un instant.
          </p>
        )}

        <div className="accueil-public-action app-public-action">
          <div className="accueil-public-actions">
            {!serviceIndisponible && (
              <>
                <button className="accueil-public-cta app-public-primary" onClick={surInscription}>
                  <UserPlus size={23} strokeWidth={1.8} />
                  <span className="accueil-public-cta-separateur" aria-hidden="true" />
                  Créer un compte
                  <ArrowRight size={22} />
                </button>
                <button className="accueil-public-cta accueil-public-cta-secondaire app-public-secondary" onClick={surConnexion}>
                  <LogIn size={23} strokeWidth={1.8} />
                  <span className="accueil-public-cta-separateur" aria-hidden="true" />
                  Se connecter
                  <ArrowRight size={22} />
                </button>
              </>
            )}
            <button className="accueil-public-cta accueil-public-cta-secondaire app-public-secondary" onClick={surVisite}>
              <span className="accueil-public-cta-separateur" aria-hidden="true" />
              Continuer en visiteur
              <ArrowRight size={22} />
            </button>
            <p className="accueil-public-acces-note app-public-note">
              {serviceIndisponible
                ? 'La visite reste accessible pendant cette interruption.'
                : 'Découvre StackMonsters sans créer de compte.'}
            </p>
          </div>
        </div>

      </main>

      <PiedPublic />
    </div>
  )
}
