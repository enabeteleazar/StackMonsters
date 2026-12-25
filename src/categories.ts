export const CATEGORIES = [
  'Monster Original',
  'Monster Energy (Core)',
  'Juiced/Punch Monster',
  'Monster Ultra',
  'Celebrity Collab',
  'Java Monster (Coffee)',
  'Monster Nitro',
  'Monster Reserve',
  'Nasty Beast Hard Tea (6%)',
  'Rehab Monster (Tea)',
  'Beast Tea Hard Tea (6%)',
  'Blind Lemon Hard 6% Lemonade',
  'The Beast Unleashed (6%)',
  'The Beast Perfect 10',
  'Caffè Monster (Glass Bottle)',
  'Espresso Monster',
  'X-Presso / Espresso',
  'Dragon Iced Tea',
  'Dragon Tea',
  'Extra Strength / Nitrous',
  'Hitman / Shooter',
  'Hydro / Super Sport / Hydro Sport',
  'Super Fuel',
  'MAXX',
  'Monster Energy (Flavors)',
  'Muscle Monster (Protein Shake)',
  'Mutant',
  'Limited Edition (Regional)',
  'Special / Limited',
  'Tour Water',
  'Killer Brew',
  'Asia',
] as const

/** Autres mots qui désignent une catégorie dans un nom de canette. */
const SYNONYMES: Record<string, string> = {
  juice: 'Juiced/Punch Monster',
  juiced: 'Juiced/Punch Monster',
  ultra: 'Monster Ultra',
  rehab: 'Rehab Monster (Tea)',
  java: 'Java Monster (Coffee)',
  'killer brew': 'Killer Brew',
}

/** Normalise les accents et la casse pour les recherches. */
export function sansAccents(texte: string): string {
  return texte.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
}

/** Détecte la première catégorie reconnue dans le nom d'une canette. */
export function categorieDuNom(nom: string): string {
  const texte = sansAccents(nom).replace(/-/g, ' ')
  if (!texte.trim()) return ''

  const correspondances: { categorie: string; position: number }[] = []

  for (const [synonyme, categorie] of Object.entries(SYNONYMES)) {
    let position = texte.indexOf(synonyme)

    while (position !== -1) {
      const avant = position === 0 ? '' : texte[position - 1]
      const apres = texte[position + synonyme.length] ?? ''
      const caractereMot = /[a-z0-9]/

      if (!caractereMot.test(avant) && !caractereMot.test(apres)) {
        correspondances.push({ categorie, position })
        break
      }

      position = texte.indexOf(synonyme, position + 1)
    }
  }

  correspondances.sort((a, b) => a.position - b.position)
  return correspondances[0]?.categorie ?? ''
}

export const REGIONS = ['Global', 'US', 'Canada', 'Europe', 'Europe/Aus', 'US/Global', 'Japan'] as const

/** Variante d'une référence (valeurs contrôlées, mêmes que VARIANTES dans api/index.py). */
export const VARIANTES = ['Standard', 'Zero Sugar', 'Shot', 'Édition limitée', 'Collaboration'] as const

/** Volumes les plus courants, en ml ; « Autre » permet de saisir un nombre. */
export const VOLUMES_COURANTS = [250, 355, 443, 473, 500, 550, 568, 710] as const

/** Longueur maximale d'une saveur : les détails vont dans la description. */
export const SAVEUR_MAX = 60

/** Volume en ml d'une valeur « 500 ml » (ou « 500 »), null si illisible ou vide. */
export function volumeEnMl(volume: string): number | null {
  const m = /^\s*(\d{2,4})\s*(ml)?\s*$/i.exec(volume)
  return m ? Number(m[1]) : null
}

/**
 * Variante d'après le nom d'une canette, dans cet ordre : « … Shot » → Shot, « Zero » → Zero Sugar, collaboration
 * connue (VR46, Lando Norris, McLaren, « … X … ») → Collaboration, « Limited » ou « Édition limitée » → Édition
 * limitée, sinon Standard. Chaîne vide tant qu'il n'y a pas de nom (mêmes règles que les migrations 14 et 15).
 */
export function varianteDuNom(nom: string): string {
  const n = sansAccents(nom)
  if (!n.trim()) return ''
  if (/\bshots?\b/.test(n)) return 'Shot'
  if (/\bzero\b/.test(n)) return 'Zero Sugar'
  if (/\b(vr46|rossi|lando|norris|mclaren)\b/.test(n) || /\s[x×]\s/.test(n)) return 'Collaboration'
  if (/\b(limited|limitee)\b/.test(n)) return 'Édition limitée'
  return 'Standard'
}

export const STATUTS = ['Active', 'Stop', 'Nouveauté'] as const

/** « Nouveauté » est réservée au propriétaire, depuis la fiche du Wiki. */
export const STATUTS_COLLECTION = STATUTS.filter((s) => s !== 'Nouveauté')

/** Libellé d'un statut dans les listes de choix. */
export const libelleStatut = (status: string) => (status === 'Nouveauté' ? 'Nouveauté (30 jours)' : status)
