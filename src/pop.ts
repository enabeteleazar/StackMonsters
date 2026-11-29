/**
 * PROTOTYPE #51 — « Canette qui pop », selon le RÉSULTAT du scan (voir src/animationResultat.ts) :
 * - A nouvelle : la canette (sa photo si on l'a, sinon une silhouette) jaillit avec un petit rebond, puis file en
 *   arc vers l'onglet « Collection », où une pastille verte « +1 · Nouvelle ! » apparaît (~0,9 s) ;
 * - B doublon : même jaillissement, une seconde canette se détache un instant derrière la première (dédoublement),
 *   puis les deux filent vers l'onglet, où une pastille orange « ×N · Double » apparaît (~0,9 s) ;
 * - C inconnue : une silhouette neutre marquée « ? » jaillit, hésite (balancement) et s'efface SUR PLACE : rien
 *   n'est ajouté, elle ne file pas vers la collection ; un anneau pulse sur le bouton « Ajouter au Wiki » s'il est
 *   à l'écran (~0,95 s).
 * Mouvement réduit : la canette (et la pastille, pour A et B) apparaît et s'efface en fondu, sans déplacement.
 *
 * Trois couches imbriquées, chacune n'animant que transform (et opacity) : .pop-x (glissement horizontal),
 * .pop-y (montée puis descente : l'arc), .pop-corps (rebond, rétrécissement). Les positions de départ et
 * d'arrivée sont lues une fois avant l'animation (variables CSS --dx/--dy) : aucun calcul pendant qu'elle joue.
 * La silhouette reste sous la photo : si l'image n'est pas encore décodée, ou absente, c'est elle qui s'affiche.
 */
import {
  type Cas, cadreDeVisee, centreDe, joueur, type OptionsCas, piece, px, rectDe, svg, texteDoublon,
} from './superposition'

/** Durée totale (A, B), alignée sur les animations CSS « pop-* » (la pastille finit à 0,58 + 0,32 s). */
export const DUREE_POP = 900
/** Durée de C (inconnue) : jaillissement, balancement, effacement sur place ; anneau d'invitation 0,42 + 0,5 s. */
export const DUREE_POP_INCONNUE = 950
/** Durée du fondu (mouvement réduit), alignée sur « anim-fondu ». */
export const DUREE_POP_REDUIT = 600
/** Plafond d'une amorce d'attente : au-delà, elle s'efface d'elle-même (voir src/animationResultat.ts). */
export const DUREE_AMORCE_MAX = 8000

export type OptionsPop = OptionsCas

/** Centre de l'onglet visé, ou sa place habituelle : 2e des 5 onglets de la barre du bas. */
function arrivee(cible?: Element | null) {
  const r =
    rectDe(cible) ??
    rectDe(typeof document !== 'undefined' ? document.querySelector?.('.nav-bas [data-onglet="collection"]') : null)
  if (r) return centreDe(r)
  const largeur = (typeof window !== 'undefined' && window.innerWidth) || 390
  const hauteur = (typeof window !== 'undefined' && window.innerHeight) || 844
  return { x: largeur * 0.3, y: hauteur - 34 }
}

/**
 * Silhouette de canette générique (aucune marque) : corps sombre, couvercle aluminium. Bandeau vert acide pour une
 * canette reconnue ; neutre (contour aluminium, sans bandeau) pour une canette inconnue ou en attente.
 */
export function silhouette(parent: Element, neutre = false) {
  const trait = neutre ? '#9AA394' : '#9EE818'
  const s = svg(parent, 'svg', { class: 'pop-silhouette', viewBox: '0 0 60 100', 'aria-hidden': 'true' })
  svg(s, 'rect', { x: 9, y: 9, width: 42, height: 86, rx: 9, fill: '#171A14', stroke: trait, 'stroke-width': 2.5 })
  if (!neutre) svg(s, 'rect', { x: 10.5, y: 40, width: 39, height: 22, fill: trait })
  svg(s, 'ellipse', { cx: 30, cy: 10, rx: 20, ry: 5, fill: '#9AA394' })
  svg(s, 'rect', { x: 25, y: 6.5, width: 10, height: 4, rx: 2, fill: '#F3F6EC' })
  return s
}

/** Une carte de canette : silhouette, et photo posée dessus si elle est connue (« ? » pour une inconnue). */
function canette(parent: Element, classe: string, cas: Cas, photo?: string | null) {
  const c = piece(parent, 'span', classe)
  silhouette(c, cas === 'inconnue')
  if (cas === 'inconnue') {
    piece(c, 'span', 'pop-question').textContent = '?'
  } else if (photo) {
    const img = piece(c, 'img', 'pop-photo')
    img.alt = ''
    img.decoding = 'async'
    img.onerror = () => img.remove()
    img.src = photo
  }
  return c
}

export const jouerPop = joueur<OptionsPop>(
  'anim-pop',
  (o) => ({ normale: o?.cas === 'inconnue' ? DUREE_POP_INCONNUE : DUREE_POP, reduite: DUREE_POP_REDUIT }),
  (racine, _reduit, o) => {
    const cas: Cas = o?.cas ?? 'nouvelle'
    racine.className += ` pop-${cas}`
    const depart = centreDe(cadreDeVisee())

    const x = piece(racine, 'span', 'pop-x')
    x.style.left = px(depart.x)
    x.style.top = px(depart.y)
    const y = piece(x, 'span', 'pop-y')
    const corps = piece(y, 'span', 'pop-corps')
    if (cas === 'doublon') canette(corps, 'pop-double', cas, o?.photo)
    canette(corps, 'pop-canette', cas, o?.photo)

    if (cas === 'inconnue') {
      // Rien ne part vers la collection : seul un anneau désigne le bouton « Ajouter au Wiki », s'il est affiché.
      const bouton = rectDe(o?.invitation)
      if (bouton) {
        const invite = piece(racine, 'span', 'pop-invite')
        const c = centreDe(bouton)
        invite.style.left = px(c.x)
        invite.style.top = px(c.y)
        invite.style.width = px(bouton.largeur + 16)
        invite.style.height = px(bouton.hauteur + 16)
      }
      return
    }

    const fin = arrivee(o?.cible)
    racine.style.setProperty('--dx', px(fin.x - depart.x))
    racine.style.setProperty('--dy', px(fin.y - depart.y))
    const onglet = piece(racine, 'span', 'pop-onglet')
    const pastille = piece(racine, 'span', 'pop-pastille')
    piece(pastille, 'b', '').textContent = cas === 'doublon' ? texteDoublon(o?.total) : '+1'
    piece(pastille, 'small', '').textContent = cas === 'doublon' ? 'Double' : 'Nouvelle !'
    for (const e of [onglet, pastille]) {
      e.style.left = px(fin.x)
      e.style.top = px(fin.y)
    }
  },
)

/**
 * Amorce d'attente (réponse lente, voir src/animationResultat.ts) : une silhouette neutre respire au centre du cadre
 * de visée, sans rien annoncer. Elle est remplacée par l'animation du cas dès que le résultat est connu.
 */
export const jouerAmorcePop = joueur(
  'anim-amorce',
  { normale: DUREE_AMORCE_MAX, reduite: DUREE_AMORCE_MAX },
  (racine) => {
    racine.className += ' amorce-pop'
    const c = centreDe(cadreDeVisee())
    const attente = piece(racine, 'span', 'amorce-canette')
    attente.style.left = px(c.x)
    attente.style.top = px(c.y)
    silhouette(attente, true)
  },
)
