/**
 * Néon de validation (#51) : à la lecture confirmée d'un code-barres, un liseré néon vert acide s'allume sur tout le
 * pourtour de l'écran, avec un halo diffus vers l'intérieur. La lumière « drape » l'écran : elle part du haut-centre,
 * file vers les deux coins du haut, descend le long des côtés puis se referme en bas ; le tube grésille brièvement
 * et s'éteint en fondu (~0,76 s). Avec « réduire les animations » : le liseré s'allume et s'éteint en fondu, sans
 * propagation.
 *
 * L'élément est posé sur <body>, hors de l'écran caméra : celui-ci se ferme aussitôt le code confirmé, et le néon se
 * joue en superposition pendant l'ouverture du résultat, sans rien retarder. Il est purement décoratif (aria-hidden,
 * sans pointeur) : l'annonce de lecture existante reste seule lue par les lecteurs d'écran.
 *
 * Le cadre est fait de pièces fixes (le bord du haut, deux coins, deux côtés, deux coins, deux demi-bords en
 * bas, et un halo) dont on n'anime que transform et opacity (voir .neon-validation dans styles.css) : composition
 * GPU seule, aucun calcul de mise en page ni repeinte pendant l'animation, aucun travail ajouté à la détection.
 */

/** Durée totale du néon, alignée sur l'animation CSS « neon-cadre ». */
export const DUREE_NEON = 760
/** Durée du fondu (mouvement réduit), alignée sur l'animation CSS « neon-fondu ». */
export const DUREE_NEON_REDUIT = 520
/** Marge avant de retirer l'élément, une fois l'animation finie. */
const MARGE = 80

/** Pièces du cadre, dans l'ordre où la lumière les parcourt (haut-centre → bas-centre, des deux côtés). */
export const PIECES = [
  'haut',
  'coin-hg',
  'coin-hd',
  'cote-g',
  'cote-d',
  'coin-bg',
  'coin-bd',
  'bas-g',
  'bas-d',
  'halo',
] as const

export function mouvementReduit() {
  try {
    return window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true
  } catch {
    return false
  }
}

let courant: { el: HTMLElement; minuteur: ReturnType<typeof setTimeout> } | null = null

function retirer() {
  if (!courant) return
  clearTimeout(courant.minuteur)
  courant.el.remove()
  courant = null
}

/**
 * Allume le néon sur le pourtour de l'écran. Un néon encore visible est remplacé : jamais deux à la fois. Sans DOM
 * (tests, rendu serveur), ne fait rien.
 */
export function jouerNeon(): HTMLElement | null {
  try {
    if (typeof document === 'undefined' || !document.body) return null
    retirer()
    const reduit = mouvementReduit()
    const el = document.createElement('div')
    el.className = reduit ? 'neon-validation neon-reduit' : 'neon-validation'
    el.setAttribute('aria-hidden', 'true')
    for (const nom of PIECES) {
      const piece = document.createElement('span')
      piece.className = `neon-${nom}`
      el.appendChild(piece)
    }
    document.body.appendChild(el)
    courant = { el, minuteur: setTimeout(retirer, (reduit ? DUREE_NEON_REDUIT : DUREE_NEON) + MARGE) }
    return el
  } catch {
    return null
  }
}
