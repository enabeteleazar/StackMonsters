import { useEffect, useState } from 'react'
import { ArrowLeft, CheckCircle2, Info, Flag, SearchCheck } from 'lucide-react'
import { api, ErreurAPI, NonAutorise } from '../api'
import { CATEGORIES, libelleStatut, REGIONS, STATUTS } from '../categories'
import { ChampSaveur, ChampVariante, ChampVolume } from './ChampsFiche'
import type { FicheWiki as Fiche, ModifFicheWiki } from '../types'
import PhotoWiki from './PhotoWiki'

type Props = {
  fiche: Fiche
  peutEditer: boolean
  surFermeture: () => void
  surEnregistree: (eanOriginal: string, f: Fiche) => void
  surSupprimee: (ean: string) => void
  surNonAutorise: () => void
  lectureSeule?: boolean
  libelleRetour?: string
}

export default function FicheWiki({
  fiche,
  peutEditer,
  surFermeture,
  surEnregistree,
  surSupprimee,
  surNonAutorise,
  lectureSeule = false,
  libelleRetour = 'Retour au Wiki',
}: Props) {
  const [edition, setEdition] = useState(false)
  const [rechercheOccupee, setRechercheOccupee] = useState(false)
  const [erreurRecherche, setErreurRecherche] = useState<string | null>(null)
  // Signalement d'une erreur (tous les comptes) et traitement des signalements (propriétaire).
  const [signalementOuvert, setSignalementOuvert] = useState(false)
  const [motif, setMotif] = useState('')
  const [etatSignalement, setEtatSignalement] = useState<{ ok: boolean; texte: string } | null>(null)
  const [signalementOccupe, setSignalementOccupe] = useState(false)

  const signaler = async () => {
    setSignalementOccupe(true)
    setEtatSignalement(null)
    try {
      await api.wikiSignaler(fiche.ean, motif.trim())
      setSignalementOuvert(false)
      setMotif('')
      setEtatSignalement({ ok: true, texte: 'Merci : ton signalement a été transmis.' })
    } catch (e) {
      if (e instanceof NonAutorise) surNonAutorise()
      else setEtatSignalement({
        ok: false,
        texte: e instanceof ErreurAPI && e.status === 429
          ? 'Trop de signalements pour le moment, réessaie plus tard.'
          : 'Signalement non envoyé, réessaie.',
      })
    } finally {
      setSignalementOccupe(false)
    }
  }

  /** Échanges : noter la canette comme recherchée, ou ne plus la chercher. */
  const basculerRecherche = async () => {
    setRechercheOccupee(true)
    setErreurRecherche(null)
    try {
      surEnregistree(fiche.ean, await api.wikiChercher(fiche.ean, !fiche.je_cherche))
    } catch (e) {
      if (e instanceof NonAutorise) surNonAutorise()
      else setErreurRecherche(
        e instanceof ErreurAPI && e.status === 409 ? 'Elle est déjà dans ta collection.' : 'Impossible pour le moment, réessaie avec le réseau.',
      )
    } finally {
      setRechercheOccupee(false)
    }
  }

  useEffect(() => {
    const touche = (e: KeyboardEvent) => {
      if (e.key === 'Escape') surFermeture()
    }
    window.addEventListener('keydown', touche)
    return () => window.removeEventListener('keydown', touche)
  }, [surFermeture])

  return (
    <div className={`verdict fiche-wiki${lectureSeule ? " fiche-lecture-seule" : ""}`} role="dialog" aria-modal="true" aria-label={fiche.nom || 'Fiche de canette'}>
      <div className="verdict-scroll">
        <div className="fiche-wiki-entete">
          <button type="button" className="fiche-wiki-retour" onClick={surFermeture}>
            <ArrowLeft size={21} /> Retour
          </button>
          <span className="fiche-wiki-categorie">{fiche.categorie || 'Monster'}</span>
        </div>
        <div className="fiche-wiki-hero">
          <div className="fiche-wiki-photo">
            <PhotoWiki ean={fiche.ean} version={fiche.photo} taille={34} legende="Pas de photo" publique={lectureSeule} simulerSansPhoto nom={fiche.nom || "Monster"} categorie={fiche.categorie || "Original"} />
            {fiche.je_possede && !edition && <span className="badge badge-possede"><CheckCircle2 size={13} /> Possédée</span>}
          </div>
          <div className="bandeau-info">
          <h2>{fiche.nom || 'Sans nom'}</h2>
          {peutEditer && fiche.provenance && (
            <p className="fiche-provenance">
              {fiche.provenance.cree ? `Créée le ${dateCourte(fiche.provenance.cree)}` : 'Créée'} —{' '}
              {SOURCES[fiche.provenance.source] ?? 'avant le suivi de la provenance'}
              {fiche.provenance.corrigee && ` · corrigée le ${dateCourte(fiche.provenance.corrigee)}`}
            </p>
          )}
          {peutEditer && fiche.codes.length > 0 && (
            <div className="autres-codes">
              <span>Autres codes-barres</span>
              {fiche.codes.map((code) => (
                <span key={code} className="autre-code">
                  {code}
                  <button disabled={codeOccupe} onClick={() => void retirerCode(code)} aria-label={`Retirer le code ${code}`}>
                    <X size={13} />
                  </button>
                </span>
              ))}
            </div>
          )}
          </div>
        </div>
        {edition ? (
          <Formulaire
            fiche={fiche}
            surAnnuler={() => setEdition(false)}
            surEnregistree={(f) => {
              surEnregistree(fiche.ean, f)
              setEdition(false)
            }}
            surNonAutorise={surNonAutorise}
          />
        ) : (
          <>
            {/* La saveur seule, puis toutes les autres informations réunies dans un seul bloc compact. */}
            <div className="fiche-infos">
              <dl>
                {(
                  [
                    ['Catégorie', fiche.categorie],
                    ['Pays d’origine', fiche.region],
                    ['Contenance', fiche.volume],
                    ['Variante', fiche.variante],
                    ['Statut', fiche.status],
                  ] as const
                ).map(([libelle, valeur]) => (
                  <div key={libelle}>
                    <dt>{libelle}</dt>
                    <dd>{valeur || 'Non renseigné'}</dd>
                  </div>
                ))}
              </dl>
            </div>

            <section className="fiche-description" aria-label="Description">
              <span className="etiquette"><Info size={15} /> Description</span>
              <p>{fiche.description?.trim() || 'Aucune description renseignée pour cette canette.'}</p>
            </section>

            {/* Bloc Échanges : seulement « Je la cherche », sans aucun compteur. Absent quand la canette est déjà
                dans la collection, ou quand le partage des doubles est désactivé dans les Réglages. */}
            {(!lectureSeule && fiche.partage_doubles !== false && !fiche.je_possede) && (
              <div className="fiche-echanges" role="region" aria-label="Échanges">
                <span className="etiquette">Échanges</span>
                <div className="fiche-echanges-ligne">
                  <button
                    className={`btn ${fiche.je_cherche ? 'btn-fantome' : 'btn-primaire'}`}
                    aria-pressed={!!fiche.je_cherche}
                    disabled={rechercheOccupee}
                    onClick={() => void basculerRecherche()}
                  >
                    <SearchCheck size={18} />
                    {fiche.je_cherche ? 'Je ne la cherche plus' : 'Je la cherche'}
                  </button>
                  {!peutEditer && (
                    <button
                      type="button"
                      className="fiche-signaler-rond"
                      aria-label="Signaler une erreur sur cette fiche"
                      title="Signaler une erreur"
                      onClick={() => { setSignalementOuvert(true); setEtatSignalement(null) }}
                    >
                      <Flag size={15} />
                    </button>
                  )}
                </div>
                {erreurRecherche && <p className="sous" role="alert">{erreurRecherche}</p>}
                {!peutEditer && signalementOuvert && (
                  <div className="fiche-signaler-form champs">
                    <div>
                      <label htmlFor="w-signalement">Quelle erreur as-tu repérée ?</label>
                      <textarea
                        id="w-signalement"
                        maxLength={500}
                        placeholder="Ex. : le volume est 355 ml, pas 500 ml."
                        value={motif}
                        onChange={(e) => setMotif(e.target.value)}
                      />
                    </div>
                    <button className="btn btn-primaire actions-principal" disabled={signalementOccupe || motif.trim().length < 3} onClick={() => void signaler()}>
                      {signalementOccupe ? 'Envoi…' : 'Envoyer le signalement'}
                    </button>
                    <button className="btn btn-fantome" onClick={() => setSignalementOuvert(false)}>Annuler</button>
                  </div>
                )}
                {!peutEditer && etatSignalement && (
                  <p className={etatSignalement.ok ? 'sous' : 'sous fiche-alerte'} role="status">{etatSignalement.texte}</p>
                )}
              </div>
            )}

            {!peutEditer && (lectureSeule || fiche.partage_doubles === false || fiche.je_possede) && (
              <div className="fiche-signaler fiche-signaler-seul">
                <button
                  type="button"
                  className="fiche-signaler-rond"
                  aria-label="Signaler une erreur sur cette fiche"
                  title="Signaler une erreur"
                  onClick={() => { setSignalementOuvert(true); setEtatSignalement(null) }}
                >
                  <Flag size={15} />
                </button>
                {signalementOuvert && (
                  <div className="fiche-signaler-form champs">
                    <div>
                      <label htmlFor="w-signalement">Quelle erreur as-tu repérée ?</label>
                      <textarea id="w-signalement" maxLength={500} placeholder="Ex. : le volume est 355 ml, pas 500 ml." value={motif} onChange={(e) => setMotif(e.target.value)} />
                    </div>
                    <button className="btn btn-primaire actions-principal" disabled={signalementOccupe || motif.trim().length < 3} onClick={() => void signaler()}>
                      {signalementOccupe ? 'Envoi…' : 'Envoyer le signalement'}
                    </button>
                    <button className="btn btn-fantome" onClick={() => setSignalementOuvert(false)}>Annuler</button>
                  </div>
                )}
                {etatSignalement && <p className={etatSignalement.ok ? 'sous' : 'sous fiche-alerte'} role="status">{etatSignalement.texte}</p>}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  )
}

function Formulaire({
  fiche,
  surAnnuler,
  surEnregistree,
  surNonAutorise,
}: {
  fiche: Fiche
  surAnnuler: () => void
  surEnregistree: (f: Fiche) => void
  surNonAutorise: () => void
}) {
  const [f, setF] = useState<ModifFicheWiki>({
    ean: fiche.ean,
    nom: fiche.nom,
    volume: fiche.volume,
    categorie: fiche.categorie,
    flavor: fiche.flavor,
    status: fiche.status,
    region: fiche.region,
    variante: fiche.variante ?? '',
    description: fiche.description,
  })
  const [occupe, setOccupe] = useState(false)
  const [erreur, setErreur] = useState<string | null>(null)
  const champ = <K extends keyof ModifFicheWiki>(k: K, v: ModifFicheWiki[K]) => setF((p) => ({ ...p, [k]: v }))

  const valider = async () => {
    setOccupe(true)
    setErreur(null)
    try {
      surEnregistree(await api.wikiModifier(fiche.ean, f))
    } catch (e) {
      if (e instanceof NonAutorise) surNonAutorise()
      else setErreur(e instanceof ErreurAPI ? `Enregistrement refusé — ${e.detail}` : 'Enregistrement impossible, réessaie.')
      setOccupe(false)
    }
  }

  return (
    <>
      <div className="champs">
        <div>
          <label htmlFor="w-ean">Code-barres</label>
          <input
            id="w-ean"
            value={f.ean}
            maxLength={64}
            required
            onChange={(e) => champ('ean', e.target.value.trim())}
          />
        </div>
        <div>
          <label htmlFor="w-nom">Nom</label>
          <input id="w-nom" value={f.nom} maxLength={200} onChange={(e) => champ('nom', e.target.value)} />
        </div>
        <div>
          <label htmlFor="w-volume">Volume</label>
          <ChampVolume id="w-volume" valeur={f.volume} surChange={(v) => champ('volume', v)} />
        </div>
        <div>
          <label htmlFor="w-categorie">Catégorie</label>
          <select
            id="w-categorie"
            value={f.categorie}
            onChange={(e) => champ('categorie', e.target.value)}
          >
            <option value="">Non renseignée</option>
            {CATEGORIES.map((categorie) => (
              <option key={categorie} value={categorie}>{categorie}</option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor="w-flavor">Saveur</label>
          <ChampSaveur id="w-flavor" valeur={f.flavor} surChange={(v) => champ('flavor', v)} />
        </div>
        <div>
          <label htmlFor="w-variante">Variante</label>
          <ChampVariante id="w-variante" valeur={f.variante} surChange={(v) => champ('variante', v)} />
        </div>
        <div>
          <label htmlFor="w-status">Status</label>
          <select
            id="w-status"
            value={f.status}
            onChange={(e) => champ('status', e.target.value)}
          >
            <option value="">Non renseigné</option>
            {STATUTS.map((status) => (
              <option key={status} value={status}>{libelleStatut(status)}</option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor="w-region">Pays</label>
          <select
            id="w-region"
            value={f.region}
            onChange={(e) => champ('region', e.target.value)}
          >
            <option value="">Non renseignée</option>
            {REGIONS.map((region) => (
              <option key={region} value={region}>{region}</option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor="w-description">Description</label>
          <textarea
            id="w-description"
            rows={7}
            value={f.description}
            maxLength={4000}
            onChange={(e) => champ('description', e.target.value)}
          />
        </div>
      </div>
      {erreur && (
        <p className="sous" role="alert">
          {erreur}
        </p>
      )}
      <div className="actions">
        <button className="btn btn-primaire actions-principal" disabled={occupe} onClick={valider}>
          {occupe ? 'Enregistrement…' : 'Enregistrer'}
        </button>
        <button className="btn btn-fantome" disabled={occupe} onClick={surAnnuler}>
          Annuler
        </button>
      </div>
    </>
  )
}
