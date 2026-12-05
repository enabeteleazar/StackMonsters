/**
 * Animation de validation du scan (#51, « Badge », src/badge.ts), selon le RÉSULTAT constaté par l'écran de résultat
 * (src/components/ResultatScan.tsx) : à la lecture confirmée, l'appli n'a que le code ; le résultat n'est connu
 * qu'après le serveur (doublon : canette déjà possédée, × N exemplaires ; nouvelle : fiche connue du Wiki, pas encore
 * possédée ; inconnue : code absent du Wiki). Depuis SM-035, le scan n'écrit plus rien : l'animation est jouée à
 * l'affichage de la carte et annonce le résultat de la lecture, pas un ajout (l'utilisateur décide ensuite) :
 *
 * 1. lecture confirmée → `amorcer()` : le son et la vibration partent (scanner.ts) et l'amorce neutre (coins resserrés,
 *    anneau qui tourne) s'affiche aussitôt, que la réponse soit rapide ou lente ;
 * 2. résultat constaté → `conclure(cas)` : l'animation du cas remplace l'amorce dès que celle-ci a été visible
 *    AMORCE_MIN ; avant, elle est seulement reportée à cet instant. Seule la superposition est séquencée : l'écran
 *    de résultat et les données n'attendent jamais l'animation ;
 * 3. échec (hors ligne, Wiki injoignable), fermeture, ou rien après PLAFOND_AMORCE → `abandonner()` :
 *    l'amorce s'efface, aucune animation de cas n'est jouée.
 *
 * Sans lecture en cours (code saisi à la main, ajout fait plus tard depuis le formulaire), `conclure` ne joue rien :
 * seule une lecture du scanner déclenche l'animation, une seule fois.
 * Tout est décoratif (aria-hidden) : les messages de l'écran de résultat restent la source pour l'accessibilité.
 */
import { jouerAmorceBadge, jouerBadge } from './badge'
import { type Cas, cadreDeVisee, type Rect } from './superposition'

/**
 * Durée minimale d'affichage de l'amorce (décision d'Eleazar, 29/11) : 1,2 s, comme la « réponse lente » de l'ancienne
 * page de test, jouée à chaque lecture. Avec le badge (DUREE_BADGE, 0,82 s), l'animation complète dure environ 2 s ;
 * l'écran de résultat et les données n'attendent pas.
 */
export const AMORCE_MIN = 1200
/** Au-delà, l'attente est abandonnée : l'amorce s'efface, l'écran de résultat prend le relais seul. */
export const PLAFOND_AMORCE = 6000

type Attente = {
  cadre: Rect
  debut: number
  plafond: ReturnType<typeof setTimeout>
  /** Résultat connu avant AMORCE_MIN : animation du cas reportée. */
  report: ReturnType<typeof setTimeout> | null
}

let attente: Attente | null = null

function terminerAttente(fondu: boolean) {
  if (!attente) return
  const a = attente
  attente = null
  clearTimeout(a.plafond)
  if (a.report) clearTimeout(a.report)
  jouerAmorceBadge.arreter(fondu)
}

/** Lecture confirmée : amorce neutre, en attendant le résultat. */
export function amorcer() {
  terminerAttente(false)
  const cadre = cadreDeVisee()
  const a: Attente = {
    cadre,
    debut: Date.now(),
    plafond: setTimeout(() => attente === a && abandonner(), PLAFOND_AMORCE),
    report: null,
  }
  attente = a
  jouerAmorceBadge({ cadre })
}

/**
 * Résultat constaté : joue l'animation du cas, une seule fois par lecture, au plus tôt AMORCE_MIN après la lecture.
 * Sans lecture en attente, ne fait rien. Renvoie true si l'animation est jouée ou prévue.
 */
export function conclure(cas: Cas, options: { total?: number | null } = {}): boolean {
  const a = attente
  if (!a || a.report) return false
  const jouer = () => {
    if (attente !== a) return
    terminerAttente(true)
    jouerBadge({ cas, total: options.total, cadre: a.cadre })
  }
  const reste = AMORCE_MIN - (Date.now() - a.debut)
  if (reste > 0) {
    clearTimeout(a.plafond)
    a.report = setTimeout(jouer, reste)
  } else jouer()
  return true
}

/** Pas de résultat à célébrer (erreur, hors ligne, fermeture) : l'amorce s'efface, rien n'est annoncé. */
export function abandonner() {
  terminerAttente(true)
}
