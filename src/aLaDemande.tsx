// Écrans chargés à la demande (P-F-04, 0.7.3) : Confidentialité, Nouveautés et Échanges (l'Administration et les
// Statistiques sont passées dans le Dashboard, SM-038)
// sortent du bundle initial. Le service worker précharge tous les fichiers de /assets (vite.config.ts) : hors ligne,
// ils restent disponibles comme avant.
//
// Seul cas nouveau : une page ouverte avant un déploiement demande un morceau de l'ancien build, que le serveur ne
// sert plus (et que le nouveau service worker a retiré de son cache). La page est alors rechargée une fois, ce qui
// charge la nouvelle version. Si le chargement échoue encore (réseau coupé avant la fin du préchargement), l'écran
// affiche le message existant « Le service ne répond pas… » au lieu d'une page blanche.
import { Component, lazy, Suspense, type ComponentType, type ReactNode } from 'react'
import { ecrire, lire } from './stockage'

const CLE_RECHARGEMENT = 'sm-rechargement-module'
/** Au plus un rechargement automatique par période : jamais de boucle si le morceau manque vraiment. */
const INTERVALLE_RECHARGEMENT_MS = 30_000

/** Charge un écran à la demande, avec un rechargement unique de la page si le morceau du build a disparu. */
export function aLaDemande<P extends object>(charger: () => Promise<{ default: ComponentType<P> }>) {
  return lazy(() =>
    charger().catch((erreur: unknown) => {
      const dernier = Number(lire(CLE_RECHARGEMENT, 'session') ?? 0)
      if (Date.now() - dernier > INTERVALLE_RECHARGEMENT_MS && ecrire(CLE_RECHARGEMENT, String(Date.now()), 'session')) {
        window.location.reload()
        return new Promise<never>(() => {}) // la page se recharge : rien à afficher d'ici là
      }
      throw erreur
    }),
  )
}

class GardeChargement extends Component<{ children: ReactNode }, { echec: boolean }> {
  state = { echec: false }
  static getDerivedStateFromError() {
    return { echec: true }
  }
  render() {
    if (this.state.echec) {
      return (
        <p className="sous" style={{ marginTop: 18 }}>
          Le service ne répond pas. Vérifie ta connexion, puis recharge la page.
        </p>
      )
    }
    return this.props.children
  }
}

/** Enveloppe d'un écran chargé à la demande : rien pendant le chargement (quelques millisecondes depuis le cache). */
export function Ecran({ children }: { children: ReactNode }) {
  return (
    <GardeChargement>
      <Suspense fallback={null}>{children}</Suspense>
    </GardeChargement>
  )
}
