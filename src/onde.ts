/**
 * Onde de validation (#51) : à la lecture confirmée d'un code-barres, un halo vert part du centre de l'image caméra
 * et s'étend jusqu'aux bords de l'écran (~0,45 s). Avec « réduire les animations », un simple fondu vert bref.
 *
 * L'élément est posé sur <body>, hors de l'écran caméra : celui-ci se ferme aussitôt le code confirmé, et l'onde
 * continue de se jouer en superposition pendant l'ouverture du résultat, sans rien retarder. Il est purement
 * décoratif (aria-hidden, sans pointeur) : l'annonce de lecture existante reste seule lue par les lecteurs d'écran.
 * Seuls transform et opacity sont animés (voir .onde-validation dans styles.css) : aucun calcul de mise en page,
 * aucun travail ajouté à la boucle de détection.
 */

/** Durée de l'onde, alignée sur l'animation CSS « onde-validation ». */
export const DUREE_ONDE = 450
/** Durée du fondu vert (mouvement réduit), alignée sur l'animation CSS « onde-flash ». */
export const DUREE_FLASH = 260
/** Marge avant de retirer l'élément, une fois l'animation finie. */
const MARGE = 80

export function mouvementReduit() {
  try {
    return window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true
  } catch {
    return false
  }
}

let courante: { el: HTMLElement; minuteur: ReturnType<typeof setTimeout> } | null = null

function retirer() {
  if (!courante) return
  clearTimeout(courante.minuteur)
  courante.el.remove()
  courante = null
}

/**
 * Joue l'onde depuis le centre de `origine` (l'image caméra), ou de l'écran à défaut. Une onde encore visible est
 * remplacée : jamais deux à la fois. Sans DOM (tests, rendu serveur), ne fait rien.
 */
export function jouerOnde(origine?: Element | null): HTMLElement | null {
  try {
    if (typeof document === 'undefined' || !document.body) return null
    retirer()
    const reduit = mouvementReduit()
    const el = document.createElement('div')
    el.className = reduit ? 'onde-validation onde-reduite' : 'onde-validation'
    el.setAttribute('aria-hidden', 'true')
    if (!reduit) {
      const largeur = window.innerWidth || 0
      const hauteur = window.innerHeight || 0
      const r = origine?.getBoundingClientRect?.()
      const x = r && r.width > 0 ? r.left + r.width / 2 : largeur / 2
      const y = r && r.height > 0 ? r.top + r.height / 2 : hauteur / 2
      // Rayon jusqu'au coin le plus éloigné : l'onde sort entièrement de l'écran.
      const rayon = Math.ceil(Math.hypot(Math.max(x, largeur - x), Math.max(y, hauteur - y)))
      Object.assign(el.style, {
        left: `${Math.round(x - rayon)}px`,
        top: `${Math.round(y - rayon)}px`,
        width: `${rayon * 2}px`,
        height: `${rayon * 2}px`,
      })
    }
    document.body.appendChild(el)
    courante = { el, minuteur: setTimeout(retirer, (reduit ? DUREE_FLASH : DUREE_ONDE) + MARGE) }
    return el
  } catch {
    return null
  }
}
