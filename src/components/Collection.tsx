import { memo, useCallback, useEffect, useMemo, useState } from 'react'
import { ChevronRight, Heart, PackageSearch, Search, SearchCheck, SlidersHorizontal, X } from 'lucide-react'
import { api, NonAutorise } from '../api'
import type { Canette, FicheWiki as Fiche } from '../types'
import { sansAccents } from '../categories'
import FicheWiki from './FicheWiki'
import FiltresWiki, { libelleGamme } from './FiltresWiki'
import PhotoWiki from './PhotoWiki'
import './Collection.css'

type Props = {
  canettes: Canette[]
  surOuvrir: (ean: string) => void
  surNonAutorise: () => void
  visiteur?: boolean
}

type Onglet = 'possedees' | 'recherchees'
type Tri = 'recent' | 'nom'

const TRIS: { valeur: Tri; libelle: string }[] = [
  { valeur: 'recent', libelle: 'Récentes' },
  { valeur: 'nom', libelle: 'A → Z' },
]

type Filtrable = { nom: string; ean: string; flavor?: string; categorie: string; region: string; variante?: string }

function correspond(c: Filtrable, mots: string[], gamme: string, region: string, variante: string) {
  if (gamme && c.categorie !== gamme) return false
  if (region && c.region !== region) return false
  if (variante && (c.variante || 'Standard') !== variante) return false
  const texte = sansAccents([c.nom, c.flavor, c.region, c.categorie, c.ean].filter(Boolean).join(' '))
  return mots.every((m) => texte.includes(m))
}

const CANETTES_DEMO: Canette[] = [
  {
    ean: '5060166690000', nom: 'Monster Energy Original', volume: '500 ml',
    categorie: 'Energy', flavor: 'Original', status: '', region: 'Europe',
    etat: 'Exemple', nb: 1, notes: '', photo: null, photo_version: null,
    ajout: '2026-01-01T00:00:00.000Z',
  },
  {
    ean: '5060166690512', nom: 'Monster Energy Ultra White', volume: '500 ml',
    categorie: 'Ultra', flavor: 'White', status: '', region: 'Europe',
    etat: 'Exemple', nb: 1, notes: '', photo: null, photo_version: null,
    ajout: '2026-01-02T00:00:00.000Z',
  },
]

function Collection({ canettes, surOuvrir, surNonAutorise, visiteur = false }: Props) {
  const canettesAffichees = visiteur ? CANETTES_DEMO : canettes;
  const [q, setQ] = useState('')
  const [tri, setTri] = useState<Tri>('recent')
  const [gamme, setGamme] = useState('')
  const [region, setRegion] = useState('')
  const [variante, setVariante] = useState('')
  const [filtresOuverts, setFiltresOuverts] = useState(false)
  const [rechercheOuverte, setRechercheOuverte] = useState(false)
  const [onglet, setOnglet] = useState<Onglet>('possedees')
  const [recherchees, setRecherchees] = useState<Fiche[] | null>(null)
  const [erreurRecherchees, setErreurRecherchees] = useState(false)
  const [ouverte, setOuverte] = useState<string | null>(null)

  const chargerRecherchees = useCallback(async () => {
    try {
      const toutes: Fiche[] = []
      for (let page = 1; ; page++) {
        const r = await api.wikiRecherche({ je_cherche: true, tri: 'recent', page, par_page: 60 })
        toutes.push(...r.fiches)
        if (page >= r.pages) break
      }
      setRecherchees(toutes)
      setErreurRecherchees(false)
    } catch (e) {
      if (e instanceof NonAutorise) surNonAutorise()
      else setErreurRecherchees(true)
    }
  }, [surNonAutorise])

  useEffect(() => {
    if (!visiteur) void chargerRecherchees()
  }, [chargerRecherchees, canettes.length, visiteur])

  const fermer = useCallback(() => setOuverte(null), [])
  const ficheOuverte = ouverte ? (recherchees?.find((f) => f.ean === ouverte) ?? null) : null
  const cherchees = useMemo(
    () => recherchees?.filter((f) => f.je_cherche !== false || f.ean === ouverte) ?? null,
    [recherchees, ouverte],
  )
  const mots = useMemo(() => sansAccents(q).split(/\\s+/).filter(Boolean), [q])

  const rechercheesVues = useMemo(() => {
    const filtrees = (cherchees ?? []).filter((f) => correspond(f, mots, gamme, region, variante))
    return tri === 'nom' ? [...filtrees].sort((a, b) => a.nom.localeCompare(b.nom)) : filtrees
  }, [cherchees, mots, gamme, region, variante, tri])

  const vues = useMemo(() => {
    const filtrees = canettesAffichees.filter((c) => correspond(c, mots, gamme, region, variante))
    return filtrees.sort((a, b) => (tri === 'nom' ? a.nom.localeCompare(b.nom) : b.ajout.localeCompare(a.ajout)))
  }, [canettesAffichees, mots, gamme, region, variante, tri])

  const effacerFiltres = () => {
    setGamme('')
    setRegion('')
    setVariante('')
    setTri('recent')
    setQ('')
  }
  const filtresActifs = !!(mots.length || gamme || region || variante || tri !== 'recent')
  const affichees = onglet === 'possedees' ? vues : rechercheesVues
  const gammesDisponibles = useMemo(() => {
    const source = onglet === 'possedees' ? canettesAffichees : (cherchees ?? [])
    return [...new Set(source.map((c) => c.categorie).filter(Boolean))].sort((a, b) => libelleGamme(a).localeCompare(libelleGamme(b)))
  }, [canettesAffichees, cherchees, onglet])

  return (
    <section className="collec collection-alt">
      <div className="collection-alt-inner">
        <section className="collection-alt-hero">
          <div className="collection-alt-hero-copy">
            <span className="collection-alt-eyebrow">STACKMONSTERS / TON ESPACE</span>
            <h1>Ma <em>collection.</em></h1>
            <p>{onglet === 'recherchees' ? 'Les canettes que tu souhaites retrouver.' : 'Toutes tes canettes réunies au même endroit.'}</p>
            <div className="collection-alt-total">
              <strong>{onglet === 'recherchees' ? (visiteur ? 0 : (cherchees?.length ?? '—')) : canettesAffichees.length}</strong>
              <span>{onglet === 'recherchees' ? 'CANETTES SOUHAITÉES' : 'CANETTES COLLECTIONNÉES'}</span>
            </div>
          </div>
          <img className="collection-alt-hero-mark" src="/images/logo-badge.svg" alt="" />
          <div className="collection-alt-actions" aria-label="Actions de collection">
            <button type="button" className={onglet === 'recherchees' ? 'is-active' : ''} aria-label="Afficher mes souhaits" title="Souhaits" onClick={() => setOnglet(onglet === 'recherchees' ? 'possedees' : 'recherchees')}>
              <Heart size={20} />
              {cherchees && cherchees.length > 0 && <i>{cherchees.length}</i>}
            </button>
            <button type="button" className={rechercheOuverte ? 'is-active' : ''} aria-label="Ouvrir la recherche" title="Recherche" onClick={() => setRechercheOuverte(!rechercheOuverte)}>
              <Search size={20} />
            </button>
            <button type="button" className={filtresOuverts ? 'is-active' : ''} aria-label="Ouvrir les filtres" title="Filtres" onClick={() => setFiltresOuverts(true)}>
              <SlidersHorizontal size={20} />
              {(gamme || region || variante) && <i />}
            </button>
          </div>
        </section>

        <div className="collection-alt-quick-filters" aria-label="Filtres rapides par gamme">
          <button type="button" className={!gamme ? 'is-active' : ''} aria-pressed={!gamme} onClick={() => setGamme('')}>Toutes</button>
          {gammesDisponibles.map((g) => (
            <button type="button" key={g} className={gamme === g ? 'is-active' : ''} aria-pressed={gamme === g} onClick={() => setGamme(gamme === g ? '' : g)}>{libelleGamme(g)}</button>
          ))}
        </div>

        {rechercheOuverte && (
          <div className="collection-alt-tools">
            <label className="collection-alt-search">
              <Search size={19} aria-hidden="true" />
              <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Rechercher une canette..." aria-label="Rechercher une canette" />
              {q && <button type="button" aria-label="Effacer la recherche" onClick={() => setQ('')}><X size={17} /></button>}
              <button type="button" aria-label="Fermer la recherche" onClick={() => { setRechercheOuverte(false); setQ('') }}><X size={17} /></button>
            </label>
          </div>
        )}

        <div className="collection-alt-results-head">
          <div>
            <span className="collection-alt-eyebrow">BIBLIOTHÈQUE PERSONNELLE</span>
            <h2>{onglet === 'possedees' ? 'Tes canettes' : 'Ta liste de recherche'}</h2>
          </div>
          <span>{affichees.length} résultat{affichees.length > 1 ? 's' : ''}</span>
        </div>

        {filtresActifs && (
          <div className="collection-alt-active-filters">
            <span>Filtres actifs</span>
            {gamme && <button onClick={() => setGamme('')}>{libelleGamme(gamme)} <X size={13} /></button>}
            {region && <button onClick={() => setRegion('')}>{region} <X size={13} /></button>}
            {variante && <button onClick={() => setVariante('')}>{variante} <X size={13} /></button>}
            {tri !== 'recent' && <button onClick={() => setTri('recent')}>A → Z <X size={13} /></button>}
            {mots.length > 0 && <button onClick={() => setQ('')}>Recherche <X size={13} /></button>}
            <button className="collection-alt-clear" onClick={effacerFiltres}>Tout effacer</button>
          </div>
        )}

        {onglet === 'possedees' ? (
          vues.length ? (
            <div className="collection-alt-grid">
              {vues.map((c) => (
                <button className="collection-alt-card" key={c.ean} onClick={() => surOuvrir(c.ean)}>
                  <span className="collection-alt-card-art">
                    <PhotoWiki source="collection" ean={c.ean} version={c.photo_version} taille={20} />
                    {c.categorie && <span className="collection-alt-badge">{libelleGamme(c.categorie)}</span>}
                    <span className="collection-alt-card-arrow"><ChevronRight size={19} /></span>
                  </span>
                  <span className="collection-alt-card-info">
                    <strong>{c.nom || 'Sans nom'}</strong>
                    <span>{[c.volume, c.flavor].filter(Boolean).join(' · ') || c.ean}</span>
                    <small>{c.nb > 1 ? `${c.nb} exemplaires` : c.etat || 'Dans ta collection'}</small>
                  </span>
                </button>
              ))}
            </div>
          ) : (
            <p className="collection-alt-empty"><PackageSearch size={34} />{canettesAffichees.length ? 'Aucune canette ne correspond à ces critères.' : 'Ta collection est encore vide. Scanne ta première canette pour commencer.'}</p>
          )
        ) : rechercheesVues.length ? (
          <div className="collection-alt-grid">
            {rechercheesVues.map((f) => (
              <button className="collection-alt-card" key={f.ean} onClick={() => setOuverte(f.ean)}>
                <span className="collection-alt-card-art">
                  <PhotoWiki ean={f.ean} version={f.photo} taille={20} />
                  {f.categorie && <span className="collection-alt-badge">{libelleGamme(f.categorie)}</span>}
                  <span className="collection-alt-card-arrow"><ChevronRight size={19} /></span>
                </span>
                <span className="collection-alt-card-info">
                  <strong>{f.nom || 'Sans nom'}</strong>
                  <span>{[f.volume, f.flavor].filter(Boolean).join(' · ') || f.ean}</span>
                  <small>{f.variante || 'Canette recherchée'}</small>
                </span>
              </button>
            ))}
          </div>
        ) : (
          <p className="collection-alt-empty"><SearchCheck size={34} />{erreurRecherchees && recherchees === null ? 'Liste des canettes recherchées indisponible hors ligne.' : cherchees === null ? 'Chargement…' : cherchees.length ? 'Aucune canette ne correspond à ces critères.' : 'Aucune canette recherchée. Dans le Wiki, ouvre une fiche et touche « Je la cherche ».'}</p>
        )}
      </div>

      {filtresOuverts && (
        <FiltresWiki
          gamme={gamme}
          region={region}
          variante={variante}
          tri={tri}
          jeCherche={false}
          doubles={false}
          nbJeCherche={0}
          proprietaire={false}
          echanges={false}
          nouveautes={false}
          tris={TRIS}
          total={affichees.length}
          surChange={(f) => {
            if (f.gamme !== undefined) setGamme(f.gamme)
            if (f.region !== undefined) setRegion(f.region)
            if (f.variante !== undefined) setVariante(f.variante)
            if (f.tri !== undefined) setTri(f.tri as Tri)
          }}
          surEffacer={effacerFiltres}
          surFermeture={() => setFiltresOuverts(false)}
        />
      )}
      {ficheOuverte && (
        <FicheWiki
          fiche={ficheOuverte}
          peutEditer={false}
          surFermeture={fermer}
          surNonAutorise={surNonAutorise}
          surEnregistree={(eanOriginal, maj) =>
            setRecherchees((liste) => liste?.map((f) => (f.ean === eanOriginal ? { ...f, ...maj } : f)) ?? null)
          }
          surSupprimee={(ean) => {
            setRecherchees((liste) => liste?.filter((f) => f.ean !== ean) ?? null)
            setOuverte(null)
          }}
        />
      )}
    </section>
  )
}

export default memo(Collection)
