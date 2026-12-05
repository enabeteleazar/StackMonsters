// Page « Nouveautés » (Réglages) : contenu tiré de CHANGELOG.md, inclus dans le bundle au build (?raw).
// Aucune double saisie : modifier CHANGELOG.md suffit. Le contenu est disponible hors ligne comme le reste de l'appli.
//
// Format lu (celui de CHANGELOG.md) :
//   texte d'introduction (avant la première version) ;
//   « ## 0.7.2 — date » : une version (« non publiée » dans la date : version jamais publiée ;
//   « en cours » : version en préparation, montrée à part, au-dessus de la dernière version publiée) ;
//   paragraphe sous la version : résumé ;
//   « ### Rubrique » ; « - élément » ; « - **Titre** : texte » ; « (#47) » : ticket ;
//   « ␣␣- détail » : sous-liste de l'élément précédent. Le reste (« --- », titre « # ») est ignoré.
//
// Rubrique « Coulisses… » : réservée à l'administration (règle produit). Le contenu n'est pas confidentiel,
// il est seulement masqué aux membres (voir pourLecteur) ; le statut d'admin vient du serveur (champ « proprietaire » de /api/auth/moi).
import changelog from '../CHANGELOG.md?raw'

export type TypeElement = 'nouveaute' | 'correction' | 'a-savoir' | 'coulisses'

export interface ElementNouveautes {
  type: TypeElement
  /** Texte en gras placé avant « : » dans CHANGELOG.md, s'il y en a un. */
  titre?: string
  /** Texte de l'élément ; peut contenir du gras Markdown (**…**). */
  texte: string
  details: string[]
  tickets: string[]
}

interface RubriqueNouveautes {
  titre: string
  type: TypeElement
  elements: ElementNouveautes[]
}

export interface VersionNouveautes {
  numero: string
  date: string
  /** Date lisible par les machines (élément <time>), quand la date du CHANGELOG en contient une. */
  dateIso?: string
  publiee: boolean
  /** Version en préparation (« ## 0.7.3 — en cours ») : ni publiée, ni « Dernière ». */
  enCours: boolean
  resume?: string
  rubriques: RubriqueNouveautes[]
}

export interface Nouveautes {
  intro?: string
  versions: VersionNouveautes[]
}

export const LIBELLES_TYPES: Record<TypeElement, string> = {
  nouveaute: 'Nouveauté',
  correction: 'Correction',
  'a-savoir': 'À savoir',
  coulisses: 'Coulisses',
}

const MOIS = ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre',
  'novembre', 'décembre']

function dateIso(date: string): string | undefined {
  const m = /(\d{1,2})\s+([a-zéû]+)\s+(\d{4})/i.exec(date)
  const mois = m ? MOIS.indexOf(m[2].toLowerCase()) + 1 : 0
  return m && mois ? `${m[3]}-${String(mois).padStart(2, '0')}-${m[1].padStart(2, '0')}` : undefined
}

const majuscule = (t: string) => t.charAt(0).toUpperCase() + t.slice(1)

/** Type d'une rubrique, d'après son titre. « Compatibilité » : information utile à tous, ni nouveauté ni correction. */
export function typeRubrique(titre: string): TypeElement {
  if (/^coulisses\b/i.test(titre)) return 'coulisses'
  if (/^compatibilit/i.test(titre)) return 'a-savoir'
  if (/^corrections?\b|fiabilit/i.test(titre)) return 'correction'
  return 'nouveaute'
}

function element(ligne: string, rubrique: TypeElement): ElementNouveautes {
  const tickets: string[] = []
  // Tickets : « (#47) » ou « (#3, #9) », en fin d'élément ou avant « : » ; inutiles aux membres, retirés du texte.
  const sansTickets = ligne
    .replace(/\s*\((#\d+(?:,\s*#\d+)*)\)/g, (_, t: string) => {
      tickets.push(...t.split(/,\s*/))
      return ''
    })
    .trim()
  const m = /^\*\*([^*]+)\*\*\s*:\s*(.+)$/.exec(sansTickets)
  const titre = m?.[1].trim()
  const texte = m ? majuscule(m[2].trim()) : sansTickets
  // Rubrique de nouveautés : un élément qui décrit un correctif reste une correction (ex. photo d'une fiche refusée).
  const type = rubrique === 'nouveaute' && /\bcorrig|n['’]est plus\b/i.test(sansTickets) ? 'correction' : rubrique
  return { type, titre, texte, details: [], tickets }
}

/** Lit CHANGELOG.md. Les versions restent dans l'ordre du fichier (la plus récente en premier). */
export function lireChangelog(md: string): Nouveautes {
  const versions: VersionNouveautes[] = []
  const intro: string[] = []
  let version: VersionNouveautes | undefined
  let rubrique: RubriqueNouveautes | undefined
  let dernier: ElementNouveautes | undefined

  for (const brute of md.split(/\r?\n/)) {
    const ligne = brute.trimEnd()
    let m: RegExpExecArray | null
    if ((m = /^##\s+(\S+)\s*(?:[—–-]\s*(.*))?$/.exec(ligne))) {
      const date = majuscule((m[2] ?? '').trim())
      const enCours = /en cours/i.test(date)
      version = {
        numero: m[1], date, dateIso: dateIso(date), publiee: !enCours && !/non publiée/i.test(date), enCours,
        rubriques: [],
      }
      versions.push(version)
      rubrique = undefined
      dernier = undefined
    } else if ((m = /^###\s+(.+)$/.exec(ligne)) && version) {
      const titre = m[1].trim()
      rubrique = { titre, type: typeRubrique(titre), elements: [] }
      version.rubriques.push(rubrique)
      dernier = undefined
    } else if ((m = /^\s{2,}[-*]\s+(.+)$/.exec(ligne)) && dernier) {
      dernier.details.push(m[1].trim())
    } else if ((m = /^[-*]\s+(.+)$/.exec(ligne)) && rubrique) {
      dernier = element(m[1].trim(), rubrique.type)
      rubrique.elements.push(dernier)
    } else if (ligne && !/^(#\s|---)/.test(ligne)) {
      // Paragraphe : introduction du fichier, ou résumé d'une version (avant sa première rubrique).
      if (!version) intro.push(ligne.trim())
      else if (!rubrique) version.resume = [version.resume, ligne.trim()].filter(Boolean).join(' ')
    }
  }
  return { intro: intro.join(' ') || undefined, versions }
}

/**
 * Contenu montré à un lecteur : un membre ne voit jamais les éléments « coulisses » (rubriques vidées retirées) ;
 * l'administrateur voit tout. Une version non publiée garde sa ligne (son résumé renvoie à la suivante).
 */
export function pourLecteur(n: Nouveautes, admin: boolean): Nouveautes {
  if (admin) return n
  return {
    ...n,
    versions: n.versions.map((v) => ({
      ...v,
      rubriques: v.rubriques
        .map((r) => ({ ...r, elements: r.elements.filter((e) => e.type !== 'coulisses') }))
        .filter((r) => r.elements.length > 0),
    })),
  }
}

export const nombreElements = (v: VersionNouveautes) => v.rubriques.reduce((n, r) => n + r.elements.length, 0)

export const NOUVEAUTES: Nouveautes = lireChangelog(changelog)
