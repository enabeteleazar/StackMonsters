/**
 * Carte du résultat de scan (SM-035), logique sans interface, testée par Vitest (carteScan.test.ts).
 *
 * Le scan n'écrit plus rien : il affiche une carte, et seul un appui sur « Ajouter » (canette nouvelle) ou
 * « Ajouter quand même » (canette déjà possédée) enregistre quelque chose. « Ignorer » ne fait aucune requête.
 * Le premier appui prend un verrou synchrone : les appuis suivants sont ignorés tant que la requête n'a pas échoué
 * (après un succès, l'écran change). Le serveur garde la même règle (PUT ?nouvelle=1, PATCH avec « attendu »).
 */
import { CANETTE_VIDE, type Canette, type FicheWiki } from './types'

export type CasCarte = 'nouvelle' | 'possedee'

/** Verrou pris au premier appui, avant tout rendu React (un état React n'empêche pas deux appuis rapprochés). */
export type Verrou = { prendre: () => boolean; liberer: () => void; readonly pris: boolean }

export function creerVerrou(): Verrou {
  let pris = false
  return {
    prendre: () => {
      if (pris) return false
      pris = true
      return true
    },
    liberer: () => {
      pris = false
    },
    get pris() {
      return pris
    },
  }
}

export type Issue<T> = { statut: 'ignore' } | { statut: 'ok'; valeur: T } | { statut: 'echec'; erreur: unknown }

/**
 * Lance l'action seulement si le verrou est libre. Succès : le verrou reste pris (l'écran passe à la suite).
 * Échec : il est libéré, l'utilisateur peut décider de nouveau.
 */
export async function decider<T>(verrou: Verrou, action: () => Promise<T>): Promise<Issue<T>> {
  if (!verrou.prendre()) return { statut: 'ignore' }
  try {
    return { statut: 'ok', valeur: await action() }
  } catch (erreur) {
    verrou.liberer()
    return { statut: 'echec', erreur }
  }
}

/** Réponse 409 du serveur : la canette est déjà possédée, ou sa quantité a changé. La carte est alors relue. */
export function estConflit(e: unknown): boolean {
  return typeof e === 'object' && e !== null && (e as { status?: unknown }).status === 409
}

/** Canette à ajouter depuis une fiche du Wiki (la photo de la fiche est jointe au moment de l'ajout seulement). */
export function canetteDepuisFiche(fiche: FicheWiki): Canette {
  return {
    ...CANETTE_VIDE(fiche.ean),
    nom: fiche.nom,
    volume: fiche.volume,
    categorie: fiche.categorie,
    flavor: fiche.flavor,
    status: fiche.status,
    region: fiche.region,
    variante: fiche.variante,
  }
}

/** Canette qui n'est plus (ou pas) dans la collection : on repart d'une proposition d'ajout neutre (nb 1, sans état). */
export function commeNouvelle(c: Canette): Canette {
  const { ean, nom, volume, categorie, flavor, status, region } = c
  return { ...CANETTE_VIDE(ean), nom, volume, categorie, flavor, status, region, variante: c.variante ?? '' }
}

type Identite = Pick<Canette, 'categorie' | 'volume' | 'flavor' | 'region'> & { variante?: string }

/**
 * Identification affichée sous le nom : « Monster » et la gamme (le modèle n'a pas de champ marque), puis le volume,
 * la variante, la saveur et la région quand elles sont connues. Valeurs vides et répétitions écartées.
 */
export function identification(c: Identite): { marque: string; details: string[] } {
  const gamme = c.categorie.trim()
  const marque = gamme && !/^monster\b/i.test(gamme) ? `Monster · ${gamme}` : gamme || 'Monster'
  const details: string[] = []
  for (const v of [c.volume, c.variante ?? '', c.flavor, c.region]) {
    const t = v.trim()
    if (t && !details.some((d) => d.toLowerCase() === t.toLowerCase()) && t.toLowerCase() !== gamme.toLowerCase())
      details.push(t)
  }
  return { marque, details }
}

export function libelles(cas: CasCarte, nb: number): { badge: string | null; quantite: string | null; principal: string } {
  if (cas === 'nouvelle') return { badge: null, quantite: null, principal: 'Ajouter' }
  return {
    badge: 'Déjà dans ta collection',
    quantite: `${nb} exemplaire${nb > 1 ? 's' : ''}`,
    principal: 'Ajouter quand même',
  }
}

/** Notification après un ajout validé. */
export function messageAjout(cas: CasCarte, nom: string, total: number, etat?: string): string {
  const n = nom || 'Canette'
  if (cas === 'possedee') return `Exemplaire ajouté · ${n} × ${total}`
  return etat ? `Ajoutée à ta collection · ${etat}` : `Ajoutée à ta collection · ${n}`
}
