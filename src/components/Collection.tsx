import { memo, useCallback, useEffect, useMemo, useState } from 'react'
import { ChevronRight, PackageSearch, Search, SearchCheck, SlidersHorizontal, X } from 'lucide-react'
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

function Collection({ canettes, surOuvrir, surNonAutorise }: Props) {
  const [q, setQ] = useState('')
  const [tri, setTri] = useState<Tri>('recent')
  const [gamme, setGamme] = useState('')
  const [region, setRegion] = useState('')
  const [variante, setVariante] = useState('')
  const [filtresOuverts, setFiltresOuverts] = useState(false)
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
    void chargerRecherchees()
  }, [chargerRecherchees, canettes.length])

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
    const filtrees = canettes.filter((c) => correspond(c, mots, gamme, region, variante))
    return filtrees.sort((a, b) => (tri === 'nom' ? a.nom.localeCompare(b.nom) : b.ajout.localeCompare(a.ajout)))
  }, [canettes, mots, gamme, region, variante, tri])

  const effacerFiltres = () => {
    setGamme('')
    setRegion('')
    setVariante('')
    setTri('recent')
    setQ('')
  }
  const filtresActifs = !!(mots.length || gamme || region || variante || tri !== 'recent')
  const affichees = onglet === 'possedees' ? vues : rechercheesVues
  const nombre = onglet === 'possedees' ? canettes.length : (cherchees?.length ?? 0)

  return (
    <section className="collec collection-alt">
      <div className="collection-alt-inner">
        <div className="collection-alt-hero">
          <div className="collection-alt-hero-copy">
            <span className="collection-alt-eyebrow">TON UNIVERS MONSTER</span>
            <h1>Ma <em>collection</em></h1>
            <p>Retrouve, explore et organise toutes tes canettes au même endroit.</p>
            <div className="collection-alt-total">
              <strong>{nombre}</strong>
              <span>{nombre > 1 ? 'CANETTES' : 'CANETTE'} {onglet === 'recherchees' ? 'RECHERCHÉE(S)' : 'DANS TA COLLECTION'}</span>
            </div>
          </div>
          <div className="collection-alt-hero-mark" aria-hidden="true">
            <img src="/images/logo-badge.svg" alt="" />
          </div>
        </div>

        <div className="collection-alt-tabs" role="tablist" aria-label="Partie de la collection">
          <button role="tab" aria-selected={onglet === 'possedees'} onClick={() => setOnglet('possedees')}>
            Mes canettes <b>{canettes.length}</b>
          </button>
          <button role="tab" aria-selected={onglet === 'recherchees'} onClick={() => setOnglet('recherchees')}>
            <SearchCheck size={16} aria-hidden="true" /> Mes recherches <b>{cherchees?.length ?? '…'}</b>
          </button>
        </div>

        <div className="collection-alt-tools">
          <label className="collection-alt-search">
            <Search size={20} aria-hidden="true" />
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Rechercher une canette..." aria-label="Rechercher une canette" />
            {q && <button type="button" aria-label="Effacer la recherche" onClick={() => setQ('')}><X size={17} /></button>}
          </label>
          <button className={filtresActifs ? 'collection-alt-filter is-active' : 'collection-alt-filter'} onClick={() => setFiltresOuverts(true)}>
            <SlidersHorizontal size={17} /> Filtres
            {(gamme || region || variante) && <i />}
          </button>
        </div>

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
            <p className="collection-alt-empty"><PackageSearch size={34} />{canettes.length ? 'Aucune canette ne correspond à ces critères.' : 'Ta collection est encore vide. Scanne ta première canette pour commencer.'}</p>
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
