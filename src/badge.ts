/**
 * PROTOTYPE #51 — « Badge de validation » : à la lecture confirmée, les quatre coins du cadre de visée se
 * resserrent sur le code-barres, se fondent en une pastille, et une coche verte s'y dessine d'un trait ; un léger
 * reflet blanc traverse alors l'écran, puis le tout s'efface (~0,82 s).
 * Mouvement réduit : la pastille et sa coche (déjà tracée) apparaissent et s'effacent en fondu, sans reflet.
 *
 * Les coins partent de la place exacte du cadre de visée (encore à l'écran au moment de la lecture) ; le
 * resserrement, la pastille et le reflet n'animent que transform et opacity. Seul le tracé de la coche anime
 * stroke-dashoffset (petit SVG de 104 px : repeinte négligeable).
 */
import { cadreDeVisee, centreDe, joueur, piece, px, svg } from './superposition'

/** Durée totale, alignée sur « badge-fin » (fondu final de l'ensemble). */
export const DUREE_BADGE = 820
/** Durée du fondu (mouvement réduit), alignée sur « badge-fondu ». */
export const DUREE_BADGE_REDUIT = 600
/** Côté du carré sur lequel les coins se resserrent, et de la pastille. */
export const TAILLE_BADGE = 104

export const COINS = [
  ['hg', -1, -1],
  ['hd', 1, -1],
  ['bg', -1, 1],
  ['bd', 1, 1],
] as const

export const jouerBadge = joueur(
  'anim-badge',
  { normale: DUREE_BADGE, reduite: DUREE_BADGE_REDUIT },
  (racine, reduit) => {
    const cadre = cadreDeVisee()
    const centre = centreDe(cadre)
    if (!reduit) {
      const coins = piece(racine, 'span', 'badge-cadre')
      coins.style.left = px(cadre.x)
      coins.style.top = px(cadre.y)
      coins.style.width = px(cadre.largeur)
      coins.style.height = px(cadre.hauteur)
      // Chemin de chaque coin vers le carré central (signe appliqué en CSS par coin).
      coins.style.setProperty('--rx', px(Math.max(0, (cadre.largeur - TAILLE_BADGE) / 2)))
      coins.style.setProperty('--ry', px(Math.max(0, (cadre.hauteur - TAILLE_BADGE) / 2)))
      for (const [nom] of COINS) piece(coins, 'span', `badge-coin badge-coin-${nom}`)
    }

    const pastille = piece(racine, 'span', 'badge-pastille')
    pastille.style.left = px(centre.x)
    pastille.style.top = px(centre.y)
    piece(pastille, 'span', 'badge-disque')
    const dessin = svg(pastille, 'svg', { class: 'badge-svg', viewBox: '0 0 104 104', 'aria-hidden': 'true' })
    svg(dessin, 'path', { class: 'badge-coche', d: 'M30 54 L46 70 L76 38', pathLength: 1 })

    if (!reduit) piece(racine, 'span', 'badge-reflet')
  },
)
