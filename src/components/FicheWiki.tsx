import { useEffect, useState } from 'react'
import { ArrowLeft, CheckCircle2, Info, Flag, SearchCheck } from 'lucide-react'
import { api, ErreurAPI, NonAutorise } from '../api'
import type { FicheWiki as Fiche } from '../types'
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
  surNonAutorise,
  lectureSeule = false,
  libelleRetour = 'Retour au Wiki',
}: Props) {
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
            {fiche.je_possede && <span className="badge badge-possede"><CheckCircle2 size={13} /> Possédée</span>}
          </div>
          <div className="bandeau-info">
          <h2>{fiche.nom || 'Sans nom'}</h2>
          </div>
        </div>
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
      </div>
    </div>
  )
}

