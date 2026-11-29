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

/** Durées d'une animation (ms) : jouée normalement, et en mouvement réduit. */
export type Durees = { normale: number; reduite: number }

/** Joueur d'animation : le jouer renvoie l'élément posé (ou null) ; `arreter` le retire, en fondu bref si demandé. */
export type Joueur<O> = ((options?: O) => HTMLElement | null) & { arreter: (fondu?: boolean) => void }

/** Durée du fondu de sortie quand une animation est arrêtée avant sa fin (amorce remplacée par le résultat). */
export const DUREE_SORTIE = 160

/**
 * Crée le joueur d'une animation : `construire` remplit l'élément racine (déjà classé et masqué aux lecteurs
 * d'écran) et reçoit les options passées au joueur ; la racine reçoit la classe `${classe}-reduit` en mouvement réduit.
 * Les durées peuvent dépendre des options (cas du résultat de scan, #51).
 */
export function joueur<O = void>(
  classe: string,
  durees: Durees | ((options?: O) => Durees),
  construire: (racine: HTMLElement, reduit: boolean, options?: O) => void,
): Joueur<O> {
  let courant: { el: HTMLElement; minuteur: ReturnType<typeof setTimeout> } | null = null

  const retirer = () => {
    if (!courant) return
    clearTimeout(courant.minuteur)
    courant.el.remove()
    courant = null
  }

  const jouer = (options?: O): HTMLElement | null => {
    try {
      if (typeof document === 'undefined' || !document.body) return null
      retirer()
      const reduit = mouvementReduit()
      const el = document.createElement('div')
      el.className = reduit ? `${classe} ${classe}-reduit` : classe
      el.setAttribute('aria-hidden', 'true')
      construire(el, reduit, options)
      document.body.appendChild(el)
      const d = typeof durees === 'function' ? durees(options) : durees
      courant = { el, minuteur: setTimeout(retirer, (reduit ? d.reduite : d.normale) + MARGE) }
      return el
    } catch {
      retirer()
      return null
    }
  }

  const arreter = (fondu = false) => {
    if (!courant) return
    if (!fondu) return retirer()
    const { el, minuteur } = courant
    clearTimeout(minuteur)
    try {
      el.classList?.add('anim-sortie')
    } catch {
      /* sans classList : retrait immédiat ci-dessous */
    }
    courant = { el, minuteur: setTimeout(retirer, DUREE_SORTIE) }
  }

  return Object.assign(jouer, { arreter })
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

/**
 * Résultat d'un scan, tel que l'écran de résultat le constate (#51, voir src/animationResultat.ts) :
 * A « nouvelle » (ajoutée à la collection), B « doublon » (un exemplaire de plus compté), C « inconnue » (code
 * absent du Wiki : rien n'est ajouté).
 */
export type Cas = 'nouvelle' | 'doublon' | 'inconnue'

export type OptionsCas = {
  /** Cas du résultat ; « nouvelle » par défaut. */
  cas?: Cas
  /** Photo de la canette (blob:, data: ou adresse du site), si elle est connue ; sinon une silhouette. */
  photo?: string | null
  /** Doublon : nombre d'exemplaires après l'ajout, tel que renvoyé par le serveur (« ×3 ») ; sinon « Double ». */
  total?: number | null
  /** Inconnue : bouton vers lequel attirer l'œil (« Ajouter au Wiki »), s'il est à l'écran. */
  invitation?: Element | null
  /** Nouvelle ou doublon : onglet visé ; par défaut l'onglet Collection de la barre du bas. */
  cible?: Element | null
  /** Joué après une amorce d'attente déjà à l'écran : l'entrée (coins du badge) n'est pas rejouée. */
  suite?: boolean
}

/** Texte de la pastille d'un doublon : « ×N » si le serveur a donné le total, sinon « Double ». */
export const texteDoublon = (total?: number | null) =>
  typeof total === 'number' && Number.isFinite(total) && total >= 2 ? `×${Math.round(total)}` : 'Double'
