/**
 * Page TEMPORAIRE #51 (test-animations.html) : joue Pop et Badge selon le résultat du scan (A nouvelle, B doublon,
 * C inconnue), avec le vrai son de lecture (preparerSon + retourLecture de src/scanner.ts) et le même enchaînement
 * que l'appli (src/animationResultat.ts) : amorcer à la lecture, conclure quand le résultat est connu. Le néon reste
 * jouable pour comparer. À supprimer avec la page avant fusion.
 */
import '@fontsource/oswald/latin-600.css'
import './styles.css'
import './testAnimations.css'
import { jouerNeon } from './neon'
import { abandonner, amorcer, CLE_STYLE, conclure, type StyleAnimation } from './animationResultat'
import type { Cas } from './superposition'
import { preparerSon, retourLecture } from './scanner'

/** Photo de démonstration : visuel de canette du dépôt (public/images), aucune donnée d'utilisateur. */
const PHOTO = '/images/monster-mega-detouree.webp'
/** Réponse simulée : immédiate (sous le seuil de l'amorce), ou lente pour montrer l'amorce d'attente. */
const REPONSE_RAPIDE = 150
const REPONSE_LENTE = 1200

const reduit = document.getElementById('reduit') as HTMLInputElement
const lent = document.getElementById('lent') as HTMLInputElement
const appli = document.getElementById('appli') as HTMLSelectElement
const resultatInconnue = document.getElementById('resultat-inconnue') as HTMLElement
const etat = document.getElementById('etat')!

// « Réduire les animations » : la page répond comme si le système le demandait (les modules lisent matchMedia).
const matchMediaOrigine = window.matchMedia.bind(window)
window.matchMedia = (requete: string) =>
  reduit.checked && requete.includes('prefers-reduced-motion')
    ? ({ ...matchMediaOrigine(requete), matches: true, media: requete } as MediaQueryList)
    : matchMediaOrigine(requete)

// Réglage temporaire de Preview : le style choisi ici est celui que l'appli joue au scan, sur cet appareil.
try {
  appli.value = localStorage.getItem(CLE_STYLE) ?? ''
} catch {
  /* stockage bloqué : l'appli reste au néon */
}
appli.addEventListener('change', () => {
  try {
    if (appli.value) localStorage.setItem(CLE_STYLE, appli.value)
    else localStorage.removeItem(CLE_STYLE)
    etat.textContent = appli.value ? `Appli : ${appli.value} selon le résultat du scan.` : 'Appli : néon (actuel).'
  } catch {
    etat.textContent = 'Stockage bloqué : l’appli reste au néon.'
  }
})

// Charge le son dès l'ouverture ; le toucher d'un bouton le déverrouille (Safari).
preparerSon(false)

let minuteurLu: ReturnType<typeof setTimeout> | undefined
let minuteurReponse: ReturnType<typeof setTimeout> | undefined

/** Comme dans l'appli : à la lecture, l'écran caméra se ferme (le cadre de visée disparaît). */
function lecture() {
  document.body.classList.add('ta-lu')
  clearTimeout(minuteurLu)
  minuteurLu = setTimeout(() => {
    document.body.classList.remove('ta-lu')
    resultatInconnue.hidden = true
  }, 2400)
  retourLecture()
}

/** Joue une lecture suivie du résultat `cas` (aussi utilisé par les captures automatiques : window.jouerCas). */
function jouerCas(style: StyleAnimation, cas: Cas, delai = lent.checked ? REPONSE_LENTE : REPONSE_RAPIDE) {
  clearTimeout(minuteurReponse)
  abandonner()
  resultatInconnue.hidden = true
  lecture()
  amorcer(style)
  etat.textContent = `${style} ${cas} : lecture…`
  minuteurReponse = setTimeout(() => {
    if (cas === 'inconnue') resultatInconnue.hidden = false
    const el = conclure(cas, {
      photo: cas === 'inconnue' ? null : PHOTO,
      total: cas === 'doublon' ? 2 : null,
      invitation: cas === 'inconnue' ? resultatInconnue.querySelector('button') : null,
    })
    etat.textContent = el
      ? `${style} ${cas} : jouée après ${delai} ms${reduit.checked ? ' (mouvement réduit)' : ''}`
      : `${style} ${cas} : non jouée`
  }, delai)
}

function jouerNeonSeul() {
  clearTimeout(minuteurReponse)
  abandonner()
  resultatInconnue.hidden = true
  const el = jouerNeon()
  lecture()
  etat.textContent = el ? `néon : joué${reduit.checked ? ' (mouvement réduit)' : ''}` : 'néon : non joué'
}

Object.assign(window, { jouerCas, jouerNeonSeul })

document.querySelectorAll<HTMLButtonElement>('[data-style]').forEach((b) => {
  b.addEventListener('click', () => {
    preparerSon()
    jouerCas(b.dataset.style as StyleAnimation, b.dataset.cas as Cas)
  })
})
document.querySelector<HTMLButtonElement>('[data-anim="neon"]')?.addEventListener('click', () => {
  preparerSon()
  jouerNeonSeul()
})
