/**
 * PROTOTYPE #51 — « Canette qui pop » : à la lecture confirmée, la canette scannée (sa photo si on l'a déjà, sinon
 * une silhouette de canette générique) jaillit du cadre de visée avec un petit rebond, grossit légèrement, puis file
 * en arc en rétrécissant vers l'onglet « Collection » de la barre du bas, où un « +1 » vert apparaît (~0,9 s).
 * Mouvement réduit : la canette apparaît et s'efface sur place, le « +1 » s'affiche en fondu, sans déplacement.
 *
 * Trois couches imbriquées, chacune n'animant que transform (et opacity) : .pop-x (glissement horizontal),
 * .pop-y (montée puis descente : l'arc), .pop-canette (rebond, rétrécissement). Les positions de départ et
 * d'arrivée sont lues une fois avant l'animation (variables CSS --dx/--dy) : aucun calcul pendant qu'elle joue.
 *
 * Photo : au moment de la lecture, l'appli n'a que le code-barres. La photo n'est connue sans attendre que si la
 * canette est déjà dans la collection ET que sa vignette a déjà été chargée pendant la session ; sinon il faut
 * attendre la recherche dans le Wiki puis le téléchargement de la photo (voir le rapport #51). D'où la silhouette
 * placée sous la photo : si l'image n'est pas encore décodée, ou absente, c'est elle qui s'affiche.
 */
import { cadreDeVisee, centreDe, joueur, piece, px, rectDe, svg } from './superposition'

/** Durée totale, alignée sur les animations CSS « pop-* » (pop-plus finit à 0,58 + 0,32 s). */
export const DUREE_POP = 900
/** Durée du fondu (mouvement réduit), alignée sur « pop-fondu ». */
export const DUREE_POP_REDUIT = 600

export type OptionsPop = {
  /** Adresse de la photo de la canette (blob: ou data:), si elle est déjà connue ; sinon la silhouette. */
  photo?: string | null
  /** Onglet visé ; par défaut l'onglet marqué data-onglet="collection" dans la barre du bas. */
  cible?: Element | null
}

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

/** Silhouette de canette générique (aucune marque) : corps sombre, bandeau vert acide, couvercle aluminium. */
function silhouette(parent: Element) {
  const s = svg(parent, 'svg', { class: 'pop-silhouette', viewBox: '0 0 60 100', 'aria-hidden': 'true' })
  svg(s, 'rect', { x: 9, y: 9, width: 42, height: 86, rx: 9, fill: '#171A14', stroke: '#9EE818', 'stroke-width': 2.5 })
  svg(s, 'rect', { x: 10.5, y: 40, width: 39, height: 22, fill: '#9EE818' })
  svg(s, 'ellipse', { cx: 30, cy: 10, rx: 20, ry: 5, fill: '#9AA394' })
  svg(s, 'rect', { x: 25, y: 6.5, width: 10, height: 4, rx: 2, fill: '#F3F6EC' })
}

export const jouerPop = joueur<OptionsPop>(
  'anim-pop',
  { normale: DUREE_POP, reduite: DUREE_POP_REDUIT },
  (racine, _reduit, o) => {
    const depart = centreDe(cadreDeVisee())
    const fin = arrivee(o?.cible)
    racine.style.setProperty('--dx', px(fin.x - depart.x))
    racine.style.setProperty('--dy', px(fin.y - depart.y))

    const x = piece(racine, 'span', 'pop-x')
    x.style.left = px(depart.x)
    x.style.top = px(depart.y)
    const y = piece(x, 'span', 'pop-y')
    const canette = piece(y, 'span', 'pop-canette')
    silhouette(canette)
    if (o?.photo) {
      const img = piece(canette, 'img', 'pop-photo')
      img.alt = ''
      img.decoding = 'async'
      img.onerror = () => img.remove()
      img.src = o.photo
    }

    const onglet = piece(racine, 'span', 'pop-onglet')
    const plus = piece(racine, 'span', 'pop-plus')
    plus.textContent = '+1'
    for (const e of [onglet, plus]) {
      e.style.left = px(fin.x)
      e.style.top = px(fin.y)
    }
  },
)
