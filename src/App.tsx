import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import './app-vitrine.css'
import { BookOpen, Home, LayoutGrid, MessagesSquare, ScanLine, Settings2 } from 'lucide-react'
import { avecDelai, reessayer } from './delai'
import { api, ErreurAPI, jeton, NonAutorise, renouvelerJeton } from './api'
import AccueilPublic from './components/AccueilPublic'
import Acces from './components/Acces'
import HorsLigne from './components/HorsLigne'
import InvitationInstallation from './components/InvitationInstallation'
import Camera from './components/Camera'
import { preparerSon } from './scanner'
import Collection from './components/Collection'
import Communaute from './components/Communaute'
import ResultatScan from './components/ResultatScan'
import { viderPhotos } from './components/PhotoWiki'
import Settings from './components/Settings'
import SuppressionProgrammee from './components/SuppressionProgrammee'
import Annonce from './components/Annonce'
import PopupEchange from './components/PopupEchange'
import { marquerPopupVue, notificationsAMontrer, popupsVues } from './notificationsVues'
import Verdict from './components/Verdict'
import Wiki from './components/Wiki'
import { inviterAInstaller } from './installation'
import { suivre } from './suivi'
import type { Canette, EtatEchanges } from './types'
import { aLaDemande, Ecran } from './aLaDemande'

// Écrans peu ouverts, chargés à la demande (P-F-04) : hors du bundle initial.
const Confidentialite = aLaDemande(() => import('./components/Confidentialite'))
const Echanges = aLaDemande(() => import('./components/Echanges'))
const Nouveautes = aLaDemande(() => import('./components/Nouveautes'))

type Vue = 'accueil' | 'collec' | 'wiki' | 'reglages' | 'echanges' | 'nouveautes'

/** Relecture des échanges (notifications, messages non lus) tant que l'appli est affichée. */
const RELECTURE_ECHANGES_MS = 60_000
/** Message d'accueil (#34) : au-delà, les autres popups s'affichent sans attendre. */
const DELAI_ACCUEIL_MS = 3000
// 'suppression' : compte en attente de suppression (#3), seul l'écran d'annulation est proposé.
type EtatAcces = 'verification' | 'accueil' | 'connexion' | 'prive' | 'suppression'

export default function App() {
  const [canettes, setCanettes] = useState<Canette[]>([])
  const [emailUtilisateur, setEmailUtilisateur] = useState('')
  const [vue, setVue] = useState<Vue>('accueil')
  // Page Nouveautés : statut d'administrateur connu des réglages (réponse du serveur), pour la rubrique Coulisses.
  const [nouveautesAdmin, setNouveautesAdmin] = useState(false)
  const [camera, setCamera] = useState(false)
  // Ouvrir le scanner se fait toujours d'un toucher : c'est le moment où Safari permet de préparer le bip (#47).
  // Gestionnaires stables (useCallback, P-F-11) : Dashboard et Collection, mémorisées, ne se recalculent pas à
  // chaque rendu de App.
  const ouvrirCamera = useCallback(() => {
    preparerSon()
    setCamera(true)
  }, [])
  const [ean, setEan] = useState<string | null>(null)
  // Un code venu du scanner (ou saisi à la main) ouvre le résultat de scan ; une carte de la collection, la fiche.
  const [depuisScan, setDepuisScan] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const [joignable, setJoignable] = useState(true)
  const [etatAcces, setEtatAcces] = useState<EtatAcces>(() =>
    jeton.lire() ? 'verification' : 'accueil',
  )
  const [modeAcces, setModeAcces] = useState<'inscription' | 'connexion'>('inscription')
  const [refuse, setRefuse] = useState(false)
  // Date de l'effacement définitif d'un compte en attente de suppression (#3), renvoyée par le serveur.
  const [suppressionPrevueLe, setSuppressionPrevueLe] = useState<string | null>(null)
  // Invitation à installer l'appli : une seule fois par appareil, juste après la première connexion.
  const [invitation, setInvitation] = useState(false)
  const [serviceIndisponible, setServiceIndisponible] = useState(false)
  const [visiteur, setVisiteur] = useState(false)
  const [confidentialite, setConfidentialite] = useState(() => window.location.hash === '#confidentialite')

  useEffect(() => {
    const maj = () => setConfidentialite(window.location.hash === '#confidentialite')
    window.addEventListener('hashchange', maj)
    return () => window.removeEventListener('hashchange', maj)
  }, [])

  // Une notification remplace la précédente et repart pour 2,4 s : l'ancien minuteur ne doit pas l'effacer.
  const minuterieToast = useRef<number | undefined>(undefined)
  // Chaque page s'ouvre en haut : sans cela, passer d'une longue page défilée à une page plus courte fait
  // corriger le défilement d'un coup par iOS, et la barre du bas saute.
  useEffect(() => {
    window.scrollTo(0, 0)
  }, [vue])

  const toast = useCallback((m: string) => {
    setMessage(m)
    window.clearTimeout(minuterieToast.current)
    minuterieToast.current = window.setTimeout(() => setMessage(null), 2400)
  }, [])

  // Message affiché sur l'accueil public (m2 : demande de suppression enregistrée), jusqu'à la prochaine connexion.
  const [infoAccueil, setInfoAccueil] = useState<string | null>(null)
  // Retour à l'écran d'accès. « refuse » distingue un jeton rejeté d'un jeton absent.
  const verrouiller = useCallback(() => {
    const sessionExistante = jeton.lire() !== ''
    if (sessionExistante) jeton.effacer()
    viderPhotos()
    setRefuse(sessionExistante)
    setEmailUtilisateur('')
    setSuppressionPrevueLe(null)
    setEtatAcces('accueil')
  }, [])

  // Échanges : notifications et conversations, relues régulièrement pour la pastille de l'en-tête.
  const [echanges, setEchanges] = useState<EtatEchanges | null>(null)
  // Message du propriétaire pas encore vu : porté par la relecture des échanges (à la connexion, au retour au premier
  // plan, chaque minute), et relu dès qu'une notification arrive pendant que l'appli est ouverte (le service worker la
  // prévient) : la popup s'affiche donc aussi à la réception, pas seulement à l'ouverture.
  const [annonce, setAnnonce] = useState<{ id: number; titre: string; texte: string; cree: number } | null>(null)
  // Popups des nouvelles notifications d'échange : la première pas encore vue sur cet appareil.
  const [popupsMontrees, setPopupsMontrees] = useState(0)
  const popupEchange = useMemo(() => {
    if (!echanges || !emailUtilisateur || vue === 'echanges') return null
    const vues = popupsVues(emailUtilisateur)
    return notificationsAMontrer(echanges).find((n) => !vues.has(n.cle)) ?? null
    // Dépendances voulues (aucun linter des hooks n'est installé : à relire à la main) : popupsMontrees n'est pas lu
    // ici, il sert à relire les popups vues (stockage local) après chaque fermeture.
  }, [echanges, emailUtilisateur, vue, popupsMontrees])
  // Sur la page Échanges, les notifications sont sous les yeux : pas de popup pour elles ensuite.
  useEffect(() => {
    if (vue === 'echanges' && echanges && emailUtilisateur) {
      for (const n of notificationsAMontrer(echanges)) marquerPopupVue(emailUtilisateur, n.cle)
    }
  }, [vue, echanges, emailUtilisateur])
  const fermerPopupEchange = () => {
    if (popupEchange) marquerPopupVue(emailUtilisateur, popupEchange.cle)
    setPopupsMontrees((n) => n + 1)
  }
  const [erreurEchanges, setErreurEchanges] = useState(false)
  // Dernière réponse reçue : une relecture identique ne rerend pas toute l'appli (P-F-03).
  const derniersEchanges = useRef('')
  const chargerEchanges = useCallback(async () => {
    try {
      const r = await api.echanges()
      // Message du propriétaire pas encore vu : porté par la même relecture (une requête par minute au lieu de deux).
      const aLire = r.annonce
      if (aLire) setAnnonce((a) => (a?.id === aLire.id ? a : aLire))
      const json = JSON.stringify(r)
      if (json !== derniersEchanges.current) {
        derniersEchanges.current = json
        setEchanges(r)
      }
      setErreurEchanges(false)
    } catch (e) {
      if (e instanceof NonAutorise) verrouiller()
      else setErreurEchanges(true)
    }
  }, [verrouiller])

  const recharger = useCallback(async () => {
    try {
      const liste = await api.liste()
      // Liste identique à celle affichée : même objet gardé, ni l'accueil ni la collection ne se recalculent (P-F-11).
      const json = JSON.stringify(liste)
      setCanettes((actuelle) => (JSON.stringify(actuelle) === json ? actuelle : liste))
      setJoignable(true)
    } catch (e) {
      if (e instanceof NonAutorise) verrouiller()
      else setJoignable(false)
    }
  }, [verrouiller])

  const apresConnexion = useCallback((email: string, prevueLe: string | null = null) => {
    setEmailUtilisateur(email)
    setRefuse(false)
    setServiceIndisponible(false)
    if (prevueLe) {
      // Reconnexion (ou réinscription) pendant le délai de grâce : rien d'autre n'est chargé.
      setSuppressionPrevueLe(prevueLe)
      setEtatAcces('suppression')
      return
    }
    setSuppressionPrevueLe(null)
    setVue('accueil')
    setCamera(false)
    setEan(null)
    setRefuse(false)
    setServiceIndisponible(false)
    setEtatAcces('prive')
    setInvitation(inviterAInstaller())
    void recharger()
  }, [recharger])

  useEffect(() => {
    if (etatAcces !== 'verification') return

    let active = true
    const verifierSession = async () => {
      try {
        const utilisateur = await api.moi()
        if (!active) return
        void renouvelerJeton()
        setEmailUtilisateur(utilisateur.email)
        if (utilisateur.suppression_prevue_le) {
          setSuppressionPrevueLe(utilisateur.suppression_prevue_le)
          setEtatAcces('suppression')
          return
        }
        const collection = await api.liste()
        if (!active) return
        setCanettes(collection)
        setJoignable(true)
        setEtatAcces('prive')
      } catch (e) {
        if (!active) return
        if (e instanceof NonAutorise) {
          verrouiller()
          return
        }

        if (e instanceof TypeError) {
          try {
            const collection = await api.liste()
            if (!active) return
            setCanettes(collection)
            setJoignable(false)
            setEtatAcces('prive')
            return
          } catch (erreurHorsLigne) {
            if (!active) return
            if (erreurHorsLigne instanceof NonAutorise) {
              verrouiller()
              return
            }
          }
        }

        setJoignable(false)
        setServiceIndisponible(true)
        setEtatAcces('accueil')
      }
    }

    void verifierSession()
    return () => {
      active = false
    }
  }, [etatAcces, verrouiller])

  // Application restée ouverte plusieurs jours (PWA) : rotation du jeton à chaque retour au premier plan.
  useEffect(() => {
    if (etatAcces !== 'prive') return
    const auRetour = () => {
      if (document.visibilityState === 'visible') void renouvelerJeton()
    }
    document.addEventListener('visibilitychange', auRetour)
    return () => document.removeEventListener('visibilitychange', auRetour)
  }, [etatAcces])

  // Message d'accueil (#34) : lu une fois à la connexion ; un compte qui l'a déjà vu (ailleurs aussi) ne l'a plus.
  // undefined tant que la réponse n'est pas arrivée : les autres popups (invitation à installer, messages, échanges)
  // attendent, pour ne pas s'afficher puis disparaître sous l'accueil.
  const [accueil, setAccueil] = useState<{ titre: string; texte: string } | null | undefined>(undefined)
  useEffect(() => {
    if (etatAcces !== 'prive') return
    setAccueil(undefined)
    // Au plus 3 s d'attente : sur un réseau lent, on continue sans accueil (il reste « non vu » pour la prochaine fois).
    void avecDelai(api.accueil(), DELAI_ACCUEIL_MS, null).then((r) => setAccueil(r?.accueil ?? null))
  }, [etatAcces])
  useEffect(() => {
    if (etatAcces !== 'prive') return
    const surMessageSW = (e: MessageEvent) => {
      if (e.data?.type === 'notification') void chargerEchanges()
    }
    navigator.serviceWorker?.addEventListener('message', surMessageSW)
    return () => navigator.serviceWorker?.removeEventListener('message', surMessageSW)
  }, [etatAcces, chargerEchanges])

  // Échanges : lus à la connexion, au retour au premier plan, puis chaque minute tant que l'appli est affichée.
  useEffect(() => {
    if (etatAcces !== 'prive') {
      derniersEchanges.current = ''
      setEchanges(null)
      return
    }
    void chargerEchanges()
    const auRetour = () => {
      if (document.visibilityState === 'visible') void chargerEchanges()
    }
    const minuterie = window.setInterval(auRetour, RELECTURE_ECHANGES_MS)
    document.addEventListener('visibilitychange', auRetour)
    return () => {
      window.clearInterval(minuterie)
      document.removeEventListener('visibilitychange', auRetour)
    }
  }, [etatAcces, chargerEchanges])

  const ouvrirAcces = (mode: 'inscription' | 'connexion') => {
    setModeAcces(mode)
    setServiceIndisponible(false)
    setInfoAccueil(null)
    setEtatAcces('connexion')
  }

  const existante = ean ? (canettes.find((c) => c.ean === ean) ?? null) : null

  /** nouvelle : création depuis le formulaire complet (SM-036), jamais une mise à jour d'une ligne existante.
   *  Renvoie le code de la canette déjà possédée quand le serveur refuse la création (409), sinon null. */
  const enregistrer = async (c: Canette, o: { nouvelle?: boolean } = {}): Promise<string | null> => {
    try {
      await api.enregistrer(c, { nouvelle: o.nouvelle })
      if (o.nouvelle) suivre('can_added')
      await recharger()
      toast('Fiche enregistrée')
      setEan(null)
    } catch (e) {
      if (e instanceof NonAutorise) verrouiller()
      else if (o.nouvelle && e instanceof ErreurAPI && e.status === 409) {
        // Liste locale périmée : la canette est arrivée entre-temps (autre appareil…). Rien n'a été écrit.
        const liste = await api.liste().catch(() => null)
        if (liste) setCanettes(liste)
        if (liste?.some((x) => x.ean === c.ean)) return c.ean
        toast(`Enregistrement refusé — ${e.message}`)
      } else toast(`Enregistrement refusé — ${(e as Error).message}`)
    }
    return null
  }

  const supprimer = async (e: string) => {
    try {
      await api.supprimer(e)
      await recharger()
      toast('Retirée de la collection')
      setEan(null)
    } catch (err) {
      if (err instanceof NonAutorise) verrouiller()
      else toast(`Suppression refusée — ${(err as Error).message}`)
    }
  }

  const ouvrirScan = (code: string) => {
    setDepuisScan(true)
    setEan(code)
  }
  const ouvrirFiche = useCallback((code: string) => {
    setDepuisScan(false)
    setEan(code)
  }, [])

  if (confidentialite)
    return (
      <Ecran>
        <Confidentialite />
      </Ecran>
    )

  if (etatAcces === 'verification') {
    return (
      <>
        <header>
          <div className="logo">
            <span className="accueil-public-marque">
              <img src="/images/logo-badge.svg" alt="" />
            </span>
            <div className="logo-marque">
              Stack<em>Monsters</em>
            </div>
          </div>
        </header>
        <main className="attente-session" aria-live="polite">
          Vérification de la session…
        </main>
      </>
    )
  }

  if (visiteur && etatAcces === 'accueil') {
    return (
      <>
        <header>
          <div className="logo">
            <span className="accueil-public-marque"><img src="/images/logo-badge.svg" alt="" /></span>
            <div className="logo-marque">Stack<em>Monsters</em></div>
          </div>
        </header>
        <main className="large">
          {vue === 'accueil' && <Communaute surNonAutorise={() => ouvrirAcces('inscription')} visiteur />}
          {vue === 'collec' && <Collection canettes={[]} surOuvrir={() => ouvrirAcces('inscription')} surNonAutorise={() => ouvrirAcces('inscription')} visiteur />}
          {vue === 'wiki' && <Wiki surNonAutorise={() => ouvrirAcces('inscription')} visiteur />}
        </main>
        <nav className="nav-bas">
          <button aria-current={vue === "accueil"} onClick={() => setVue("accueil")}><Home size={19} />Communauté</button>
          <button aria-current={vue === "collec"} onClick={() => setVue("collec")}><LayoutGrid size={19} />Collection</button>
          <button className="nav-scan" onClick={() => ouvrirAcces('inscription')} aria-label="Scanner une canette">
            <span className="nav-scan-rond"><ScanLine size={22} strokeWidth={2.4} /></span>
          </button>
          <button aria-current={vue === "wiki"} onClick={() => setVue("wiki")}><BookOpen size={19} />Wiki</button>
          <button onClick={() => ouvrirAcces('inscription')}><Settings2 size={19} />Réglages</button>
        </nav>
      </>
    )
  }


  if (etatAcces === 'accueil') {
    return (
      <AccueilPublic
        surInscription={() => ouvrirAcces('inscription')}
        surConnexion={() => ouvrirAcces('connexion')}
        surVisite={() => setVisiteur(true)}
        serviceIndisponible={serviceIndisponible}
        information={infoAccueil}
      />
    )
  }


  if (etatAcces === 'suppression' && suppressionPrevueLe) {
    return (
      <SuppressionProgrammee
        email={emailUtilisateur}
        prevueLe={suppressionPrevueLe}
        surAnnulee={() => {
          apresConnexion(emailUtilisateur)
          toast('Suppression annulée : ton compte est de nouveau actif')
        }}
        surDeconnexion={() => {
          jeton.effacer()
          verrouiller()
        }}
      />
    )
  }

  if (etatAcces === 'connexion') {
    return (
      <Acces
        mode={modeAcces}
        refuse={refuse}
        surValider={apresConnexion}
        surRetour={() => setEtatAcces('accueil')}
      />
    )
  }

  return (
    <>
      <header>
        <div className="logo">
          <span className="accueil-public-marque">
            <img src="/images/logo-badge.svg" alt="" />
          </span>
          <div className="logo-marque">
            Stack<em>Monsters</em>
          </div>
        </div>
        {/* Échanges : notifications et messagerie, avec la pastille des éléments à traiter ou non lus. */}
        <button
          className="entete-echanges"
          aria-current={vue === 'echanges'}
          aria-label={echanges?.non_lus ? `Échanges, ${echanges.non_lus} nouveau${echanges.non_lus > 1 ? 'x' : ''}` : 'Échanges'}
          onClick={() => {
            setVue('echanges')
            void chargerEchanges()
          }}
        >
          <MessagesSquare size={21} />
          {!!echanges?.non_lus && <b>{echanges.non_lus > 9 ? '9+' : echanges.non_lus}</b>}
        </button>
      </header>

      <main className={vue === 'collec' || vue === 'wiki' ? 'large' : ''}>
        <HorsLigne />
        {vue === 'accueil' && <Communaute surNonAutorise={verrouiller} />}
        {vue === 'collec' && <Collection canettes={canettes} surOuvrir={ouvrirFiche} surNonAutorise={verrouiller} />}
        {vue === 'wiki' && <Wiki surNonAutorise={verrouiller} />}
        {vue === 'reglages' && (
          <Settings
            emailUtilisateur={emailUtilisateur}
            joignable={joignable}
            surVerrouiller={verrouiller}
            surSuppressionDemandee={(date) =>
              setInfoAccueil(`Demande enregistrée : ton compte sera supprimé le ${date}. Reconnecte-toi d’ici là pour annuler.`)
            }
            surNouveautes={(admin) => {
              setNouveautesAdmin(admin)
              setVue('nouveautes')
            }}
            nbCanettes={canettes.length}
            surPreferencesChangees={recharger}
            surCollectionVidee={(retirees) => {
              viderPhotos()
              void recharger()
              toast(retirees > 1 ? `Collection vidée : ${retirees} canettes retirées` : 'Collection vidée')
            }}
          />
        )}
        {vue === 'nouveautes' && (
          <Ecran>
            <Nouveautes admin={nouveautesAdmin} surRetour={() => setVue('reglages')} />
          </Ecran>
        )}
        {vue === 'echanges' && (
          <Ecran>
            <Echanges
              etat={echanges}
              erreur={erreurEchanges}
              surRecharger={chargerEchanges}
              surMessage={toast}
              surCollectionChangee={recharger}
              surNonAutorise={verrouiller}
            />
          </Ecran>
        )}

        {!joignable && vue === 'accueil' && (
          <p className="sous" style={{ marginTop: 18 }}>
            Le service ne répond pas. Vérifie ta connexion, puis recharge la page.
          </p>
        )}
      </main>

      <nav className="nav-bas">
        <button aria-current={vue === 'accueil'} onClick={() => setVue('accueil')}>
          <Home size={19} />
          Communauté
        </button>
        <button
          aria-current={vue === 'collec'}
          onClick={() => {
            setVue('collec')
            recharger()
          }}
        >
          <LayoutGrid size={19} />
          Collection
        </button>
        <button className="nav-scan" onClick={ouvrirCamera} aria-label="Scanner une canette">
          <span className="nav-scan-rond">
            <ScanLine size={22} strokeWidth={2.4} />
          </span>
        </button>
        <button aria-current={vue === 'wiki'} onClick={() => setVue('wiki')}>
          <BookOpen size={19} />
          Wiki
        </button>
        <button aria-current={vue === 'reglages' || vue === 'nouveautes'} onClick={() => setVue('reglages')}>
          <Settings2 size={19} />
          Réglages
        </button>
      </nav>

      {/* Message du propriétaire à tous : une fois par compte, à l'ouverture de l'appli. */}
      {/* Nouvelle notification d'échange : une popup à la fois, après le message du propriétaire. */}
      {accueil === null && !annonce && popupEchange && (
        <PopupEchange
          texte={popupEchange.texte}
          surVoir={() => {
            fermerPopupEchange()
            setVue('echanges')
          }}
          surFermeture={fermerPopupEchange}
        />
      )}

      {/* Message d'accueil d'un nouveau compte : avant tout le reste (messages à tous, échanges, installation). */}
      {accueil && (
        <Annonce
          annonce={accueil}
          accueil
          surFermeture={() => {
            // Réseau capricieux : quelques nouveaux essais (D-10). Après le dernier échec, le message reste « non vu »
            // et reviendra à la prochaine ouverture, sans gravité.
            void reessayer(() => api.accueilVu(), { abandonner: (e) => e instanceof NonAutorise }).catch(() => {})
            setAccueil(null)
          }}
        />
      )}

      {accueil === null && annonce && (
        <Annonce
          annonce={annonce}
          surFermeture={() => {
            // Même règle que le message d'accueil (D-10).
            void reessayer(() => api.annonceVue(annonce.id), { abandonner: (e) => e instanceof NonAutorise }).catch(() => {})
            setAnnonce(null)
          }}
        />
      )}

      {camera && (
        <Camera
          surCode={(code) => {
            setCamera(false)
            ouvrirScan(code)
          }}
          surFermeture={() => setCamera(false)}
          surErreur={toast}
        />
      )}

      {ean && depuisScan && (
        <ResultatScan
          key={ean}
          ean={ean}
          existante={existante}
          surCollectionChangee={recharger}
          surFicheComplete={() => setDepuisScan(false)}
          surScanner={() => {
            setEan(null)
            ouvrirCamera()
          }}
          surTermine={(m) => {
            toast(m)
            setEan(null)
          }}
          surFermeture={() => setEan(null)}
          surNonAutorise={verrouiller}
        />
      )}

      {ean && !depuisScan && (
        <Verdict
          key={ean}
          ean={ean}
          existante={existante}
          canettes={canettes}
          surNonAutorise={verrouiller}
          surEnregistrer={enregistrer}
          surOuvrir={ouvrirFiche}
          surSupprimer={supprimer}
          surFermeture={() => setEan(null)}
          surCollectionChangee={recharger}
        />
      )}

      {message && <div className="toast">{message}</div>}
      {invitation && accueil === null && <InvitationInstallation surFermeture={() => setInvitation(false)} />}
    </>
  )
}
