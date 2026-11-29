/**
 * PROTOTYPE #51 — animation de validation selon le RÉSULTAT du scan (Pop ou Badge), à comparer au néon.
 *
 * Déroulé réel constaté (src/components/ResultatScan.tsx) : à la lecture confirmée, l'appli n'a que le code ; le
 * résultat n'est connu qu'après le serveur (doublon : +1 enregistré ; nouvelle : recherche dans le Wiki, photo,
 * puis ajout enregistré ; inconnue : code absent du Wiki). L'animation ne doit annoncer que ce qui a eu lieu :
 *
 * 1. lecture confirmée → `amorcer(style)` : seul le son et la vibration partent aussitôt (scanner.ts) ;
 * 2. résultat connu en moins de DELAI_AMORCE (400 ms) → `conclure(cas)` joue directement l'animation du cas ;
 * 3. résultat plus lent → une amorce neutre apparaît à 400 ms (rien d'annoncé : silhouette qui respire, ou coins
 *    resserrés autour d'un anneau qui tourne), puis cède la place à l'animation du cas à l'arrivée du résultat ;
 * 4. échec (hors ligne, Wiki injoignable, +1 refusé), fermeture, ou rien après PLAFOND_AMORCE → `abandonner()` :
 *    l'amorce s'efface, aucune animation de cas n'est jouée.
 *
 * Sans amorce en cours (code saisi à la main, néon choisi, ajout fait plus tard depuis le formulaire), `conclure`
 * ne joue rien : seule une lecture du scanner déclenche l'animation, une seule fois.
 * Tout est décoratif (aria-hidden) : les messages de l'écran de résultat restent la source pour l'accessibilité.
 */
import { jouerAmorceBadge, jouerBadge } from './badge'
import { jouerAmorcePop, jouerPop } from './pop'
import type { Cas, OptionsCas } from './superposition'

export type StyleAnimation = 'pop' | 'badge'

/** Au-delà, une amorce neutre signale que la lecture est prise en compte en attendant le résultat. */
export const DELAI_AMORCE = 400
/** Au-delà, l'attente est abandonnée : l'amorce s'efface, l'écran de résultat prend le relais seul. */
export const PLAFOND_AMORCE = 6000

/** Réglage TEMPORAIRE de Preview (page test-animations.html) : style essayé dans l'appli ; néon sinon. */
export const CLE_STYLE = 'sm-anim-scan-51'

export function styleAnimationScan(): StyleAnimation | null {
  try {
    const v = localStorage.getItem(CLE_STYLE)
    return v === 'pop' || v === 'badge' ? v : null
  } catch {
    return null
  }
}

const joueurs = {
  pop: { amorce: jouerAmorcePop, cas: jouerPop },
  badge: { amorce: jouerAmorceBadge, cas: jouerBadge },
}

type Attente = {
  style: StyleAnimation
  amorce: HTMLElement | null
  delai: ReturnType<typeof setTimeout>
  plafond: ReturnType<typeof setTimeout> | null
}

let attente: Attente | null = null

function terminerAttente() {
  if (!attente) return null
  const a = attente
  attente = null
  clearTimeout(a.delai)
  if (a.plafond) clearTimeout(a.plafond)
  if (a.amorce) joueurs[a.style].amorce.arreter(true)
  return a
}

/** Lecture confirmée : prépare l'animation du résultat (amorce neutre si la réponse dépasse DELAI_AMORCE). */
export function amorcer(style: StyleAnimation) {
  terminerAttente()
  const a: Attente = { style, amorce: null, delai: 0 as unknown as ReturnType<typeof setTimeout>, plafond: null }
  a.delai = setTimeout(() => {
    if (attente !== a) return
    a.amorce = joueurs[style].amorce()
    a.plafond = setTimeout(() => attente === a && abandonner(), PLAFOND_AMORCE - DELAI_AMORCE)
  }, DELAI_AMORCE)
  attente = a
}

/** Une lecture attend-elle son résultat ? */
export const enAttente = () => attente !== null

/**
 * Résultat constaté : joue l'animation du cas, une seule fois par lecture. Sans lecture en attente, ne fait rien.
 * Renvoie l'élément de l'animation jouée (ou null).
 */
export function conclure(cas: Cas, options: Omit<OptionsCas, 'cas' | 'suite'> = {}): HTMLElement | null {
  const a = terminerAttente()
  if (!a) return null
  return joueurs[a.style].cas({ ...options, cas, suite: a.amorce !== null })
}

/** Pas de résultat à célébrer (erreur, hors ligne, fermeture) : l'amorce éventuelle s'efface. */
export function abandonner() {
  terminerAttente()
}
