import { useEffect, useRef, useState } from 'react'
import { AlertTriangle, Camera as CameraIcon, ImagePlus, Loader2, X } from 'lucide-react'
import { abandonner } from '../animationResultat'
import { api, ErreurAPI, NonAutorise } from '../api'
import {
  canetteDepuisFiche, type CasCarte, commeNouvelle, creerVerrou, decider, estConflit, messageAjout,
} from '../carteScan'
import { codeInhabituel, estCodeInterne, normaliserCodeBarres } from '../codeBarres'
import { reduirePhoto } from '../photo'
import { suivre } from '../suivi'
import { CANETTE_VIDE, type Canette, type FicheWiki } from '../types'
import { fichesCorrespondantes } from '../wiki'
import { SuggestionsNom, useSuggestionsNom } from './SuggestionsNom'

type Props = {
  ean: string
  /** Canette de la collection portant ce code, au moment du scan. */
  existante: Canette | null
  surCollectionChangee: () => Promise<void>
  /** Ouvre la fiche détaillée d'une canette déjà possédée. */
  surFicheComplete: () => void
  surTermine: (message: string) => void
  surFermeture: () => void
  surNonAutorise: () => void
}

/** Carte proposée après la lecture : rien n'est encore enregistré. */
type Carte = {
  cas: CasCarte
  /** Possédée : la ligne de la collection (nb à jour) ; nouvelle : la canette qui serait ajoutée. */
  canette: Canette
  /** Photo affichée : celle de la collection (possédée) ou de la fiche du Wiki (nouvelle), chargée à la demande. */
  photo: { source: 'wiki' | 'collection'; version: string | null }
}

type Etape =
  | { nom: 'recherche' }
  | { nom: 'creation'; cas: CasCarte; canette: Canette; photo: Carte['photo'] }

const carteNouvelle = (fiche: FicheWiki): Carte => ({
  cas: 'nouvelle',
  canette: canetteDepuisFiche(fiche),
  photo: { source: 'wiki', version: fiche.photo },
})

/**
 * Tous les scans ouvrent le même formulaire « Nouvel ajout ».
 * Une canette existante reçoit exactement un exemplaire supplémentaire ; une nouvelle crée sa ligne.
 */
export default function ResultatScan(p: Props) {
  const [etape, setEtape] = useState<Etape>(() =>
    p.existante
      ? { nom: 'creation', cas: 'possedee', canette: p.existante, photo: { source: p.existante.photo_wiki ? 'wiki' : 'collection', version: p.existante.photo_version } }
      : { nom: 'recherche' },
  )
  const [occupe, setOccupe] = useState(false)
  const [erreur, setErreur] = useState<string | null>(null)
  const [fiches, setFiches] = useState<FicheWiki[]>([])
  const [info, setInfo] = useState<string | null>(null)
  const lance = useRef(false)
  // Verrou synchrone de « Ajouter » : pris avant tout rendu, il écarte les appuis multiples.
  const verrou = useRef(creerVerrou())
  const code = normaliserCodeBarres(p.ean) ?? p.ean
  const codeValide = p.ean.startsWith('LOCAL-') || normaliserCodeBarres(p.ean) !== null
  // Seul un vrai code-barres peut remplacer le code interne d'une fiche.
  const peutAssocier = codeValide && !p.ean.startsWith('LOCAL-') && !estCodeInterne(code)
  // SM-040 : code inconnu dont le fabricant (préfixe GS1) n'apparaît dans aucun code du Wiki déjà chargé pour les
  // propositions. Simple avertissement : l'ajout reste possible, la modération ne change pas.
  const inhabituel = codeInhabituel(code, fiches)

  const echec = (e: unknown, message: string) => {
    if (e instanceof NonAutorise) p.surNonAutorise()
    else setErreur(e instanceof ErreurAPI ? `${message} — ${e.detail}` : message)
  }

  const proteger = async (action: () => Promise<void>, message: string) => {
    setOccupe(true)
    setErreur(null)
    try {
      await action()
    } catch (e) {
      echec(e, message)
    } finally {
      setOccupe(false)
    }
  }

  /** Canette de la collection sous ce code ; null si elle n'y est pas. */
  const lirePossedee = async (ean: string) => {
    try {
      return await api.lire(ean)
    } catch (e) {
      if (e instanceof ErreurAPI && e.status === 404) return null
      throw e
    }
  }

  /** Une fiche Wiki déjà possédée ouvre le même formulaire, prérempli avec la ligne de collection. */
  const montrerFiche = async (fiche: FicheWiki, verifier: boolean) => {
    const deja = verifier ? await lirePossedee(fiche.ean) : null
    if (deja) {
      setEtape({ nom: 'creation', cas: 'possedee', canette: deja, photo: { source: deja.photo_wiki ? 'wiki' : 'collection', version: deja.photo_version } })
    } else {
      const carte = carteNouvelle(fiche)
      setEtape({ nom: 'creation', cas: 'nouvelle', canette: carte.canette, photo: carte.photo })
    }
  }

  useEffect(() => {
    if (lance.current || p.existante) return
    lance.current = true
    void (async () => {
      try {
        // Fiche cherchée par son code sur le serveur (P-F-01) : le catalogue complet n'est plus téléchargé à chaque scan.
        const fiche = codeValide ? (await api.wikiParCode(code)).fiche : null
        if (!fiche) {
          // Ouvrir le formulaire immédiatement ; le catalogue ne sert qu'à alimenter les suggestions de nom.
          setEtape({ nom: 'creation', cas: 'nouvelle', canette: CANETTE_VIDE(code), photo: { source: 'collection', version: null } })
          if (codeValide) {
            try { setFiches((await api.wiki()).fiches) }
            catch { setErreur('Le Wiki est indisponible : tu peux quand même publier ta canette.') }
          }
          return
        }
        // Code secondaire, ou liste locale en retard sur le serveur : la possession est relue sous le code principal.
        await montrerFiche(fiche, fiche.ean !== code || fiche.je_possede === true)
      } catch (e) {
        abandonner()
        if (e instanceof NonAutorise) p.surNonAutorise()
        else {
          setErreur('Le Wiki est injoignable. Tu peux compléter les informations et publier quand même.')
          setEtape({ nom: 'creation', canette: CANETTE_VIDE(code), photo: { source: 'collection', version: null } })
        }
      }
    })()
    // Une seule recherche par scan : le composant est recréé pour chaque code. Dépendances vides voulues (aucun
    // linter des hooks n'est installé : à relire à la main).
  }, [])

  const fermer = () => {
    abandonner()
    p.surFermeture()
  }

  /** Après un conflit : relit la ligne et réaffiche le formulaire avec les données à jour. */
  const relire = async (carte: Carte, e: unknown) => {
    const deja = await lirePossedee(carte.canette.ean)
    if (deja) {
      setInfo('La quantité a changé entre-temps : rien n’a été ajouté. Vérifie puis valide de nouveau.')
      setEtape({ nom: 'creation', cas: 'possedee', canette: deja, photo: { source: deja.photo_wiki ? 'wiki' : 'collection', version: deja.photo_version } })
    } else if (carte.cas === 'possedee') {
      setInfo('Cette canette n’est plus dans ta collection : elle sera ajoutée comme nouvelle.')
      setEtape({ nom: 'creation', cas: 'nouvelle', canette: commeNouvelle(carte.canette), photo: { source: 'wiki', version: null } })
    } else echec(e, 'Rien n’a été ajouté')
  }

  /** « Ajouter » ou « Ajouter quand même » : la seule écriture de la carte. */
  const valider = async (carte: Carte) => {
    const issue = await decider(verrou.current, async () => {
      setOccupe(true)
      setErreur(null)
      setInfo(null)
      if (carte.cas === 'possedee') {
        const photo = carte.canette.photo ?? null
        return {
          canette: await api.ajouterExemplaire(carte.canette.ean, {
            attendu: carte.canette.nb,
            ajout: carte.canette.ajout,
            pays_ajout: carte.canette.pays_ajout,
            ...(photo ? { photo } : {}),
          }),
          apercu: photo,
        }
      }
      // La photo de la fiche rejoint la collection au moment de l'ajout seulement.
      // Formulaire court : la photo prise par l'utilisateur, déjà dans la canette.
      // Seule une photo prise/choisie par le collectionneur est enregistrée dans sa collection.
      // L'image du Wiki reste un aperçu et ne déclenche jamais une publication communautaire.
      const photo = carte.canette.photo ?? null
      return { canette: await api.enregistrer({ ...carte.canette, photo }, { nouvelle: true }), apercu: photo }
    })
    setOccupe(false)
    if (issue.statut === 'ignore') return
    if (issue.statut === 'echec') {
      const e = issue.erreur
      if (e instanceof NonAutorise) return p.surNonAutorise()
      const disparue = carte.cas === 'possedee' && e instanceof ErreurAPI && e.status === 404
      if (estConflit(e) || disparue) {
        try {
          await relire(carte, e)
        } catch (e2) {
          echec(e2, 'Rien n’a été ajouté')
        }
        return
      }
      setErreur(
        e instanceof ErreurAPI
          ? `Rien n’a été ajouté — ${e.detail}`
          : 'Hors ligne ou serveur injoignable : rien n’a été ajouté.',
      )
      return
    }
    const { canette } = issue.valeur
    if (canette.photo) window.dispatchEvent(new Event('stackmonsters:communaute-refresh'))
    if (carte.cas === 'possedee') {
      await p.surCollectionChangee()
      p.surTermine(messageAjout('possedee', canette.nom, canette.nb))
      return
    }
    suivre('can_added')
    await p.surCollectionChangee()
    p.surTermine(messageAjout('nouvelle', canette.nom, canette.nb))
  }

  // Le code scanné rejoint la fiche (pour tous) : code principal si elle n'avait qu'un code interne,
  // code supplémentaire sinon. La carte est ensuite proposée : la confirmation porte sur l'association, pas sur l'ajout.
  const associer = (fiche: FicheWiki) =>
    proteger(async () => {
      const question = estCodeInterne(fiche.ean)
        ? `Donner le code-barres ${code} à « ${fiche.nom} » ? Il servira à tous les collectionneurs.`
        : `Ajouter ${code} comme autre code-barres de « ${fiche.nom} » ? Il servira à tous les collectionneurs.`
      if (!confirm(question)) return
      const maj = await api.wikiAssocierCode(fiche.ean, code)
      setInfo(`Code-barres associé à « ${maj.nom} » dans le Wiki. Merci, pionnier !`)
      await montrerFiche(maj, true)
    }, 'Association impossible')

  /** Fiche existante choisie sans lui associer le code (code non associable, SM-039) : sa carte est proposée, rien
   *  n'est écrit ; l'ajout reste une décision (SM-035). */
  const choisir = (fiche: FicheWiki) =>
    proteger(async () => {
      setInfo(`Fiche « ${fiche.nom} » du Wiki : le code ${code} ne lui est pas associé.`)
      await montrerFiche(fiche, true)
    }, 'Fiche indisponible')

  /** Le même formulaire crée une ligne ou ajoute un exemplaire selon le résultat du scan. */
  const creer = (canette: Canette, photo: Carte['photo'], cas: CasCarte) =>
    void valider({ cas, canette, photo })



  return (
    <div className="verdict" role="dialog" aria-modal="true" aria-label="Résultat du scan">
      <div className="scan-entete">
        <span className="ean">{p.ean}</span>
        <button className="btn-icone" onClick={fermer} aria-label="Fermer">
          <X size={20} />
        </button>
      </div>

      <div className="verdict-scroll" aria-live="polite">
        {etape.nom === 'recherche' && (
          <div className="vide">
            <Loader2 size={30} className="anim-tourne" />
            Recherche dans le Wiki…
          </div>
        )}

        {info && <p className="scan-info" role="status">{info}</p>}



        {etape.nom === 'creation' && inhabituel && (
          <p className="scan-avertissement">
            <AlertTriangle size={16} aria-hidden="true" />
            <span>
              <b>Ce code ne ressemble pas à une Monster.</b> Vérifie-le ; tu peux quand même continuer.
            </span>
          </p>
        )}



        {etape.nom === 'creation' && (
          <NouvelAjout
            key={`${etape.canette.ean}-${etape.canette.nb}`}
            cas={etape.cas}
            depart={etape.canette}
            photoWiki={etape.photo}
            occupe={occupe}
            fichesExistantes={fiches}
            peutAssocier={peutAssocier}
            surAssocier={(fiche) => void associer(fiche)}
            surChoisir={(fiche) => void choisir(fiche)}
            surValider={creer}
          />
        )}



        {erreur && <p className="suggestions-wiki-erreur" role="alert">{erreur}</p>}
      </div>
    </div>
  )
}

function NouvelAjout({
  cas,
  occupe,
  fichesExistantes,
  peutAssocier,
  surAssocier,
  surChoisir,
  surValider,
  depart,
  photoWiki,
}: {
  cas: CasCarte
  depart: Canette
  photoWiki: Carte['photo']
  occupe: boolean
  /** Fiches du Wiki : celles dont le nom correspond sont proposées (et reçoivent le code scanné s'il est associable). */
  fichesExistantes: FicheWiki[]
  /** Faux pour un code qui ne s'associe pas (préfixe 20, LOCAL-) : la fiche est seulement choisie (SM-039). */
  peutAssocier: boolean
  surAssocier: (fiche: FicheWiki) => void
  surChoisir: (fiche: FicheWiki) => void
  surValider: (canette: Canette, photo: Carte['photo'], cas: CasCarte) => void
}) {
  const jourLocal = new Date()
  jourLocal.setMinutes(jourLocal.getMinutes() - jourLocal.getTimezoneOffset())
  const dateDuJour = jourLocal.toISOString().slice(0, 10)
  const [champs, setChamps] = useState<Canette>(() => ({ ...depart, ajout: `${dateDuJour}T12:00:00.000Z`, pays_ajout: depart.pays_ajout || '' }))
  const [erreurPhoto, setErreurPhoto] = useState<string | null>(null)
  const [apercuWiki, setApercuWiki] = useState<string | null>(null)
  const cameraInput = useRef<HTMLInputElement>(null)
  const galerieInput = useRef<HTMLInputElement>(null)
  const maj = <K extends keyof Canette>(k: K, v: Canette[K]) => setChamps((c) => ({ ...c, [k]: v }))
  useEffect(() => {
    let actif = true
    let urlLocale: string | null = null
    if (photoWiki.version && !champs.photo) {
      const charger = photoWiki.source === 'wiki'
        ? api.wikiPhotoData(champs.ean, photoWiki.version)
        : api.photo(champs.ean, photoWiki.version)
      void charger.then((photo) => {
        if (actif) {
          urlLocale = photoWiki.source === 'collection' ? photo : null
          setApercuWiki(photo)
        } else if (photoWiki.source === 'collection') URL.revokeObjectURL(photo)
      }).catch(() => {})
    } else {
      setApercuWiki(null)
    }
    return () => {
      actif = false
      if (urlLocale) URL.revokeObjectURL(urlLocale)
    }
  }, [champs.ean, champs.photo, photoWiki.source, photoWiki.version])
  const propositions = fichesCorrespondantes(fichesExistantes, champs.nom)
  // SM-041 : propositions collées sous le champ du nom ; les toucher fait la même chose qu'avant (associer le code,
  // ou choisir la fiche si le code ne s'associe pas).
  const suggestions = useSuggestionsNom(
    's-nom-suggestions',
    champs.nom,
    propositions,
    (fiche) => (peutAssocier ? surAssocier(fiche) : surChoisir(fiche)),
    () => !occupe,
  )
  const dateAjout = champs.ajout.slice(0, 10)

  const traiterPhoto = async (fichier?: File) => {
    if (!fichier) return
    setErreurPhoto(null)
    try { maj('photo', await reduirePhoto(fichier)) }
    catch { setErreurPhoto('Photo illisible, essaie une autre image.') }
  }

  return (
    <form className="scan-nouvel-ajout" onSubmit={(e) => {
      e.preventDefault()
      const ajout = dateAjout ? new Date(dateAjout + 'T12:00:00.000Z').toISOString() : new Date().toISOString()
      surValider({ ...champs, nom: champs.nom.trim(), ajout }, photoWiki, cas)
    }}>
      <header className="scan-nouvel-ajout-entete">
        <span className="scan-nouvel-ajout-kicker">STACKMONSTERS · COLLECTION</span>
        <p>Ajoute ta canette à ta collection.</p>
      </header>

      <section className="scan-nouvel-ajout-photo">
        <div className="scan-nouvel-ajout-photo-apercu">
          {champs.photo || apercuWiki ? <img src={champs.photo || apercuWiki || ''} alt="Aperçu de la canette" /> : <ImagePlus size={34} />}
        </div>
        <div className="scan-nouvel-ajout-photo-actions">
          <button type="button" className="scan-nouvel-ajout-choix" onClick={() => cameraInput.current?.click()}>
            <CameraIcon size={18} /> Caméra
          </button>
          <button type="button" className="scan-nouvel-ajout-choix" onClick={() => galerieInput.current?.click()}>
            <ImagePlus size={18} /> Photothèque
          </button>
          <input ref={cameraInput} hidden type="file" accept="image/*" capture="environment" onChange={(e) => { void traiterPhoto(e.currentTarget.files?.[0]); e.currentTarget.value = '' }} />
          <input ref={galerieInput} hidden type="file" accept="image/*" onChange={(e) => { void traiterPhoto(e.currentTarget.files?.[0]); e.currentTarget.value = '' }} />
        </div>
        {erreurPhoto && <p className="suggestions-wiki-erreur" role="alert">{erreurPhoto}</p>}
      </section>

      <section className="scan-nouvel-ajout-infos">
        <div className="scan-nouvel-ajout-champ">
          <label htmlFor="scan-ajout-nom">Nom de la canette</label>
          <input id="scan-ajout-nom" required maxLength={200} placeholder="Monster Mango Loco"
            value={champs.nom} onChange={(e) => maj('nom', e.target.value)} {...suggestions.champ} />
          <SuggestionsNom liste={suggestions.liste} detail={(fiche) => [fiche.volume, estCodeInterne(fiche.ean) ? 'sans code-barres' : null].filter(Boolean).join(' · ')} />
        </div>
        <div className="scan-nouvel-ajout-grille">
          <div className="scan-nouvel-ajout-champ">
            <label htmlFor="scan-ajout-date">Date de l’ajout</label>
            <input id="scan-ajout-date" type="date" required value={dateAjout}
              onChange={(e) => maj('ajout', e.target.value ? new Date(e.target.value + 'T12:00:00.000Z').toISOString() : '')} />
          </div>
          <div className="scan-nouvel-ajout-champ">
            <label htmlFor="scan-ajout-pays">Pays de l’ajout</label>
            <input id="scan-ajout-pays" required maxLength={80} placeholder="Ex. France" value={champs.pays_ajout}
              onChange={(e) => maj('pays_ajout', e.target.value)} />
          </div>
        </div>
      </section>

      <button className="btn btn-primaire actions-principal scan-nouvel-ajout-publier" type="submit" disabled={occupe || !champs.nom.trim() || !dateAjout || !champs.pays_ajout.trim()}>
        {occupe ? <><Loader2 size={18} className="anim-tourne" /> Publication…</> : 'Publier'}
      </button>
    </form>
  )
}
