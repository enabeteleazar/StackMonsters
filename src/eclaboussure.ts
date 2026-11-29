/**
 * PROTOTYPE #51 — « Éclaboussure énergie » : à la lecture confirmée, comme une canette ouverte trop vite, un jet
 * vert acide gicle du code-barres (centre du cadre de visée), des gouttes partent en gerbe, retombent sous l'effet
 * de la « gravité » et s'éteignent, pendant que des bulles montent et éclatent (~0,86 s). Le jet part à l'instant
 * du son (« pschitt », joué au même moment par retourLecture) : clic puis giclée, la retombée suit le souffle.
 * Mouvement réduit : un simple halo vert qui s'allume et s'éteint en fondu, sans particules.
 *
 * Performances : CSS seul, pas de canvas. 16 gouttes (2 éléments chacune : l'un glisse à l'horizontale, l'autre
 * monte puis retombe — la combinaison trace la parabole) et 10 bulles, soit 44 éléments en tout, tous animés sur
 * transform/opacity, peints une fois en dégradés (pas d'ombres floues). Trajectoires tirées au hasard à chaque
 * lecture et passées en variables CSS avant l'animation : aucun calcul JavaScript pendant qu'elle joue.
 */
import { cadreDeVisee, centreDe, joueur, piece, px } from './superposition'

/** Durée totale : dernier départ (0,06 s) + trajet le plus long (0,8 s), voir tirerGoutte et tirerBulle. */
export const DUREE_ECLABOUSSURE = 860
/** Durée du fondu (mouvement réduit), alignée sur « ecl-fondu ». */
export const DUREE_ECLABOUSSURE_REDUIT = 520

export const NB_GOUTTES = 16
export const NB_BULLES = 10

const entre = (min: number, max: number, hasard: () => number) => min + (max - min) * hasard()
const s = (n: number) => `${Math.round(n) / 1000}s`

/** Gouttes en éventail vers le haut (de -165° à -15°), régulièrement réparties puis légèrement dispersées. */
export function tirerGoutte(i: number, hasard: () => number = Math.random) {
  const angle = ((-165 + (150 * (i + 0.5)) / NB_GOUTTES + entre(-6, 6, hasard)) * Math.PI) / 180
  const force = entre(0.55, 1, hasard)
  const dx = Math.cos(angle) * entre(110, 190, hasard) * force
  const monte = Math.sin(angle) * entre(120, 240, hasard) * force // négatif : vers le haut
  const t = entre(560, 800, hasard)
  const d = entre(0, 60, hasard)
  return {
    '--dx': px(dx),
    '--h': px(monte),
    '--chute': px(-monte * 0.4 + entre(90, 170, hasard)),
    '--r': `${Math.round((Math.atan2(monte, dx) * 180) / Math.PI + 90)}deg`,
    '--r2': `${Math.round(dx > 0 ? 160 : -160)}deg`,
    '--s': px(entre(7, 14, hasard)),
    '--t': s(t),
    '--d': s(d),
  }
}

/** Bulles : montent en dérivant un peu, puis éclatent. */
export function tirerBulle(_i: number, hasard: () => number = Math.random) {
  const t = entre(480, 740, hasard)
  const d = entre(30, 100, hasard)
  return {
    '--dx': px(entre(-70, 70, hasard)),
    '--dy': px(-entre(110, 260, hasard)),
    '--s': px(entre(6, 17, hasard)),
    '--t': s(t),
    '--d': s(d),
  }
}

function variables(e: HTMLElement, v: Record<string, string>) {
  for (const [n, valeur] of Object.entries(v)) e.style.setProperty(n, valeur)
}

export const jouerEclaboussure = joueur(
  'anim-eclab',
  { normale: DUREE_ECLABOUSSURE, reduite: DUREE_ECLABOUSSURE_REDUIT },
  (racine, reduit) => {
    const centre = centreDe(cadreDeVisee())
    const origine = piece(racine, 'span', 'ecl-origine')
    origine.style.left = px(centre.x)
    origine.style.top = px(centre.y)
    if (reduit) {
      piece(origine, 'span', 'ecl-halo')
      return
    }
    piece(origine, 'span', 'ecl-jet')
    piece(origine, 'span', 'ecl-geyser')
    for (let i = 0; i < NB_GOUTTES; i++) {
      const goutte = piece(origine, 'span', 'ecl-goutte')
      variables(goutte, tirerGoutte(i))
      piece(goutte, 'i', '')
    }
    for (let i = 0; i < NB_BULLES; i++) variables(piece(origine, 'span', 'ecl-bulle'), tirerBulle(i))
  },
)
