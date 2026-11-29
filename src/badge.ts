/**
 * PROTOTYPE #51 — « Badge de validation », selon le RÉSULTAT du scan (voir src/animationResultat.ts) :
 * - A nouvelle : les quatre coins du cadre de visée se resserrent, se fondent en une pastille verte, une coche
 *   s'y trace d'un trait, puis un léger reflet blanc traverse l'écran (~0,82 s) ;
 * - B doublon : même mouvement, pastille orange (couleur « trouvaille » de la charte), coche orange et puce « ×N »
 *   (ou « Double » sans total), avec le reflet (~0,82 s) ;
 * - C inconnue : coins aluminium, pastille neutre marquée « ? » qui oscille brièvement ; ni coche ni reflet (~0,82 s).
 * Mouvement réduit : la pastille et son signe (déjà tracé) apparaissent et s'effacent en fondu, sans coins ni reflet.
 *
 * Le resserrement, la pastille et le reflet n'animent que transform et opacity. Seul le tracé de la coche anime
 * stroke-dashoffset (petit SVG de 104 px : repeinte négligeable).
 */
import {
  type Cas, cadreDeVisee, centreDe, joueur, type OptionsCas, piece, px, svg, texteDoublon,
} from './superposition'

/** Durée totale, alignée sur « badge-fin » (fondu final de l'ensemble). */
export const DUREE_BADGE = 820
/** Durée du fondu (mouvement réduit), alignée sur « anim-fondu ». */
export const DUREE_BADGE_REDUIT = 600
/** Côté du carré sur lequel les coins se resserrent, et de la pastille. */
export const TAILLE_BADGE = 104
/** Plafond d'une amorce d'attente (voir src/animationResultat.ts). */
export const DUREE_AMORCE_MAX = 8000

export const COINS = [
  ['hg', -1, -1],
  ['hd', 1, -1],
  ['bg', -1, 1],
  ['bd', 1, 1],
] as const

export type OptionsBadge = Pick<OptionsCas, 'cas' | 'total' | 'suite'>

/** Les quatre coins, posés sur le cadre de visée, prêts à se resserrer sur le carré central. */
function coins(racine: Element, classe = 'badge-cadre') {
  const cadre = cadreDeVisee()
  const el = piece(racine, 'span', classe)
  el.style.left = px(cadre.x)
  el.style.top = px(cadre.y)
  el.style.width = px(cadre.largeur)
  el.style.height = px(cadre.hauteur)
  // Chemin de chaque coin vers le carré central (signe appliqué en CSS par coin).
  el.style.setProperty('--rx', px(Math.max(0, (cadre.largeur - TAILLE_BADGE) / 2)))
  el.style.setProperty('--ry', px(Math.max(0, (cadre.hauteur - TAILLE_BADGE) / 2)))
  for (const [nom] of COINS) piece(el, 'span', `badge-coin badge-coin-${nom}`)
  return el
}

export const jouerBadge = joueur<OptionsBadge>(
  'anim-badge',
  { normale: DUREE_BADGE, reduite: DUREE_BADGE_REDUIT },
  (racine, reduit, o) => {
    const cas: Cas = o?.cas ?? 'nouvelle'
    racine.className += ` badge-${cas}${o?.suite ? ' badge-suite' : ''}`
    const centre = centreDe(cadreDeVisee())
    // Après une amorce, les coins sont déjà resserrés : seule la pastille se résout.
    if (!reduit && !o?.suite) coins(racine)

    const pastille = piece(racine, 'span', 'badge-pastille')
    pastille.style.left = px(centre.x)
    pastille.style.top = px(centre.y)
    piece(pastille, 'span', 'badge-disque')
    if (cas === 'inconnue') {
      piece(pastille, 'span', 'badge-question').textContent = '?'
    } else {
      const dessin = svg(pastille, 'svg', { class: 'badge-svg', viewBox: '0 0 104 104', 'aria-hidden': 'true' })
      svg(dessin, 'path', { class: 'badge-coche', d: 'M30 54 L46 70 L76 38', pathLength: 1 })
      if (cas === 'doublon') piece(pastille, 'span', 'badge-compte').textContent = texteDoublon(o?.total)
    }

    // Pas de reflet « triomphal » pour une canette inconnue : rien n'a été ajouté.
    if (!reduit && cas !== 'inconnue') piece(racine, 'span', 'badge-reflet')
  },
)

/**
 * Amorce d'attente (réponse lente) : les coins se resserrent et restent, un anneau neutre tourne au centre, sans
 * coche ni couleur de résultat. Remplacée par jouerBadge({ suite: true }) dès que le résultat est connu.
 */
export const jouerAmorceBadge = joueur(
  'anim-amorce',
  { normale: DUREE_AMORCE_MAX, reduite: DUREE_AMORCE_MAX },
  (racine, reduit) => {
    racine.className += ' amorce-badge'
    if (!reduit) coins(racine, 'badge-cadre amorce-cadre')
    const centre = centreDe(cadreDeVisee())
    const anneau = piece(racine, 'span', 'amorce-anneau')
    anneau.style.left = px(centre.x)
    anneau.style.top = px(centre.y)
  },
)
