import { memo, useCallback, useEffect, useRef, useState } from 'react'
import { BookOpen, Flag, Loader2, Plus, Search, SearchCheck, ShieldQuestion, SlidersHorizontal, WifiOff, X } from 'lucide-react'
import { api, NonAutorise } from '../api'
import { CATEGORIES, categorieDuNom } from '../categories'
import { estCodeInterne, normaliserCodeBarres } from '../codeBarres'
import type { FicheWiki as Fiche, ResultatRechercheWiki, TriWiki } from '../types'
import FicheWiki from './FicheWiki'
import FiltresWiki, { libelleGamme, NOUVEAUTES, SANS_CATEGORIE, TRIS } from './FiltresWiki'
import PhotoWiki from './PhotoWiki'
import './Collection.css'
import PropositionWiki from './PropositionWiki'

type Props = {
  surNonAutorise: () => void
}

type TypeCode = 'reel' | 'genere' | 'autre'

const LIBELLES_CODE: Record<TypeCode, string> = {
  reel: 'Code-barres réel',
  genere: 'Code-barres généré',
  autre: 'Autre texte',
}

/** Vert : vrai code-barres ; orange : code interne « 20… » tiré du nom ; rouge : tout autre texte. */
function typeCode(ean: string): TypeCode {
  if (estCodeInterne(ean)) return 'genere'
  return normaliserCodeBarres(ean) ? 'reel' : 'autre'
}

/**
 * Catalogue global : toutes les canettes répertoriées, tous comptes confondus. La recherche, les filtres,
 * le tri et la pagination se font côté serveur (le catalogue peut compter beaucoup de fiches).
 */
function Wiki({ surNonAutorise }: Props) {
  const [resultat, setResultat] = useState<ResultatRechercheWiki | null>(null)
  const [fiches, setFiches] = useState<Fiche[]>([])
  const [erreur, setErreur] = useState(false)
  const [chargement, setChargement] = useState(false)
  const [q, setQ] = useState('')
  const [qEnvoyee, setQEnvoyee] = useState('')
  const [gamme, setGamme] = useState('')
  const [region, setRegion] = useState('')
  const [variante, setVariante] = useState('')
  const [tri, setTri] = useState<TriWiki>('pertinence')
  // Propriétaire : n'afficher que les fiches qui ont des erreurs signalées.
  const [signaleesSeules, setSignaleesSeules] = useState(false)
  // Échanges : mes canettes recherchées, ou celles dont quelqu'un a des doubles.
  const [jeChercheSeules, setJeChercheSeules] = useState(false)
  const [doublesSeules, setDoublesSeules] = useState(false)
  // Propriétaire : n'afficher que les fiches à vérifier (créées par des membres).
  const [aVerifierSeules, setAVerifierSeules] = useState(false)
  const [propositionOuverte, setPropositionOuverte] = useState(false)
  const [filtresOuverts, setFiltresOuverts] = useState(false)
  const [rechercheOuverte, setRechercheOuverte] = useState(false)
  const [ouverte, setOuverte] = useState<string | null>(null)
  const requeteEnCours = useRef(0)
  // Fiches modifiées ici (« Je la cherche », modification, suppression) pendant qu'une recherche était en cours : la
  // réponse de cette recherche a pu être calculée avant la modification. Elle est corrigée avec ces versions locales
  // (K-04 : sinon « Je ne la cherche plus » revenait à « Je la cherche »). Clé : EAN d'origine ; null : supprimée.
  // numero : dernière recherche lancée au moment de la modification (les suivantes la voient déjà).
  const majLocales = useRef(new Map<string, { numero: number; fiche: Fiche | null }>())
  const corrigerResultat = (numero: number, recues: Fiche[]): Fiche[] => {
    if (majLocales.current.size === 0) return recues
    const corrigees: Fiche[] = []
    for (const f of recues) {
      const m = majLocales.current.get(f.ean)
      if (!m || m.numero < numero) corrigees.push(f)
      else if (m.fiche) corrigees.push({ ...f, ...m.fiche })
    }
    return corrigees
  }

  // La saisie part au serveur après une courte pause, pas à chaque touche.
  useEffect(() => {
    const t = window.setTimeout(() => setQEnvoyee(q.trim()), 250)
    return () => window.clearTimeout(t)
  }, [q])

  const charger = useCallback(
    async (page: number) => {
      const numero = ++requeteEnCours.current
      setChargement(true)
      setErreur(false)
      try {
        const r = await api.wikiRecherche({
          q: qEnvoyee,
          ...(gamme === SANS_CATEGORIE
            ? { sans_categorie: true }
            : gamme === NOUVEAUTES
              ? { nouveautes: true }
              : { categorie: gamme }),
          region, variante, tri, page, signalees: signaleesSeules, a_verifier: aVerifierSeules,
          je_cherche: jeChercheSeules, doubles: doublesSeules,
        })
        if (numero !== requeteEnCours.current) return // une recherche plus récente a pris le relais
        const recues = corrigerResultat(numero, r.fiches)
        // Les recherches suivantes partiront après toutes les modifications notées : plus rien à corriger.
        majLocales.current.clear()
        setResultat(r)
        setFiches((avant) => (page === 1 ? recues : [...avant, ...recues]))
      } catch (e) {
        if (numero !== requeteEnCours.current) return
        if (e instanceof NonAutorise) surNonAutorise()
        else setErreur(true)
      } finally {
        if (numero === requeteEnCours.current) setChargement(false)
      }
    },
    [qEnvoyee, gamme, region, variante, tri, signaleesSeules, aVerifierSeules, jeChercheSeules, doublesSeules, surNonAutorise],
  )

  useEffect(() => {
    void charger(1)
  }, [charger])

  const peutEditer = resultat?.peut_editer ?? false
  const effacerFiltres = () => {
    setGamme('')
    setRegion('')
    setVariante('')
    setTri('pertinence')
    setJeChercheSeules(false)
    setDoublesSeules(false)
  }
  const filtresActifs = !!(qEnvoyee || gamme || region || variante || tri !== 'pertinence' || signaleesSeules || aVerifierSeules || jeChercheSeules || doublesSeules)
  const fiche = ouverte ? (fiches.find((f) => f.ean === ouverte) ?? null) : null
  const fermer = useCallback(() => setOuverte(null), [])
  const toutEffacer = () => {
    setQ('')
    setGamme('')
    setRegion('')
    setVariante('')
    setSignaleesSeules(false)
    setAVerifierSeules(false)
    setJeChercheSeules(false)
    setDoublesSeules(false)
  }

  // Présentation par catégorie : les fiches restent issues de la recherche serveur et gardent leur ordre.
  const groupes = (() => {
    const parCategorie = new Map<string, Fiche[]>()
    for (const f of fiches) {
      const categorie = f.categorie?.trim() || categorieDuNom(f.nom) || 'Monster Original'
      const groupe = parCategorie.get(categorie) ?? []
      groupe.push(f)
      parCategorie.set(categorie, groupe)
    }
    const ordre = [
      ...CATEGORIES.filter((c) => parCategorie.has(c)),
      ...[...parCategorie.keys()].filter((c) => !CATEGORIES.includes(c as (typeof CATEGORIES)[number])).sort((a, b) => a.localeCompare(b)),
    ]
    return ordre.map((categorie) => ({ categorie, fiches: parCategorie.get(categorie)! }))
  })()

  return (
    <section className="collec collection-alt">
      <div className="collection-alt-inner">
        <section className="collection-alt-hero">
          <div className="collection-alt-hero-copy">
            <h1>Le <em>Wiki.</em></h1>
            <p>Toutes les canettes Monster réunies au même endroit.</p>
            <div className="collection-alt-total">
              <strong>{resultat ? resultat.total_catalogue : '—'}</strong>
              <span>RÉFÉRENCES AU CATALOGUE</span>
            </div>
          </div>
          <img className="collection-alt-hero-mark" src="/images/logo-badge.svg" alt="" />
          <div className="collection-alt-actions" aria-label="Actions du Wiki">
            <button type="button" className={rechercheOuverte ? 'is-active' : ''} aria-label="Ouvrir la recherche" title="Recherche" onClick={() => setRechercheOuverte(!rechercheOuverte)}>
              <Search size={20} />
            </button>
            <button type="button" className={filtresOuverts ? 'is-active' : ''} aria-label="Ouvrir les filtres" aria-pressed={filtresOuverts} title="Filtres" onClick={() => setFiltresOuverts(true)}>
              <SlidersHorizontal size={20} />
              {!!(gamme || region || variante || tri !== 'pertinence' || jeChercheSeules || doublesSeules) && <i aria-label="Filtres sélectionnés" />}
            </button>
          </div>
        </section>

        {rechercheOuverte && (
          <div className="collection-alt-tools">
            <label className="collection-alt-search">
              <Search size={19} aria-hidden="true" />
              <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Rechercher une canette..." aria-label="Rechercher une canette dans le Wiki" />
              {q && <button type="button" aria-label="Effacer la recherche" onClick={() => setQ('')}><X size={17} /></button>}
            </label>
          </div>
        )}

        {filtresActifs && (
          <>
            <div aria-hidden="true" style={{ display: 'block', width: '100%', height: 24, minHeight: 24, flex: '0 0 24px' }} />
            <div className="collection-alt-active-filters">
            <span>Filtres actifs</span>
            {gamme && <button onClick={() => setGamme('')}>{libelleGamme(gamme)} <X size={13} /></button>}
            {region && <button onClick={() => setRegion('')}>{region} <X size={13} /></button>}
            {variante && <button onClick={() => setVariante('')}>{variante} <X size={13} /></button>}
            {tri !== 'pertinence' && <button onClick={() => setTri('pertinence')}>{TRIS.find((t) => t.valeur === tri)?.libelle ?? tri} <X size={13} /></button>}
            {qEnvoyee && <button onClick={() => setQ('')}>Recherche <X size={13} /></button>}
            <button className="collection-alt-clear" onClick={toutEffacer}>Tout effacer</button>
            </div>
          </>
        )}

        {peutEditer && (resultat?.a_verifier ?? 0) > 0 && (
          <button
            className={`wiki-signalees wiki-a-verifier${aVerifierSeules ? ' actif' : ''}`}
            aria-pressed={aVerifierSeules}
            onClick={() => setAVerifierSeules((v) => !v)}
          >
            <ShieldQuestion size={16} />
            {resultat!.a_verifier} fiche{resultat!.a_verifier > 1 ? 's' : ''} à vérifier
            <span>{aVerifierSeules ? 'Tout afficher' : 'Voir'}</span>
          </button>
        )}

        {peutEditer && (resultat?.signalees ?? 0) > 0 && (
          <button
            className={`wiki-signalees${signaleesSeules ? ' actif' : ''}`}
            aria-pressed={signaleesSeules}
            onClick={() => setSignaleesSeules((v) => !v)}
          >
            <Flag size={16} />
            {resultat!.signalees} fiche{resultat!.signalees > 1 ? 's' : ''} signalée{resultat!.signalees > 1 ? 's' : ''}
            <span>{signaleesSeules ? 'Tout afficher' : 'Voir'}</span>
          </button>
        )}

        {erreur && (
          <div className="collec-vide">
            <WifiOff size={34} />
            Le Wiki a besoin de la connexion.
            <button className="accueil-co-secondaire wiki-reessayer" onClick={() => void charger(1)}>
              Réessayer
            </button>
          </div>
        )}

        {!erreur && resultat === null && <p className="collec-vide">Chargement du Wiki…</p>}

        {!erreur && resultat &&
          (fiches.length ? (
            <>

              {/* Provenance des codes-barres : réservée au propriétaire, comme les codes eux-mêmes. */}
              {peutEditer && (
                <p className="legende-codes" aria-hidden="true">
                  {(['reel', 'genere', 'autre'] as const).map((t) => (
                    <span key={t}>
                      <span className={`point-code point-code-${t}`} />
                      {LIBELLES_CODE[t]}
                    </span>
                  ))}
                </p>
              )}
              <div className="wiki-categories">
                {groupes.map((groupe) => (
                  <section className="wiki-categorie" key={groupe.categorie}>
                    <h2>
                      <span>{groupe.categorie}</span>
                      <span className="wiki-categorie-compteur">{groupe.fiches.length}</span>
                    </h2>
                    <div className="wiki-categorie-canettes">
                      {groupe.fiches.map((f) => (
                        <button
                          key={f.ean}
                          type="button"
                          className={`wiki-canette wiki-carte ${f.je_possede ? 'est-possede' : 'est-non-possede'}`}
                          onClick={() => setOuverte(f.ean)}
                          aria-label={`Voir la fiche ${f.nom || 'Sans nom'}`}
                        >
                          <span className="wiki-photo">
                            <PhotoWiki
                              ean={f.ean}
                              version={f.photo}
                              simulerSansPhoto
                              nom={f.nom || 'Monster'}
                              categorie={f.categorie || groupe.categorie}
                            />
                            {f.status === 'Nouveauté' && <span className="bandeau-nouveaute">Nouveauté</span>}
                            {peutEditer && f.moderation === 'en_attente' && <span className="badge-moderation">À vérifier</span>}
                            {peutEditer && f.moderation === 'refusee' && <span className="badge-moderation refusee">Refusée</span>}
                            {!peutEditer && f.en_verification && <span className="badge-moderation verification">En cours de vérification</span>}
                            {f.je_cherche && (
                              <span className="wiki-cherche" role="img" aria-label="Tu la cherches">
                                <SearchCheck size={13} />
                              </span>
                            )}
                            {!!f.signalements?.length && (
                              <span className="wiki-signale" role="img" aria-label="Erreur signalée">
                                <Flag size={12} />
                              </span>
                            )}
                            {peutEditer && (
                              <span
                                className={`point-code point-code-${typeCode(f.ean)}`}
                                title={LIBELLES_CODE[typeCode(f.ean)]}
                                role="img"
                                aria-label={LIBELLES_CODE[typeCode(f.ean)]}
                              />
                            )}
                          </span>
                          <span className="wiki-nom">{f.nom || 'Sans nom'}</span>
                        </button>
                      ))}
                    </div>
                  </section>
                ))}
              </div>
              {resultat.page < resultat.pages && (
                <button
                  className="accueil-co-secondaire wiki-plus"
                  disabled={chargement}
                  onClick={() => void charger(resultat.page + 1)}
                >
                  {chargement ? <Loader2 size={18} className="anim-tourne" /> : null}
                  Afficher plus ({resultat.total - fiches.length} restante{resultat.total - fiches.length > 1 ? 's' : ''})
                </button>
              )}
            </>
          ) : resultat.total_catalogue === 0 ? (
            <p className="collec-vide">
              <BookOpen size={34} />
              Le Wiki est vide pour l'instant : il se remplit avec les canettes ajoutées à l'application.
            </p>
          ) : (
            <div className="collec-vide wiki-vide">
              <BookOpen size={34} />
              <span>
                {jeChercheSeules && !qEnvoyee && !gamme && !region && !variante && !doublesSeules
                  ? 'Tu ne cherches aucune canette pour l’instant : ouvre une fiche et touche « Je la cherche ».'
                  : 'Aucune canette ne correspond à cette recherche.'}
              </span>
              {resultat.suggestions.length > 0 && (
                <div className="wiki-suggestions">
                  <span>Tu cherchais :</span>
                  {resultat.suggestions.map((nom) => (
                    <button key={nom} onClick={() => setQ(nom)}>
                      {nom}
                    </button>
                  ))}
                </div>
              )}
              {filtresActifs && (
                <button className="accueil-co-secondaire wiki-reessayer" onClick={toutEffacer}>
                  Effacer la recherche et les filtres
                </button>
              )}
            </div>
          ))}
      </div>

      {/* Proposer une canette : bouton rond flottant, au-dessus de la barre de navigation. */}
      <button className="wiki-fab" aria-label="Proposer une canette" title="Proposer une canette" onClick={() => setPropositionOuverte(true)}>
        <Plus size={26} />
      </button>

      {filtresOuverts && (
        <FiltresWiki
          gamme={gamme}
          region={region}
          variante={variante}
          tri={tri}
          jeCherche={jeChercheSeules}
          doubles={doublesSeules}
          nbJeCherche={resultat?.je_cherche ?? 0}
          proprietaire={peutEditer}
          total={chargement ? null : (resultat?.total ?? null)}
          surChange={(f) => {
            if (f.gamme !== undefined) setGamme(f.gamme)
            if (f.region !== undefined) setRegion(f.region)
            if (f.variante !== undefined) setVariante(f.variante)
            if (f.tri !== undefined) setTri(f.tri)
            if (f.jeCherche !== undefined) setJeChercheSeules(f.jeCherche)
            if (f.doubles !== undefined) setDoublesSeules(f.doubles)
          }}
          surEffacer={effacerFiltres}
          surFermeture={() => setFiltresOuverts(false)}
        />
      )}

      {propositionOuverte && (
        <PropositionWiki
          proprietaire={peutEditer}
          surFermeture={() => setPropositionOuverte(false)}
          surProposee={() => void charger(1)}
          surNonAutorise={surNonAutorise}
        />
      )}

      {fiche && (
        <FicheWiki
          fiche={fiche}
          surFermeture={fermer}
          surNonAutorise={surNonAutorise}
          surEnregistree={(eanOriginal, maj) => {
            // Une modification par le propriétaire ne renvoie pas les marques du compte : on garde les précédentes.
            majLocales.current.set(eanOriginal, { numero: requeteEnCours.current, fiche: maj })
            setFiches((liste) => liste.map((f) => (f.ean === eanOriginal ? { ...f, ...maj } : f)))
            setOuverte(maj.ean)
          }}
        />
      )}
    </section>
  )
}

// Mémorisée (P-F-11) : les rendus de App (message temporaire, relectures) ne la recalculent plus si ses props
// n'ont pas changé.
export default memo(Wiki)
