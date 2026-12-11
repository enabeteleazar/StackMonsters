import { useEffect, useRef, useState } from 'react'
import { Bell, Megaphone, PartyPopper } from 'lucide-react'
import { activerNotifications, notificationsActives, notificationsPossibles } from '../notifications'

type Props = {
  annonce: { titre: string; texte: string }
  /** Message d'accueil des nouveaux comptes (#34) : même popup, titre et icône d'accueil. */
  accueil?: boolean
  surFermeture: () => void
}

/** Popup du message du propriétaire à tous, affichée une fois par compte à l'ouverture de l'appli. */
export default function Annonce({ annonce, accueil = false, surFermeture }: Props) {
  // Proposer les notifications sur un appareil qui peut les recevoir et ne les a pas encore activées. Jamais dans
  // l'accueil (m4) : « les prochains » n'y a pas de sens, et le bouton allongeait la popup sur petit écran.
  const [proposer, setProposer] = useState(false)
  useEffect(() => {
    if (!accueil && notificationsPossibles() && Notification.permission === 'default') {
      notificationsActives().then((a) => setProposer(!a)).catch(() => {})
    }
  }, [accueil])
  // Une seule fermeture : un double appui n'envoie pas deux fois « vu » au serveur (B2).
  const fermee = useRef(false)
  const fermer = () => {
    if (fermee.current) return
    fermee.current = true
    surFermeture()
  }

  // B2 : la popup tient dans la hauteur visible (100dvh) ; seul le corps défile, les boutons restent en bas.
  return (
    <div className="filtres-fond annonce-fond">
      <section className="annonce" role="dialog" aria-modal="true" aria-labelledby="annonce-titre">
        <div className="annonce-corps" tabIndex={0}>
          <span className="annonce-icone" aria-hidden="true">
            {accueil ? <PartyPopper size={26} /> : <Megaphone size={26} />}
          </span>
          <h2 id="annonce-titre">{annonce.titre || (accueil ? 'Bienvenue sur StackMonsters' : 'Message de StackMonsters')}</h2>
          <p className="annonce-texte">{annonce.texte}</p>
        </div>
        <div className="annonce-actions">
          {proposer && (
            <button
              className="btn btn-fantome"
              onClick={() => {
                void activerNotifications().finally(fermer)
              }}
            >
              <Bell size={17} /> Recevoir les prochains en notification
            </button>
          )}
          <button className="btn btn-primaire" onClick={fermer}>
            OK
          </button>
        </div>
      </section>
    </div>
  )
}
