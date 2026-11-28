import { useState } from 'react'
import { Lock, RotateCcw, Trash2 } from 'lucide-react'
import { api, NonAutorise } from '../api'
import { CONTACT } from '../config'
import { dateSuppression } from '../suppression'

type Props = {
  email: string
  /** Date de l'effacement définitif, renvoyée par le serveur (ISO 8601). */
  prevueLe: string
  /** Suppression annulée : le compte redevient actif. */
  surAnnulee: () => void
  /** « Me déconnecter », ou session refusée. */
  surDeconnexion: () => void
}

/**
 * Compte en attente de suppression (#3) : seul écran disponible après une reconnexion pendant le délai de grâce.
 * Le serveur refuse toute autre action (403) ; rien de la collection n'est chargé.
 */
export default function SuppressionProgrammee({ email, prevueLe, surAnnulee, surDeconnexion }: Props) {
  const [occupe, setOccupe] = useState(false)
  const [erreur, setErreur] = useState<string | null>(null)

  const annuler = async () => {
    if (occupe) return
    setOccupe(true)
    setErreur(null)
    try {
      await api.annulerSuppression()
      surAnnulee()
    } catch (e) {
      if (e instanceof NonAutorise) surDeconnexion()
      else setErreur('Annulation impossible, réessaie avec le réseau. La suppression reste programmée.')
    } finally {
      setOccupe(false)
    }
  }

  const deconnecter = () => {
    void api.deconnexion().catch(() => {})
    surDeconnexion()
  }

  return (
    <div className="connexion">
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

      <main className="connexion-contenu" aria-labelledby="titre-suppression-programmee">
        <h1 className="connexion-titre" id="titre-suppression-programmee">
          <Trash2 size={26} aria-hidden="true" /> Ton compte sera supprimé le <b>{dateSuppression(prevueLe)}</b>
        </h1>
        <span className="accueil-public-trait" aria-hidden="true" />

        <div className="connexion-carte">
          <p className="connexion-info">
            Tu as demandé la suppression du compte <b>{email}</b>. D’ici là, il est désactivé : les autres membres ne
            voient plus ta collection, tes doubles ni tes recherches. À cette date, ton compte, ta collection, tes
            échanges et tes messages seront effacés définitivement.
          </p>
          <p className="connexion-info">
            Tu as changé d’avis ? Annule la suppression : tu retrouves ton compte et ta collection tels quels (les
            échanges en cours au moment de ta demande restent annulés).
          </p>
          {erreur && (
            <p className="connexion-info connexion-info-alerte" role="alert">
              {erreur}
            </p>
          )}
          <button className="accueil-public-cta connexion-cta" disabled={occupe} onClick={() => void annuler()}>
            <RotateCcw size={22} strokeWidth={1.8} />
            <span className="accueil-public-cta-separateur" aria-hidden="true" />
            {occupe ? 'Patiente…' : 'Annuler la suppression'}
          </button>
          <button className="connexion-lien" disabled={occupe} onClick={deconnecter}>
            <Lock size={16} /> Me déconnecter
          </button>
        </div>

        <p className="connexion-info">
          Une question ? Écris à <a href={`mailto:${CONTACT}`}>{CONTACT}</a>.
        </p>
      </main>
    </div>
  )
}
