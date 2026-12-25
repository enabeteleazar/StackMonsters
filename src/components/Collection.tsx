import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { BookOpen, Heart, PackageSearch, Search, SearchCheck, SlidersHorizontal, X } from 'lucide-react'
import { api, NonAutorise } from '../api'
import type { Canette, FicheWiki as Fiche } from '../types'
import { CATEGORIES, sansAccents } from '../categories'
import FicheWiki from './FicheWiki'
import FiltresWiki, { libelleGamme } from './FiltresWiki'
import PhotoWiki from './PhotoWiki'
import './Collection.css'

type Props = {
  canettes: Canette[]
  surOuvrir: (ean: string) => void
  surNonAutorise: () => void
  surWiki: () => void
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

function Collection({ canettes, surOuvrir, surNonAutorise, surWiki }: Props) {
  const [q, setQ] = useState('')
  const [tri, setTri] = useState<Tri>('recent')
  const [gamme, setGamme] = useState('')
  const [region, setRegion] = useState('')
  const [variante, setVariante] = useState('')
  const [filtresOuverts, setFiltresOuverts] = useState(false)
  const [rechercheOuverte, setRechercheOuverte] = useState(false)
  const [onglet, setOnglet] = useState<Onglet>('possedees')
  const [catalogue, setCatalogue] = useState<Fiche[] | null>(null)
  const [erreurCatalogue, setErreurCatalogue] = useState(false)
  const [recherchees, setRecherchees] = useState<Fiche[] | null>(null)
  const chargementRechercheesLance = useRef(false)
  const [erreurRecherchees, setErreurRecherchees] = useState(false)
  const [ouverte, setOuverte] = useState<string | null>(null)

  // Le catalogue du Wiki est partagé : seules les fiches publiques sont chargées.
  // Les photos sont ensuite demandées séparément et à la demande via PhotoWiki.
  const chargerCatalogue = useCallback(async () => {
    try {
      const toutes: Fiche[] = []
      for (let page = 1; ; page++) {
        const r = await api.wikiRecherche({ tri: 'nom', page, par_page: 60 })
        toutes.push(...r.fiches)
        if (page >= r.pages) break
      }
      setCatalogue(toutes)
      setErreurCatalogue(false)
    } catch (e) {
      if (e instanceof NonAutorise) surNonAutorise()
      else setErreurCatalogue(true)
    }
  }, [surNonAutorise])

  useEffect(() => {
    void chargerCatalogue()
  }, [chargerCatalogue])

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
    if (chargementRechercheesLance.current) return
    chargementRechercheesLance.current = true
    void chargerRecherchees()
  }, [chargerRecherchees])

  const fermer = useCallback(() => setOuverte(null), [])
  const ficheOuverte = ouverte
    ? (recherchees?.find((f) => f.ean === ouverte) ?? catalogue?.find((f) => f.ean === ouverte) ?? null)
    : null
  const cherchees = useMemo(
    () => recherchees?.filter((f) => f.je_cherche !== false || f.ean === ouverte) ?? null,
    [recherchees, ouverte],
  )
  const mots = useMemo(() => sansAccents(q).split(/\s+/).filter(Boolean), [q])

  const catalogueFiltre = useMemo(() => {
    const filtrees = (catalogue ?? []).filter((f) => correspond(f, mots, gamme, region, variante))
    return tri === 'nom' ? [...filtrees].sort((a, b) => a.nom.localeCompare(b.nom)) : filtrees
  }, [catalogue, mots, gamme, region, variante, tri])

  const rechercheesVues = useMemo(() => {
    const filtrees = (cherchees ?? []).filter((f) => correspond(f, mots, gamme, region, variante))
    return tri === 'nom' ? [...filtrees].sort((a, b) => a.nom.localeCompare(b.nom)) : filtrees
  }, [cherchees, mots, gamme, region, variante, tri])

  const possedees = useMemo(() => new Set(canettes.map((c) => c.ean)), [canettes])
  const totalCatalogue = catalogue?.length ?? 0
  const totalPossedees = catalogue?.filter((f) => possedees.has(f.ean)).length ?? canettes.length
  const progression = totalCatalogue ? Math.round((totalPossedees / totalCatalogue) * 100) : 0

  const cataloguePossedees = useMemo(
    () => catalogueFiltre.filter((f) => possedees.has(f.ean)),
    [catalogueFiltre, possedees],
  )

  const groupes = useMemo(() => {
    const parCategorie = new Map<string, Fiche[]>()
    for (const f of cataloguePossedees) {
      const categorie = f.categorie || 'Sans catégorie'
      const groupe = parCategorie.get(categorie) ?? []
      groupe.push(f)
      parCategorie.set(categorie, groupe)
    }
    const ordre = [
      ...CATEGORIES.filter((c) => parCategorie.has(c)),
      ...[...parCategorie.keys()].filter((c) => !CATEGORIES.includes(c as (typeof CATEGORIES)[number])).sort((a, b) => a.localeCompare(b)),
    ]
    return ordre.map((categorie) => {
      const fiches = parCategorie.get(categorie) ?? []
      return { categorie, fiches, possedees: fiches.filter((f) => possedees.has(f.ean)).length }
    })
  }, [cataloguePossedees, possedees])

  const effacerFiltres = () => {
    setGamme('')
    setRegion('')
    setVariante('')
    setTri('recent')
    setQ('')
  }
  const filtresActifs = !!(mots.length || gamme || region || variante || tri !== 'recent')
  const filtresSelectionnes = !!(gamme || region || variante || tri !== 'recent')
  const affichees = onglet === 'possedees' ? cataloguePossedees : rechercheesVues

  return (
    <section className="collec collection-alt">
      <div className="collection-alt-inner">
        <section className="collection-alt-hero">
          <div className="collection-alt-hero-copy">
            <h1>Ma <em>collection.</em></h1>
            <p>{onglet === 'recherchees' ? 'Les canettes que tu souhaites retrouver.' : 'Les canettes que tu possèdes, classées par catégorie.'}</p>
            <div className="collection-alt-total">
              <strong>{onglet === 'recherchees' ? (cherchees?.length ?? '—') : (catalogue ? `${totalPossedees}/${totalCatalogue}` : '—')}</strong>
              <span>{onglet === 'recherchees' ? 'CANETTES SOUHAITÉES' : `${progression}% DE LA COLLECTION`}</span>
            </div>
          </div>
          <img className="collection-alt-hero-mark" src="/images/logo-badge.svg" alt="" />
          <div className="collection-alt-actions" aria-label="Actions de collection">
            <button type="button" aria-label="Voir le Wiki complet" title="Voir le Wiki" onClick={surWiki}>
              <BookOpen size={20} />
            </button>
            <button type="button" className={onglet === 'recherchees' ? 'is-active' : ''} aria-label="Afficher mes souhaits" title="Souhaits" onClick={() => setOnglet(onglet === 'recherchees' ? 'possedees' : 'recherchees')}>
              <Heart size={20} />
              {cherchees && cherchees.length > 0 && <i>{cherchees.length}</i>}
            </button>
            <button type="button" className={rechercheOuverte ? 'is-active' : ''} aria-label="Ouvrir la recherche" title="Recherche" onClick={() => setRechercheOuverte(!rechercheOuverte)}>
              <Search size={20} />
            </button>
            <button type="button" className={filtresOuverts ? 'is-active' : ''} aria-label="Ouvrir les filtres" aria-pressed={filtresOuverts} title="Filtres" onClick={() => setFiltresOuverts(true)}>
              <SlidersHorizontal size={20} />
              {filtresSelectionnes && <i aria-label="Filtres sélectionnés" />}
            </button>
          </div>
        </section>

        {rechercheOuverte && (
          <div className="collection-alt-tools">
            <label className="collection-alt-search">
              <Search size={19} aria-hidden="true" />
              <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Rechercher une canette..." aria-label="Rechercher une canette" />
              {q && <button type="button" aria-label="Effacer la recherche" onClick={() => setQ('')}><X size={17} /></button>}
            </label>
          </div>
        )}

        <div className="collection-alt-results-head">
          <div><h2>{onglet === 'possedees' ? 'Ma collection par catégorie' : 'Ta liste de recherche'}</h2></div>
          <span>{catalogue === null && onglet === 'possedees' ? 'CHARGEMENT…' : `${affichees.length} RÉF.`}</span>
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
          catalogue === null ? (
            <p className="collection-alt-empty"><PackageSearch size={34} />{erreurCatalogue ? 'Catalogue indisponible. Vérifie la connexion puis réessaie.' : 'Chargement du catalogue partagé…'}</p>
          ) : groupes.length ? (
            <div className="wiki-categories collection-catalogue">
              {groupes.map((groupe) => (
                <section className="wiki-categorie" key={groupe.categorie}>
                  <h2>
                    <span>{groupe.categorie}</span>
                    <span className="wiki-categorie-compteur">{groupe.possedees}/{groupe.fiches.length}</span>
                  </h2>
                  <div className="wiki-categorie-canettes">
                    {groupe.fiches.map((f) => {
                      const possedee = possedees.has(f.ean)
                      return (
                        <button
                          key={f.ean}
                          type="button"
                          className={`wiki-canette${possedee ? ' is-owned' : ' is-missing'}`}
                          onClick={() => possedee ? surOuvrir(f.ean) : setOuverte(f.ean)}
                          aria-label={`${f.nom || 'Canette sans nom'} — ${possedee ? 'dans ta collection' : 'à découvrir'}`}
                          title={f.nom}
                        >
                          <PhotoWiki ean={f.ean} version={f.photo} />
                        </button>
                      )
                    })}
                  </div>
                </section>
              ))}
            </div>
          ) : (
            <p className="collection-alt-empty"><PackageSearch size={34} />Aucune canette ne correspond à ces critères.</p>
          )
        ) : rechercheesVues.length ? (
          <div className="collection-alt-grid">
            {rechercheesVues.map((f) => (
              <button className="collection-alt-card" key={f.ean} onClick={() => setOuverte(f.ean)}>
                <span className="collection-alt-card-art">
                  <PhotoWiki ean={f.ean} version={f.photo} taille={20} />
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
          libelleRetour="Retour à la collection"
          surFermeture={fermer}
          surNonAutorise={surNonAutorise}
          surEnregistree={(eanOriginal, maj) => {
            setRecherchees((liste) => liste?.map((f) => (f.ean === eanOriginal ? { ...f, ...maj } : f)) ?? null)
            setCatalogue((liste) => liste?.map((f) => (f.ean === eanOriginal ? { ...f, ...maj } : f)) ?? null)
          }}
        />
      )}
    </section>
  )
}

export default memo(Collection)
