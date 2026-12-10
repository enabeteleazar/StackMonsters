import { useEffect, useRef, useState } from 'react'
import { Flashlight, FlashlightOff, Loader2, ScanLine, X } from 'lucide-react'
import { normaliserCodeBarres } from '../codeBarres'
import { AUCUNE_CAPACITE, demarrerScanner, preparerSon, type Capacites, type Scanner } from '../scanner'

type Props = {
  surCode: (ean: string) => void
  surFermeture: () => void
  surErreur: (message: string) => void
}

export default function Camera({ surCode, surFermeture, surErreur }: Props) {
  const video = useRef<HTMLVideoElement>(null)
  const [indice, setIndice] = useState('Cadre le code-barres')
  const [indisponible, setIndisponible] = useState(false)
  const [saisie, setSaisie] = useState('')
  const codeManuel = normaliserCodeBarres(saisie.trim())
  // Réglages proposés : seulement ceux que la caméra annonce (rien d'affiché sinon, notamment sur iPhone).
  const scanner = useRef<Scanner | null>(null)
  const [capacites, setCapacites] = useState<Capacites>(AUCUNE_CAPACITE)
  const [lampe, setLampe] = useState(false)
  const [zoom, setZoom] = useState<number | null>(null)
  // Appli quittée ou onglet changé : la caméra est libérée (et la lampe éteinte), puis relancée au retour.
  const [visible, setVisible] = useState(() => document.visibilityState !== 'hidden')
  const enErreur = useRef(false)

  useEffect(() => {
    const suivre = () => setVisible(document.visibilityState !== 'hidden')
    const cacher = () => setVisible(false)
    document.addEventListener('visibilitychange', suivre)
    window.addEventListener('pagehide', cacher)
    window.addEventListener('pageshow', suivre)
    return () => {
      document.removeEventListener('visibilitychange', suivre)
      window.removeEventListener('pagehide', cacher)
      window.removeEventListener('pageshow', suivre)
    }
  }, [])

  useEffect(() => {
    // Après une erreur (accès refusé…), on ne relance pas à chaque retour : la saisie manuelle reste proposée.
    if (!visible || enErreur.current) return
    let vivant = true
    setCapacites(AUCUNE_CAPACITE)
    setLampe(false)
    setZoom(null)

    demarrerScanner({
      video: video.current!,
      surEtat: (m) => {
        if (vivant) setIndice(m)
      },
      surCode: (ean) => {
        if (!vivant) return
        surCode(ean)
      },
      surErreur: (m) => {
        if (!vivant) return
        // L'écran reste ouvert : le code peut encore être saisi à la main.
        enErreur.current = true
        surErreur(m)
        setIndice(m)
        setIndisponible(true)
      },
    }).then((s) => {
      if (!vivant) {
        s.arreter()
        return
      }
      scanner.current = s
      setCapacites(s.capacites)
      setZoom(s.capacites.zoom[0] ?? null)
    })

    return () => {
      vivant = false
      scanner.current?.arreter()
      scanner.current = null
    }
    // Dépendances voulues (aucun linter des hooks n'est installé : à relire à la main) : seul [visible] relance la
    // caméra. surCode et surErreur (props) peuvent changer à chaque rendu du parent ; les ajouter couperait et relancerait le flux vidéo.
  }, [visible])

  const basculerLampe = async () => {
    const s = scanner.current
    if (!s) return
    const obtenu = await s.lampe(!lampe)
    if (scanner.current === s) setLampe(obtenu)
  }

  const choisirZoom = async (niveau: number) => {
    const s = scanner.current
    if (!s || niveau === zoom) return
    if ((await s.zoom(niveau)) && scanner.current === s) setZoom(niveau)
  }

  const preparation = indice.startsWith('Préparation')

  return (
    // Tout toucher dans l'écran relance le son si Safari l'a interrompu en ouvrant la caméra (voir preparerSon).
    <div className="camera" onPointerDown={() => preparerSon()}>
      <video ref={video} playsInline muted autoPlay />
      <div className="camera-entete">
        <div className="camera-marque">
          <span className="camera-marque-pastille"><ScanLine size={17} strokeWidth={2.5} /></span>
          <span>STACK<span>MONSTERS</span></span>
        </div>
        <span className="camera-live"><i /> SCAN EN DIRECT</span>
      </div>
      <div className="viseur">
        <div className="camera-intro">
          <span className="camera-surtitre">IDENTIFICATION</span>
          <p className="camera-titre">
            Scanne ta <b>canette.</b>
          </p>
          <p className="camera-consigne">Place le code-barres dans le cadre</p>
        </div>
        <div className="fenetre">
          {/* Coins lumineux du cadre de visée. */}
          <span className="coin coin-hg" />
          <span className="coin coin-hd" />
          <span className="coin coin-bg" />
          <span className="coin coin-bd" />
        </div>
        <div className="etat-scan">
          {preparation ? <Loader2 size={15} className="anim-tourne" /> : <ScanLine size={15} />}
          <p className="indice">{indice}</p>
        </div>
        {(capacites.lampe || capacites.zoom.length > 0) && (
          <div className="camera-reglages">
            {capacites.lampe && (
              <button
                type="button"
                className={`btn-icone camera-lampe${lampe ? ' allumee' : ''}`}
                onClick={basculerLampe}
                aria-pressed={lampe}
                aria-label={lampe ? 'Éteindre la lampe' : 'Allumer la lampe'}
              >
                {lampe ? <Flashlight size={20} /> : <FlashlightOff size={20} />}
              </button>
            )}
            {capacites.zoom.length > 0 && (
              <div className="camera-zoom" role="group" aria-label="Zoom">
                {capacites.zoom.map((niveau) => (
                  <button
                    key={niveau}
                    type="button"
                    className={niveau === zoom ? 'actif' : undefined}
                    aria-pressed={niveau === zoom}
                    onClick={() => choisirZoom(niveau)}
                  >
                    ×{Number.isInteger(niveau) ? niveau : niveau.toFixed(1).replace('.', ',')}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
      <form
        className="camera-manuel"
        onSubmit={(e) => {
          e.preventDefault()
          if (codeManuel) surCode(codeManuel)
        }}
      >
        <span className="camera-manuel-titre">
          {indisponible ? 'Caméra indisponible' : 'Saisie manuelle'}
        </span>
        <div className="camera-manuel-ligne">
          <input
            value={saisie}
            name="code-manuel"
            inputMode="numeric"
            placeholder="Code-barres (8 à 13 chiffres)"
            aria-label="Code saisi à la main"
            onChange={(e) => setSaisie(e.target.value)}
          />
          <button type="submit" disabled={!codeManuel}>
            OK
          </button>
        </div>
      </form>
      <button className="btn-icone fermer" onClick={surFermeture} aria-label="Fermer le scanner">
        <X size={20} />
      </button>
    </div>
  )
}
