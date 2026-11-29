/**
 * Socle commun des animations de validation du scan (#51) : pop, éclaboussure et badge, prototypes à comparer avec
 * le néon (src/neon.ts). Même contrat que le néon : un élément posé sur <body> au-dessus de tout, décoratif
 * (aria-hidden, sans pointeur), jamais deux à la fois pour une même animation, retiré de lui-même une fois joué,
 * et sans effet (null) hors navigateur ou en cas d'erreur, pour ne jamais gêner la lecture du code.
 *
 * L'animation se joue dans l'appel « retour » du confirmateur (src/scanner.ts), AVANT que l'écran caméra ne se
 * ferme : le cadre de visée est donc encore à l'écran et sert de point de départ (cadreDeVisee).
 */
import { mouvementReduit } from './neon'

export { mouvementReduit }

/** Interface commune des animations de validation (le néon y répond aussi : jouerNeon). */
export type AnimationValidation = () => HTMLElement | null

/** Rectangle à l'écran, en pixels CSS. */
export type Rect = { x: number; y: number; largeur: number; hauteur: number }

/** Marge avant de retirer l'élément, une fois l'animation finie. */
export const MARGE = 80

const largeurEcran = () => (typeof window !== 'undefined' && window.innerWidth) || 390
const hauteurEcran = () => (typeof window !== 'undefined' && window.innerHeight) || 844

export function rectDe(el: Element | null | undefined): Rect | null {
  try {
    const r = el?.getBoundingClientRect?.()
    if (!r || r.width <= 0 || r.height <= 0) return null
    return { x: r.left, y: r.top, largeur: r.width, hauteur: r.height }
  } catch {
    return null
  }
}

/**
 * Cadre de visée de l'écran caméra (.camera .fenetre), ou, à défaut, sa place habituelle : 78 % de la largeur
 * (360 px au plus), proportions 2:1, centré un peu au-dessus du milieu.
 */
export function cadreDeVisee(): Rect {
  const trouve = typeof document !== 'undefined' ? rectDe(document.querySelector?.('.camera .fenetre')) : null
  if (trouve) return trouve
  const largeur = Math.min(largeurEcran() * 0.78, 360)
  const hauteur = largeur / 2
  return { x: (largeurEcran() - largeur) / 2, y: hauteurEcran() * 0.46 - hauteur / 2, largeur, hauteur }
}

export const centreDe = (r: Rect) => ({ x: r.x + r.largeur / 2, y: r.y + r.hauteur / 2 })

/**
 * Crée le joueur d'une animation : `construire` remplit l'élément racine (déjà classé et masqué aux lecteurs
 * d'écran) et reçoit les options passées au joueur ; la racine reçoit la classe `${classe}-reduit` en mouvement réduit.
 */
export function joueur<O = void>(
  classe: string,
  durees: { normale: number; reduite: number },
  construire: (racine: HTMLElement, reduit: boolean, options?: O) => void,
) {
  let courant: { el: HTMLElement; minuteur: ReturnType<typeof setTimeout> } | null = null

  const retirer = () => {
    if (!courant) return
    clearTimeout(courant.minuteur)
    courant.el.remove()
    courant = null
  }

  return (options?: O): HTMLElement | null => {
    try {
      if (typeof document === 'undefined' || !document.body) return null
      retirer()
      const reduit = mouvementReduit()
      const el = document.createElement('div')
      el.className = reduit ? `${classe} ${classe}-reduit` : classe
      el.setAttribute('aria-hidden', 'true')
      construire(el, reduit, options)
      document.body.appendChild(el)
      courant = { el, minuteur: setTimeout(retirer, (reduit ? durees.reduite : durees.normale) + MARGE) }
      return el
    } catch {
      retirer()
      return null
    }
  }
}

/** Crée un élément avec sa classe, et l'ajoute au parent. */
export function piece<K extends keyof HTMLElementTagNameMap>(parent: Element, balise: K, classe: string) {
  const e = document.createElement(balise)
  e.className = classe
  parent.appendChild(e)
  return e
}

/** Élément SVG (espace de noms requis pour qu'il soit dessiné). */
export function svg(parent: Element, balise: string, attributs: Record<string, string | number>) {
  const e = document.createElementNS('http://www.w3.org/2000/svg', balise)
  for (const [n, v] of Object.entries(attributs)) e.setAttribute(n, String(v))
  parent.appendChild(e)
  return e
}

export const px = (n: number) => `${Math.round(n * 10) / 10}px`
