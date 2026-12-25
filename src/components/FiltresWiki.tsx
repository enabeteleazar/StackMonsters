import { useEffect, useRef } from 'react'
import { Repeat2, SearchCheck, X } from 'lucide-react'
import { CATEGORIES, REGIONS, VARIANTES } from '../categories'
import type { TriWiki } from '../types'

/** Valeur du filtre de gamme pour les fiches sans catégorie (aucune catégorie ne porte ce nom). */
export const SANS_CATEGORIE = '__sans__'
/** Valeur du filtre de gamme pour les fiches au statut Nouveauté (30 jours), toutes catégories confondues. */
export const NOUVEAUTES = '__nouveautes__'

export const TRIS: { valeur: TriWiki; libelle: string }[] = [
  { valeur: 'pertinence', libelle: 'Pertinence' },
  { valeur: 'nom', libelle: 'Nom A → Z' },
  { valeur: 'recent', libelle: 'Plus récentes' },
]

export const libelleGamme = (g: string) => (g === SANS_CATEGORIE ? 'Sans catégorie' : g === NOUVEAUTES ? 'Nouveautés' : g)

export type Filtres = { gamme: string; region: string; variante: string; tri: TriWiki; jeCherche: boolean; doubles: boolean }

type Props = Filtres & {
  /** Nombre de canettes que le compte cherche (affiché sur le filtre « Je cherche »). */
  nbJeCherche: number
  /** Propriétaire : la gamme « Sans catégorie » est proposée. */
  proprietaire: boolean
  /** Nombre de fiches qui correspondent (mis à jour à chaque choix) ; null pendant le chargement. */
  total: number | null
  surChange: (f: Partial<Filtres>) => void
  surEffacer: () => void
  surFermeture: () => void
  /** Groupe « Échanges » (Je cherche, Doubles dispo) : affiché par défaut, masqué dans la Collection. */
  echanges?: boolean
  /** Tris proposés (par défaut ceux du Wiki). */
  tris?: { valeur: TriWiki; libelle: string }[]
  /** Gamme « Nouveautés » proposée (par défaut oui ; le statut n'existe que dans le Wiki). */
  nouveautes?: boolean
}

/** Une rangée de pastilles à choix unique (gamme, pays, variante, tri). */
function Choix({ titre, valeurs, valeur, libelle, surChoix }: {
  titre: string
  valeurs: readonly string[]
  valeur: string
  libelle: (v: string) => string
  surChoix: (v: string) => void
}) {
  return (
    <fieldset className="filtres-groupe">
      <legend>{titre}</legend>
      <div role="radiogroup" aria-label={titre}>
        {valeurs.map((v) => (
          <button key={v || 'tous'} type="button" role="radio" aria-checked={valeur === v} onClick={() => surChoix(v)}>
            {libelle(v)}
          </button>
        ))}
      </div>
    </fieldset>
  )
}

/** Panneau des filtres du Wiki, qui monte du bas de l'écran : gamme, pays, variante et tri. */
export default function FiltresWiki({
  gamme, region, variante, tri, jeCherche, doubles, nbJeCherche, proprietaire, total, surChange, surEffacer, surFermeture,
  echanges = true, tris = TRIS, nouveautes = true,
}: Props) {
  const panneauRef = useRef<HTMLElement>(null)

  useEffect(() => {
    const panneau = panneauRef.current
    if (!panneau) return

    const focusPrecedent = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const debordementPrecedent = document.body.style.overflow
    document.body.style.overflow = 'hidden'

    const selecteurFocus = 'button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
    const elementsFocusables = () => Array.from(panneau.querySelectorAll<HTMLElement>(selecteurFocus))
      .filter((element) => element.getAttribute('aria-hidden') !== 'true')

    const premier = elementsFocusables()[0]
    ;(premier ?? panneau).focus()

    const touche = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        surFermeture()
        return
      }
      if (e.key !== 'Tab') return

      const elements = elementsFocusables()
      if (!elements.length) {
        e.preventDefault()
        panneau.focus()
        return
      }

      const premierElement = elements[0]
      const dernierElement = elements[elements.length - 1]
      if (e.shiftKey && (document.activeElement === premierElement || !panneau.contains(document.activeElement))) {
        e.preventDefault()
        dernierElement.focus()
      } else if (!e.shiftKey && (document.activeElement === dernierElement || !panneau.contains(document.activeElement))) {
        e.preventDefault()
        premierElement.focus()
      }
    }

    window.addEventListener('keydown', touche)
    return () => {
      window.removeEventListener('keydown', touche)
      document.body.style.overflow = debordementPrecedent
      if (focusPrecedent?.isConnected) focusPrecedent.focus()
    }
  }, [surFermeture])

  return (
    <div className="filtres-fond" role="presentation" onClick={surFermeture}>
      <section
        ref={panneauRef}
        className="filtres-panneau"
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby="filtres-titre"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="filtres-tete">
          <h2 id="filtres-titre">Filtres</h2>
          <button type="button" className="filtres-fermer" aria-label="Fermer les filtres" onClick={surFermeture}>
            <X size={20} />
          </button>
        </div>

        <div className="filtres-corps">
          {echanges && (
            <fieldset className="filtres-groupe">
              <legend>Échanges</legend>
              <div className="filtres-bascules">
                <button type="button" aria-pressed={jeCherche} onClick={() => surChange({ jeCherche: !jeCherche })}>
                  <SearchCheck size={16} aria-hidden="true" />
                  Je cherche{nbJeCherche ? ` · ${nbJeCherche}` : ''}
                </button>
                <button type="button" aria-pressed={doubles} onClick={() => surChange({ doubles: !doubles })}>
                  <Repeat2 size={16} aria-hidden="true" />
                  Doubles dispo
                </button>
              </div>
            </fieldset>
          )}
          <Choix
            titre="Gamme"
            valeurs={['', ...(nouveautes ? [NOUVEAUTES] : []), ...CATEGORIES, ...(proprietaire ? [SANS_CATEGORIE] : [])]}
            valeur={gamme}
            libelle={(v) => (v ? libelleGamme(v) : 'Toutes')}
            surChoix={(v) => surChange({ gamme: v })}
          />
          <Choix
            titre="Pays"
            valeurs={['', ...REGIONS]}
            valeur={region}
            libelle={(v) => v || 'Tous'}
            surChoix={(v) => surChange({ region: v })}
          />
          <Choix
            titre="Variante"
            valeurs={['', ...VARIANTES]}
            valeur={variante}
            libelle={(v) => v || 'Toutes'}
            surChoix={(v) => surChange({ variante: v })}
          />
          <Choix
            titre="Tri"
            valeurs={tris.map((t) => t.valeur)}
            valeur={tri}
            libelle={(v) => tris.find((t) => t.valeur === v)?.libelle ?? v}
            surChoix={(v) => surChange({ tri: v as TriWiki })}
          />
        </div>

        <div className="filtres-actions">
          <button type="button" className="accueil-co-secondaire" onClick={surEffacer}>
            Effacer
          </button>
          <button type="button" className="filtres-voir" onClick={surFermeture}>
            {total === null ? 'Voir les résultats' : `Voir ${total} résultat${total > 1 ? 's' : ''}`}
          </button>
        </div>
      </section>
    </div>
  )
}
