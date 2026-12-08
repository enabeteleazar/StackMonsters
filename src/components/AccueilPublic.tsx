import { ArrowRight, BarChart3, LogIn, ScanLine, Trophy, UserPlus } from 'lucide-react'
import PiedPublic from './PiedPublic'

type Props = {
  surInscription: () => void
  surConnexion: () => void
  serviceIndisponible: boolean
  /** Information à montrer en arrivant (m2 : confirmation de la demande de suppression). */
  information?: string | null
}

/** Page d'accueil des visiteurs sans session : accroche puis inscription. */
export default function AccueilPublic({
  surInscription,
  surConnexion,
  serviceIndisponible,
  information = null,
}: Props) {
  return (
    <div className="accueil-public">
      <header className="accueil-public-entete">
        <div className="logo">
          <span className="accueil-public-marque">
            <img src="/favicon.svg" alt="" />
          </span>
          <div className="logo-marque">
            Stack<em>Monsters</em>
          </div>
        </div>
      </header>

      <main className="accueil-public-contenu">
        <section className="accueil-public-hero accueil-public-hero-seul">
          <div className="accueil-public-texte">
            <h1 className="accueil-public-description">
              Compte, scanne et explore ta collection <b>Monster.</b>
            </h1>
            <span className="accueil-public-trait" aria-hidden="true" />
            <ul className="accueil-public-fonctions">
              <li>
                <ScanLine size={30} strokeWidth={1.8} />
                Scanne tes canettes
              </li>
              <li>
                <BarChart3 size={30} strokeWidth={1.8} />
                Découvre ta collection
              </li>
              <li>
                <Trophy size={30} strokeWidth={1.8} />
                Suis tes statistiques
              </li>
            </ul>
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

        <div className="accueil-public-action">
          <div className="accueil-public-actions">
            <button className="accueil-public-cta" onClick={surInscription}>
              <UserPlus size={23} strokeWidth={1.8} />
              <span className="accueil-public-cta-separateur" aria-hidden="true" />
              Créer un compte
              <ArrowRight size={22} />
            </button>
            <button className="accueil-public-cta accueil-public-cta-secondaire" onClick={surConnexion}>
              <LogIn size={23} strokeWidth={1.8} />
              <span className="accueil-public-cta-separateur" aria-hidden="true" />
              Se connecter
              <ArrowRight size={22} />
            </button>
            <p className="accueil-public-acces-note">Un code par e-mail suffit. Aucun mot de passe.</p>
          </div>
        </div>

      </main>

      <PiedPublic />
    </div>
  )
}
