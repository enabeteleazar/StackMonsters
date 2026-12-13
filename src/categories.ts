cat src/categories.ts\
export const CATEGORIES = [\
&#x20; 'Monster Original',
&#x20; 'Monster Energy (Core)',
&#x20; 'Juiced/Punch Monster',
&#x20; 'Monster Ultra',
&#x20; 'Celebrity Collab',
&#x20; 'Java Monster (Coffee)',
&#x20; 'Monster Nitro',
&#x20; 'Monster Reserve',
&#x20; 'Nasty Beast Hard Tea (6%)',
&#x20; 'Rehab Monster (Tea)',
&#x20; 'Beast Tea Hard Tea (6%)',
&#x20; 'Blind Lemon Hard 6% Lemonade',
&#x20; 'The Beast Unleashed (6%)',
&#x20; 'The Beast Perfect 10',
&#x20; 'Caffè Monster (Glass Bottle)',
&#x20; 'Espresso Monster',
&#x20; 'X-Presso / Espresso',
&#x20; 'Dragon Iced Tea',
&#x20; 'Dragon Tea',
&#x20; 'Extra Strength / Nitrous',
&#x20; 'Hitman / Shooter',
&#x20; 'Hydro / Super Sport / Hydro Sport',
&#x20; 'Super Fuel',
&#x20; 'MAXX',
&#x20; 'Monster Energy (Flavors)',
&#x20; 'Muscle Monster (Protein Shake)',
&#x20; 'Mutant',
&#x20; 'Limited Edition (Regional)',
&#x20; 'Special / Limited',
&#x20; 'Tour Water',
&#x20; 'Killer Brew',
&#x20; 'Asia',

] as const

/** Autres mots qui désignent une catégorie dans un nom de canette (« Juice Monster » → Juiced). */
const SYNONYMES: Record<string, (typeof CATEGORIES)[number]> = { juice: 'Juiced' }

/** Minuscules sans accents (NFD) : « États-Unis » → « etats-unis ». Partagée par la recherche et les filtres. */
export const sansAccents = (texte: string) => texte.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()

/**
 * Catégorie mentionnée dans le nom d'une canette, en mot entier, sans tenir compte des majuscules ni des accents :
 * « Monster Energy Ultra White » → Ultra, « Juice Monster Mango Loco » → Juiced. Si plusieurs catégories sont
 * citées, la première dans le nom l'emporte. Une catégorie de plusieurs mots (« Killer Brew ») doit être citée
 * en entier, dans l'ordre. Chaîne vide si aucune n'est citée.
 */
export function categorieDuNom(nom: string): string {
  const mots = sansAccents(nom).split(/[^a-z0-9]+/).filter(Boolean)
  for (let i = 0; i < mots.length; i++) {
    const trouvee =
      CATEGORIES.find((c) => {
        const motsCategorie = sansAccents(c).split(' ')
        return motsCategorie.every((m, j) => mots[i + j] === m)
      }) ?? SYNONYMES[mots[i]]
    if (trouvee) return trouvee
  }
  return ''
}

export const REGIONS = ['Global', 'US', 'Canada', 'Europe', 'Europe/Aus', 'US/Global', 'Japan'] as const

/** Variante d'une référence (valeurs contrôlées : mêmes que VARIANTES dans api/index.py). */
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
