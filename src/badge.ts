/**
 * « Badge de validation » du scan (#51), en deux temps (enchaînement : src/animationResultat.ts) :
 * 1. amorce neutre, jouée à chaque lecture confirmée : les quatre coins du cadre de visée se resserrent sur le carré
 *    central et un anneau neutre y tourne ; rien n'est encore annoncé ;
 * 2. résultat, une fois constaté par l'écran de résultat, à la place de l'amorce :
 *    - A nouvelle : pastille verte, coche tracée d'un trait, léger reflet blanc qui traverse l'écran ;
 *    - B doublon : pastille et coche orange (couleur « trouvaille » de la charte), puce « ×N » (ou « Double »), reflet ;
 *    - C inconnue : pastille neutre marquée « ? » qui oscille brièvement ; ni coche ni reflet.
 * Mouvement réduit : ni coins ni reflet ; l'anneau, puis la pastille et son signe (déjà tracé), en fondu.
 *
 * Le resserrement, la pastille et le reflet n'animent que transform et opacity. Seul le tracé de la coche anime
 * stroke-dashoffset (petit SVG de 104 px : repeinte négligeable).
 */
import { type Cas, centreDe, joueur, piece, px, type Rect, svg, texteDoublon } from './superposition'

/** Durée du résultat, alignée sur « badge-fin » (fondu final de l'ensemble). */
export const DUREE_BADGE = 820
/** Durée du fondu (mouvement réduit), alignée sur « anim-fondu ». */
export const DUREE_BADGE_REDUIT = 600
/** Côté du carré sur lequel les coins se resserrent, et de la pastille. */
export const TAILLE_BADGE = 104
/** Plafond d'une amorce (garde-fou : animationResultat l'efface bien avant, au plus tard à PLAFOND_AMORCE). */
export const DUREE_AMORCE_MAX = 8000

export const COINS = ['hg', 'hd', 'bg', 'bd'] as const

/** Cadre de visée relevé à la lecture : l'amorce et le résultat se placent au même endroit. */
export type OptionsAmorce = { cadre: Rect }
export type OptionsBadge = OptionsAmorce & { cas: Cas; total?: number | null }

/** Les quatre coins, posés sur le cadre de visée, qui se resserrent sur le carré central. */
function coins(racine: Element, cadre: Rect) {
  const el = piece(racine, 'span', 'badge-cadre')
  el.style.left = px(cadre.x)
  el.style.top = px(cadre.y)
  el.style.width = px(cadre.largeur)
  el.style.height = px(cadre.hauteur)
  // Chemin de chaque coin vers le carré central (signe appliqué en CSS par coin).
  el.style.setProperty('--rx', px(Math.max(0, (cadre.largeur - TAILLE_BADGE) / 2)))
  el.style.setProperty('--ry', px(Math.max(0, (cadre.hauteur - TAILLE_BADGE) / 2)))
  for (const nom of COINS) piece(el, 'span', `badge-coin badge-coin-${nom}`)
  return el
}

/** Place un élément sur le centre du cadre. */
function auCentre(el: HTMLElement, cadre: Rect) {
  const centre = centreDe(cadre)
  el.style.left = px(centre.x)
  el.style.top = px(centre.y)
  return el
}

/** Amorce neutre : coins resserrés et anneau qui tourne, sans coche ni couleur de résultat. */
export const jouerAmorceBadge = joueur<OptionsAmorce>(
  'anim-amorce',
  { normale: DUREE_AMORCE_MAX, reduite: DUREE_AMORCE_MAX },
  (racine, reduit, o) => {
    if (!o) throw new Error('cadre requis')
    if (!reduit) coins(racine, o.cadre)
    auCentre(piece(racine, 'span', 'amorce-anneau'), o.cadre)
  },
)

/** Résultat : remplace l'amorce (dont les coins sont déjà resserrés), seule la pastille se résout. */
export const jouerBadge = joueur<OptionsBadge>(
  'anim-badge',
  { normale: DUREE_BADGE, reduite: DUREE_BADGE_REDUIT },
  (racine, reduit, o) => {
    if (!o) throw new Error('cas requis')
    racine.className += ` badge-${o.cas}`
    const pastille = auCentre(piece(racine, 'span', 'badge-pastille'), o.cadre)
    piece(pastille, 'span', 'badge-disque')
    if (o.cas === 'inconnue') {
      piece(pastille, 'span', 'badge-question').textContent = '?'
    } else {
      const dessin = svg(pastille, 'svg', { class: 'badge-svg', viewBox: '0 0 104 104', 'aria-hidden': 'true' })
      svg(dessin, 'path', { class: 'badge-coche', d: 'M30 54 L46 70 L76 38', pathLength: 1 })
      if (o.cas === 'doublon') piece(pastille, 'span', 'badge-compte').textContent = texteDoublon(o.total)
    }
    // Pas de reflet « triomphal » pour une canette inconnue : rien n'a été ajouté.
    if (!reduit && o.cas !== 'inconnue') piece(racine, 'span', 'badge-reflet')
  },
)
