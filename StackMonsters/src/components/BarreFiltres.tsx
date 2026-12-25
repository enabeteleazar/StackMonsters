import { Search, SlidersHorizontal, X } from 'lucide-react'

/** Filtre actif, affiché en pastille sous la recherche ; « retirer » l'annule seul. */
export type Pastille = { cle: string; libelle: string; retirer: () => void }

type Props = {
  q: string
  surSaisie: (q: string) => void
  /** Attribut name du champ (le navigateur garde une saisie par champ). */
  nom: string
  libelle: string
  pastilles: Pastille[]
  surOuvrirFiltres: () => void
  surEffacer: () => void
}

/**
 * Recherche, bouton Filtres et pastilles des filtres actifs, communs à la Collection et au Wiki (D-05, 0.7.3) :
 * une seule mise en page pour les deux écrans. La barre se colle en haut de l'écran quand on fait défiler.
 */
export default function BarreFiltres({ q, surSaisie, nom, libelle, pastilles, surOuvrirFiltres, surEffacer }: Props) {
  return (
    <>
      {/* Recherche et bouton Filtres, collés en haut de l'écran quand on fait défiler. */}
      <div className="wiki-barre">
        <label className="collec-recherche wiki-recherche">
          <Search size={18} />
          <input
            value={q}
            name={nom}
            type="search"
            onChange={(e) => surSaisie(e.target.value)}
            placeholder="Nom, saveur, pays, gamme, code"
            aria-label={libelle}
          />
        </label>
        <button
          className={`wiki-filtres${pastilles.length ? ' actif' : ''}`}
          aria-haspopup="dialog"
          aria-label={pastilles.length ? `Filtres, ${pastilles.length} actif${pastilles.length > 1 ? 's' : ''}` : 'Filtres'}
          onClick={surOuvrirFiltres}
        >
          <SlidersHorizontal size={18} />
          <span>Filtres</span>
          {!!pastilles.length && <b>{pastilles.length}</b>}
        </button>
      </div>
      {!!pastilles.length && (
        <div className="wiki-pastilles" aria-label="Filtres actifs">
          {pastilles.map((p) => (
            <button key={p.cle} onClick={p.retirer} aria-label={`Retirer le filtre ${p.libelle}`}>
              {p.libelle}
              <X size={14} aria-hidden="true" />
            </button>
          ))}
          {pastilles.length > 1 && (
            <button className="wiki-pastilles-effacer" onClick={surEffacer}>
              Tout effacer
            </button>
          )}
        </div>
      )}
    </>
  )
}
