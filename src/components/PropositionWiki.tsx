import { useEffect, useState } from 'react'
import { Camera as CameraIcon, CheckCircle2, X } from 'lucide-react'
import { api, ErreurAPI, NonAutorise } from '../api'
import { CATEGORIES, categorieDuNom, REGIONS, varianteDuNom } from '../categories'
import { ChampSaveur, ChampVariante, ChampVolume } from './ChampsFiche'
import { normaliserCodeBarres } from '../codeBarres'
import { reduirePhoto } from '../photo'
import { SuggestionsNom, useSuggestionsNom } from './SuggestionsNom'
import type { FicheWiki, PropositionWiki as Proposition } from '../types'

type Props = {
  /** Vrai pour le propriétaire : sa proposition est acceptée d'emblée. */
  proprietaire: boolean
  surFermeture: () => void
  surProposee: (fiche: FicheWiki) => void
  surNonAutorise: () => void
}

const VIDE: Proposition = { ean: '', nom: '', volume: '', categorie: '', flavor: '', region: '', variante: '', photo: null }

/** Nom proche renvoyé seul par la recherche (« Mango Loko » → « Mango Loco ») : présenté comme une fiche sans détail. */
const ficheDuNom = (nom: string): FicheWiki => ({
  ean: `nom:${nom}`, nom, volume: '', categorie: '', flavor: '', status: '', region: '', variante: '', description: '',
  photo: null, codes: [],
})

/**
 * Proposer une canette au catalogue partagé, sans l'ajouter à sa collection. La fiche reste « à vérifier »
 * jusqu'à la décision du propriétaire. Les fiches au nom proche sont montrées avant l'envoi (doublons).
 */
export default function PropositionWiki({ proprietaire, surFermeture, surProposee, surNonAutorise }: Props) {
  const [p, setP] = useState<Proposition>(VIDE)
  const [categorieChoisie, setCategorieChoisie] = useState(false)
  const [varianteChoisie, setVarianteChoisie] = useState(false)
  const [proches, setProches] = useState<FicheWiki[]>([])
  const [doublon, setDoublon] = useState<string | null>(null)
  const [erreur, setErreur] = useState<string | null>(null)
  const [occupe, setOccupe] = useState(false)
  const [envoyee, setEnvoyee] = useState<FicheWiki | null>(null)
  const champ = <K extends keyof Proposition>(k: K, v: Proposition[K]) => setP((avant) => ({ ...avant, [k]: v }))

  // Fiches déjà présentes au nom proche : montrées pendant la saisie pour éviter un doublon.
  useEffect(() => {
    const nom = p.nom.trim()
    if (nom.length < 3) {
      setProches([])
      return
    }
    const t = window.setTimeout(() => {
      // Résultats de la recherche, ou à défaut les noms proches (« Mango Loko » → « Mango Loco »).
      api
        .wikiRecherche({ q: nom })
        .then((r) =>
          setProches(
            r.fiches.length
              ? r.fiches.slice(0, 3).map((f) => ({ ...f, nom: f.nom || 'Sans nom' }))
              : r.suggestions.map(ficheDuNom),
          ),
        )
        .catch(() => setProches([]))
    }, 300)
    return () => window.clearTimeout(t)
  }, [p.nom])

  // Suggestions de fiches proches sous le champ de nom.
  const listeNom = useSuggestionsNom('p-nom-suggestions', p.nom, proches, () => {})

  useEffect(() => {
    const touche = (e: KeyboardEvent) => e.key === 'Escape' && !e.defaultPrevented && surFermeture()
    window.addEventListener('keydown', touche)
    return () => window.removeEventListener('keydown', touche)
  }, [surFermeture])

  const codeInvalide = !!p.ean.trim() && normaliserCodeBarres(p.ean.trim()) === null

  const envoyer = async (confirmer = false) => {
    setOccupe(true)
    setErreur(null)
    try {
      const fiche = await api.wikiProposer({ ...p, ean: p.ean.trim(), confirmer_doublon: confirmer })
      setEnvoyee(fiche)
      surProposee(fiche)
    } catch (e) {
      if (e instanceof NonAutorise) surNonAutorise()
      else if (e instanceof ErreurAPI && e.status === 409 && e.detail.startsWith('doublon probable')) {
        setDoublon(e.detail.replace(/^doublon probable\s*:\s*/, ''))
      } else setErreur(e instanceof ErreurAPI ? e.detail : 'Proposition non envoyée, réessaie.')
    } finally {
      setOccupe(false)
    }
  }

  return (
    <div className="verdict proposition-canette" role="dialog" aria-modal="true" aria-label="Proposer une canette">
      <button className="btn-icone fermer" onClick={surFermeture} aria-label="Fermer"><X size={20} /></button>
      <div className="verdict-scroll proposition-canette-scroll">
        <header className="collection-alt-hero proposition-hero">
          <div className="collection-alt-hero-copy">
            <h1>Proposer une <em>canette.</em></h1>
            <p>Ajoute une nouvelle référence au Wiki Monster.</p>
            <div className="collection-alt-total">
              <strong>03</strong>
              <span>ÉTAPES POUR CONTRIBUER</span>
            </div>
          </div>
          <img className="collection-alt-hero-mark" src="/images/logo-badge.svg" alt="" />
        </header>

        {envoyee ? (
          <div className="proposition-succes">
            <span className="proposition-succes-icone"><CheckCircle2 size={32} /></span>
            <span className="proposition-kicker">PROPOSITION ENREGISTRÉE</span>
            <h3>{envoyee.nom}</h3>
            <p>{envoyee.moderation === 'acceptee' ? 'La canette a été ajoutée au Wiki.' : 'Merci ! La fiche va être vérifiée avant sa publication.'}</p>
            <button className="btn btn-primaire actions-principal" onClick={surFermeture}>Retour au Wiki</button>
          </div>
        ) : (
          <>
            <section className="proposition-section">
              <div className="proposition-section-titre"><span>01</span><div><h3>Identification</h3><p>Les informations essentielles</p></div></div>
              <div className="proposition-champ">
                <label htmlFor="p-nom">Nom de la canette <b>*</b></label>
                <input id="p-nom" maxLength={200} placeholder="Ex. Monster Mango Loco" value={p.nom}
                  onChange={(e) => {
                    const nom=e.target.value
                    champ('nom',nom); setDoublon(null)
                    if(!categorieChoisie) champ('categorie',categorieDuNom(nom))
                    if(!varianteChoisie) champ('variante',varianteDuNom(nom))
                  }} {...listeNom.champ} />
                <SuggestionsNom liste={listeNom.liste} detail={(fiche) => fiche.volume} informative />
                <small>Indique le nom tel qu’il apparaît sur la canette.</small>
              </div>
              <div className="proposition-champ">
                <label htmlFor="p-ean">Code-barres <span>FACULTATIF</span></label>
                <input id="p-ean" inputMode="numeric" maxLength={64} placeholder="EAN à 8 ou 13 chiffres" value={p.ean} onChange={(e)=>champ('ean',e.target.value)} />
              </div>
            </section>

            <section className="proposition-section">
              <div className="proposition-section-titre"><span>02</span><div><h3>Caractéristiques</h3><p>Aide à identifier précisément la référence</p></div></div>
              <div className="proposition-grille">
                <div className="proposition-champ"><label htmlFor="p-categorie">Catégorie</label>
                  <select id="p-categorie" value={p.categorie} onChange={(e)=>{setCategorieChoisie(true);champ('categorie',e.target.value)}}>
                    <option value="">Non renseignée</option>{CATEGORIES.map((x)=><option key={x} value={x}>{x}</option>)}
                  </select>
                </div>
                <div className="proposition-champ"><label htmlFor="p-region">Pays</label>
                  <select id="p-region" value={p.region} onChange={(e)=>champ('region',e.target.value)}>
                    <option value="">Non renseigné</option>{REGIONS.map((x)=><option key={x} value={x}>{x}</option>)}
                  </select>
                </div>
                <div className="proposition-champ proposition-large"><label htmlFor="p-saveur">Saveur</label>
                  <ChampSaveur id="p-saveur" valeur={p.flavor} surChange={(v)=>champ('flavor',v)} />
                </div>
                <div className="proposition-champ"><label htmlFor="p-volume">Volume</label>
                  <ChampVolume id="p-volume" valeur={p.volume} surChange={(v)=>champ('volume',v)} />
                </div>
                <div className="proposition-champ"><label htmlFor="p-variante">Variante</label>
                  <ChampVariante id="p-variante" valeur={p.variante} surChange={(v)=>{setVarianteChoisie(true);champ('variante',v)}} />
                </div>
              </div>
            </section>

            <section className="proposition-section">
              <div className="proposition-section-titre"><span>03</span><div><h3>Photo de référence</h3><p>Une photo nette aide la communauté</p></div></div>
              <label className="proposition-photo" htmlFor="p-photo">
                {p.photo ? <img src={p.photo} alt="Aperçu de la canette" /> : <span className="proposition-photo-icone"><CameraIcon size={25}/></span>}
                <span className="proposition-photo-texte"><b>{p.photo ? 'Photo ajoutée' : 'Ajouter une photo'}</b><small>{p.photo ? 'Toucher pour remplacer' : 'Prends la canette de face · facultatif'}</small></span>
                <span className="proposition-photo-action">{p.photo ? 'MODIFIER' : 'AJOUTER'}</span>
                <input id="p-photo" type="file" accept="image/*" capture="environment" onChange={async(e)=>{const file=e.target.files?.[0];if(file) champ('photo',await reduirePhoto(file))}} />
              </label>
            </section>

            {codeInvalide && <p className="suggestions-wiki-erreur" role="alert">Code-barres invalide : il doit compter 8, 12 ou 13 chiffres, clé de contrôle comprise.</p>}
            {erreur && <p className="suggestions-wiki-erreur" role="alert">{erreur}</p>}
            {doublon && <div className="suggestions-wiki proposition-doublon" role="alert"><p className="suggestions-wiki-etat">Une canette très proche existe déjà : <b>{doublon}</b>. Si la tienne est différente, confirme l’envoi.</p><button className="btn btn-fantome" disabled={occupe} onClick={()=>void envoyer(true)}>C’est une autre canette, proposer quand même</button></div>}
            <div className="proposition-note"><CheckCircle2 size={16}/><span>{proprietaire ? 'Ta proposition sera ajoutée directement au Wiki.' : 'Ta proposition sera vérifiée avant sa publication. Elle ne sera pas ajoutée à ta collection.'}</span></div>
            <div className="proposition-actions">
              <button className="btn btn-primaire actions-principal" disabled={occupe||!p.nom.trim()||codeInvalide||!!doublon} onClick={()=>void envoyer()}>{occupe?'Envoi…':'Envoyer ma proposition'}</button>
              <button className="btn btn-fantome" onClick={surFermeture}>Annuler</button>
            </div>
          </>
        )}
      </div>
    </div>
  )
}
