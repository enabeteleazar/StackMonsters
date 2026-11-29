/**
 * Page TEMPORAIRE #51 (test-animations.html) : joue chaque animation de validation avec le vrai son de lecture
 * (preparerSon + retourLecture de src/scanner.ts), comme à la lecture confirmée d'un code-barres. À supprimer avec
 * la page avant fusion.
 */
import '@fontsource/oswald/latin-600.css'
import './styles.css'
import './testAnimations.css'
import { jouerNeon } from './neon'
import { jouerPop } from './pop'
import { jouerEclaboussure } from './eclaboussure'
import { jouerBadge } from './badge'
import { preparerSon, retourLecture } from './scanner'

const PHOTO = '/images/monster-mega-detouree.webp'
const reduit = document.getElementById('reduit') as HTMLInputElement
const photo = document.getElementById('photo') as HTMLInputElement
const etat = document.getElementById('etat')!

// « Réduire les animations » : la page répond comme si le système le demandait (les modules lisent matchMedia).
const matchMediaOrigine = window.matchMedia.bind(window)
window.matchMedia = (requete: string) =>
  reduit.checked && requete.includes('prefers-reduced-motion')
    ? ({ ...matchMediaOrigine(requete), matches: true, media: requete } as MediaQueryList)
    : matchMediaOrigine(requete)

const animations: Record<string, () => HTMLElement | null> = {
  neon: jouerNeon,
  pop: () => jouerPop({ photo: photo.checked ? PHOTO : null }),
  eclaboussure: jouerEclaboussure,
  badge: jouerBadge,
}

// Charge le son dès l'ouverture ; le toucher d'un bouton le déverrouille (Safari).
preparerSon(false)

/** Joue une animation par son nom (aussi utilisé par les captures automatiques : window.jouerAnimation). */
let minuteurLu: ReturnType<typeof setTimeout> | undefined
function jouer(nom: string) {
  const el = animations[nom]?.()
  // Comme dans l'appli : l'animation part du cadre de visée, puis l'écran caméra se ferme.
  document.body.classList.add('ta-lu')
  clearTimeout(minuteurLu)
  minuteurLu = setTimeout(() => document.body.classList.remove('ta-lu'), 1100)
  retourLecture()
  etat.textContent = el ? `${nom} : jouée${reduit.checked ? ' (mouvement réduit)' : ''}` : `${nom} : non jouée`
}
;(window as unknown as { jouerAnimation: typeof jouer }).jouerAnimation = jouer

document.querySelectorAll<HTMLButtonElement>('[data-anim]').forEach((b) => {
  b.addEventListener('click', () => {
    preparerSon()
    jouer(b.dataset.anim!)
  })
})
