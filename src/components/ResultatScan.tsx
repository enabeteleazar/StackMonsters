import { useEffect, useRef, useState } from 'react'
import { AlertTriangle, Camera as CameraIcon, CheckCircle2, ImageOff, ImagePlus, Loader2, Plus, Sparkles, X } from 'lucide-react'
import { categorieDuNom, varianteDuNom } from '../categories'
import { abandonner, conclure } from '../animationResultat'
import { api, ErreurAPI, NonAutorise } from '../api'
import {
  canetteDepuisFiche, type CasCarte, commeNouvelle, creerVerrou, decider, estConflit, identification, libelles,
  messageAjout,
} from '../carteScan'
import { codeInhabituel, estCodeInterne, normaliserCodeBarres } from '../codeBarres'
import { reduirePhoto } from '../photo'
import { suivre } from '../suivi'
import { CANETTE_VIDE, ETATS, type Canette, type FicheWiki } from '../types'
import { fichesCorrespondantes } from '../wiki'
import PhotoWiki from './PhotoWiki'
import { SuggestionsNom, useSuggestionsNom } from './SuggestionsNom'

type Props = {
  ean: string
  /** Canette de la collection portant ce code, au moment du scan. */
  existante: Canette | null
  surCollectionChangee: () => Promise<void>
  /** Ouvre la fiche détaillée (canette possédée) ou le formulaire complet (canette nouvelle). */
  surFicheComplete: () => void
  surScanner: () => void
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
  | { nom: 'carte'; carte: Carte }
  | { nom: 'inconnue' }
  | { nom: 'creation'; canette: Canette; photo: Carte['photo'] }
  | { nom: 'ajoutee'; canette: Canette; apercu: string | null }
  | { nom: 'erreur' }

const cartePossedee = (c: Canette): Carte => ({
  cas: 'possedee',
  canette: c,
  photo: { source: 'collection', version: c.photo_version },
})

const carteNouvelle = (fiche: FicheWiki): Carte => ({
  cas: 'nouvelle',
  canette: canetteDepuisFiche(fiche),
  photo: { source: 'wiki', version: fiche.photo },
})

/**
 * Résultat d'un scan (SM-035) : la lecture n'enregistre jamais rien.
 * 1. fiche du Wiki connue, ou canette déjà possédée (même sous un code secondaire) : une carte unique, avec
 *    « Ajouter » / « Ignorer », ou le badge « Déjà dans ta collection », le nombre d'exemplaires et
 *    « Ajouter quand même » / « Ignorer ». Seul l'appui sur « Ajouter… » écrit (verrou au premier appui) ;
 *    « Ignorer » ferme sans aucune requête. Si le serveur répond 409 (déjà ajoutée ailleurs, quantité changée),
 *    la carte est relue et l'utilisateur décide de nouveau : rien n'est ajouté à sa place.
 * 2. après un ajout nouveau : choix de l'état, facultatif (l'ajout est déjà enregistré) ; un exemplaire de plus
 *    ramène directement à l'accueil avec une notification.
 * 3. inconnue : invitation à créer la fiche, formulaire court (nom et photo). Si le nom correspond à une fiche du
 *    Wiki qui n'a qu'un code interne, le code scanné peut lui être associé ; la carte est ensuite proposée.
 */
export default function ResultatScan(p: Props) {
  const [etape, setEtape] = useState<Etape>(() =>
    p.existante ? { nom: 'carte', carte: cartePossedee(p.existante) } : { nom: 'recherche' },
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

  /** Carte d'une fiche du Wiki : possédée si le serveur la trouve dans la collection (sous son code principal). */
  const montrerFiche = async (fiche: FicheWiki, verifier: boolean) => {
    const deja = verifier ? await lirePossedee(fiche.ean) : null
    if (deja) setEtape({ nom: 'carte', carte: cartePossedee(deja) })
    else {
      const carte = carteNouvelle(fiche)
      setEtape({ nom: 'creation', canette: carte.canette, photo: carte.photo })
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
          // Code inconnu : ouvrir directement le formulaire Nouvel ajout.
          if (codeValide) setFiches((await api.wiki()).fiches)
          setEtape({ nom: 'creation', canette: CANETTE_VIDE(code), photo: { source: 'collection', version: null } })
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

  // Animation de scan (#51, Badge) : jouée à l'affichage de la carte, elle annonce le résultat de la lecture
  // (nouvelle, ou déjà possédée × N), pas un ajout. Elle ne joue qu'une fois, et seulement après une lecture du
  // scanner (sinon conclure ne fait rien).
  useEffect(() => {
    if (etape.nom === 'carte') {
      const { cas, canette } = etape.carte
      if (cas === 'nouvelle') conclure('nouvelle')
      else conclure('doublon', { total: canette.nb })
    } else if (etape.nom === 'inconnue') conclure('inconnue')
    else if (etape.nom === 'erreur') abandonner()
  }, [etape])

  const fermer = () => {
    abandonner()
    p.surFermeture()
  }

  /** Après un 409 (ou une canette disparue) : la carte est relue, rien n'est ajouté, l'utilisateur décide de nouveau. */
  const relire = async (carte: Carte, e: unknown) => {
    const deja = await lirePossedee(carte.canette.ean)
    if (deja) {
      setInfo(
        carte.cas === 'nouvelle'
          ? 'Elle est déjà dans ta collection : rien n’a été ajouté. Tu peux décider de nouveau.'
          : 'Le nombre d’exemplaires a changé entre-temps : rien n’a été ajouté. Tu peux décider de nouveau.',
      )
      setEtape({ nom: 'carte', carte: cartePossedee(deja) })
    } else if (carte.cas === 'possedee') {
      setInfo('Cette canette n’est plus dans ta collection : rien n’a été ajouté.')
      setEtape({
        nom: 'carte',
        carte: { cas: 'nouvelle', canette: commeNouvelle(carte.canette), photo: { source: 'wiki', version: null } },
      })
    } else echec(e, 'Rien n’a été ajouté')
  }

  /** « Ajouter » ou « Ajouter quand même » : la seule écriture de la carte. */
  const valider = async (carte: Carte) => {
    const issue = await decider(verrou.current, async () => {
      setOccupe(true)
      setErreur(null)
      setInfo(null)
      if (carte.cas === 'possedee') {
        return { canette: await api.ajuster(carte.canette.ean, 1, carte.canette.nb), apercu: null }
      }
      // La photo de la fiche rejoint la collection au moment de l'ajout seulement.
      // Formulaire court : la photo prise par l'utilisateur, déjà dans la canette.
      const photo = carte.canette.photo ?? (carte.photo.source === 'wiki' && carte.photo.version
        ? await api.wikiPhotoData(carte.canette.ean, carte.photo.version).catch(() => null)
        : null)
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
    const { canette, apercu } = issue.valeur
    if (carte.cas === 'possedee') {
      await p.surCollectionChangee()
      p.surTermine(messageAjout('possedee', canette.nom, canette.nb))
      return
    }
    suivre('can_added')
    await p.surCollectionChangee()
    p.surTermine(messageAjout('nouvelle', canette.nom, canette.nb))
  }

  /** Ajout nouveau enregistré : l'état se précise ensuite, facultativement. */
  const afficherAjoutee = (envoyee: Canette, recue: Canette, apercu: string | null) => {
    // Les mises à jour suivantes conservent la photo enregistrée (champ absent) et partent de la ligne du serveur.
    const suite: Canette = { ...envoyee, ean: recue.ean, nb: recue.nb, photo_version: recue.photo_version }
    delete suite.photo
    setEtape({ nom: 'ajoutee', canette: suite, apercu })
    void p.surCollectionChangee()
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

  /** Le formulaire Nouvel ajout crée la ligne sans passer par un écran d'état. */
  const creer = (canette: Canette, photo: Carte['photo']) =>
    void valider({ cas: 'nouvelle', canette, photo })

  const choisirEtat = (canette: Canette, etat: string) =>
    proteger(async () => {
      await api.enregistrer({ ...canette, etat })
      await p.surCollectionChangee()
      p.surTermine(messageAjout('nouvelle', canette.nom, canette.nb, etat))
    }, 'État non enregistré')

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

        {etape.nom === 'carte' && (
          <CarteDecision
            carte={etape.carte}
            occupe={occupe}
            surAjouter={() => void valider(etape.carte)}
            surIgnorer={fermer}
            surFiche={etape.carte.cas === 'possedee' ? p.surFicheComplete : null}
          />
        )}



        {(etape.nom === 'inconnue' || etape.nom === 'creation') && inhabituel && (
          <p className="scan-avertissement">
            <AlertTriangle size={16} aria-hidden="true" />
            <span>
              <b>Ce code ne ressemble pas à une Monster.</b> Vérifie-le ; tu peux quand même continuer.
            </span>
          </p>
        )}

        {etape.nom === 'inconnue' && (
          <>
            <section className="scan-inconnu scan-inconnu-nouveau" aria-labelledby="scan-inconnu-titre">
              <div className="scan-inconnu-sur-titre"><Sparkles size={15} /> RÉSULTAT DU SCAN</div>
              <div className="scan-inconnu-embleme" aria-hidden="true"><span>?</span></div>
              <span className="scan-inconnu-statut">{codeValide ? 'Référence absente du Wiki' : 'Code-barres à vérifier'}</span>
              <h2 id="scan-inconnu-titre">Canette inconnue</h2>
              <p>
                {codeValide
                  ? 'Cette canette ne figure pas encore dans le catalogue. Tu peux créer sa fiche et enrichir le Wiki Monster.'
                  : 'Le code-barres n’a pas pu être identifié. Vérifie-le ou complète les informations manuellement.'}
              </p>
              <div className="scan-inconnu-code"><span>CODE DÉTECTÉ</span><b>{code}</b></div>
            </section>
            <div className="actions scan-inconnu-actions">
              {codeValide && (
                <button className="btn btn-primaire actions-principal" onClick={() => setEtape({ nom: 'creation' })}>
                  <Plus size={18} /> Ajouter au Wiki
                </button>
              )}
              <button className="btn btn-fantome" onClick={p.surFicheComplete}>Formulaire complet</button>
              <button className="btn btn-fantome" onClick={p.surScanner}>Scanner une autre canette</button>
            </div>
          </>
        )}

        {etape.nom === 'creation' && (
          <NouvelAjout
            key={etape.canette.ean}
            depart={etape.canette}
            photoWiki={etape.photo}
            occupe={occupe}
            fichesExistantes={fiches}
            peutAssocier={peutAssocier}
            surAssocier={(fiche) => void associer(fiche)}
            surChoisir={(fiche) => void choisir(fiche)}
            surValider={creer}
            surAnnuler={fermer}
          />
        )}

        {etape.nom === 'erreur' && (
          <>
            <div className="vide">
              Le Wiki est injoignable. Tu peux réessayer avec le réseau ou remplir la fiche toi-même.
            </div>
            <div className="actions">
              <button className="btn btn-primaire actions-principal" onClick={p.surFicheComplete}>
                Formulaire complet
              </button>
              <button className="btn btn-fantome" onClick={p.surFermeture}>Fermer</button>
            </div>
          </>
        )}

        {erreur && <p className="suggestions-wiki-erreur" role="alert">{erreur}</p>}
      </div>
    </div>
  )
}

/** Carte unique du scan : photo au centre, nom, identification, et les deux décisions côte à côte. */
function CarteDecision({
  carte,
  occupe,
  surAjouter,
  surIgnorer,
  surFiche,
}: {
  carte: Carte
  occupe: boolean
  surAjouter: () => void
  surIgnorer: () => void
  /** Canette possédée : accès à sa fiche détaillée. */
  surFiche: (() => void) | null
}) {
  const { canette, cas, photo } = carte
  const l = libelles(cas, canette.nb)
  const { marque, details } = identification(canette)
  return (
    <>
      <CarteMini
        verticale
        titre={canette.nom || 'Sans nom'}
        detail={marque}
        photo={<PhotoWiki source={photo.source} ean={canette.ean} version={photo.version} taille={40} />}
      >
        {details.length > 0 && <p className="carte-scan-details">{details.join(' · ')}</p>}
        {l.badge && (
          <span className="badge badge-possede scan-badge">
            <CheckCircle2 size={13} /> {l.badge}
          </span>
        )}
        {l.quantite && <span className="scan-quantite">{l.quantite}</span>}
      </CarteMini>
      <div className="actions actions-carte-scan">
        <button
          className="btn btn-primaire actions-principal"
          disabled={occupe}
          aria-busy={occupe}
          onClick={surAjouter}
        >
          {occupe ? <Loader2 size={19} className="anim-tourne" /> : <Plus size={19} />} {l.principal}
        </button>
        <button className="btn btn-fantome" disabled={occupe} onClick={surIgnorer}>
          Ignorer
        </button>
      </div>
      {surFiche && (
        <button className="scan-lien" onClick={surFiche}>
          Voir la fiche
        </button>
      )}
    </>
  )
}

function CarteMini({
  titre,
  detail,
  photo,
  succes = false,
  verticale = false,
  children,
}: {
  titre: string
  detail: string
  photo: React.ReactNode
  succes?: boolean
  /** Photo au centre, en grand (carte de décision du scan). */
  verticale?: boolean
  children?: React.ReactNode
}) {
  return (
    <div className={`carte-scan${succes ? ' succes' : ''}${verticale ? ' carte-scan-verticale' : ''}`}>
      <div className="carte-scan-photo">{photo}</div>
      <div className="carte-scan-texte">
        <h3>{titre}</h3>
        {detail && <p>{detail}</p>}
        {children}
      </div>
    </div>
  )
}


function NouvelAjout({
  occupe,
  fichesExistantes,
  peutAssocier,
  surAssocier,
  surChoisir,
  surValider,
  surAnnuler,
  depart,
  photoWiki,
}: {
  depart: Canette
  photoWiki: Carte['photo']
  occupe: boolean
  /** Fiches du Wiki : celles dont le nom correspond sont proposées (et reçoivent le code scanné s'il est associable). */
  fichesExistantes: FicheWiki[]
  /** Faux pour un code qui ne s'associe pas (préfixe 20, LOCAL-) : la fiche est seulement choisie (SM-039). */
  peutAssocier: boolean
  surAssocier: (fiche: FicheWiki) => void
  surChoisir: (fiche: FicheWiki) => void
  surValider: (canette: Canette, photo: Carte['photo']) => void
  surAnnuler: () => void
}) {
  const [champs, setChamps] = useState<Canette>(() => ({ ...depart, ajout: depart.ajout || new Date().toISOString(), pays_ajout: depart.pays_ajout || '' }))
  const [erreurPhoto, setErreurPhoto] = useState<string | null>(null)
  const [apercuWiki, setApercuWiki] = useState<string | null>(null)
  const cameraInput = useRef<HTMLInputElement>(null)
  const galerieInput = useRef<HTMLInputElement>(null)
  const maj = <K extends keyof Canette>(k: K, v: Canette[K]) => setChamps((c) => ({ ...c, [k]: v }))
  useEffect(() => {
    let actif = true
    if (photoWiki.source === 'wiki' && photoWiki.version && !champs.photo) {
      void api.wikiPhotoData(champs.ean, photoWiki.version).then((photo) => { if (actif) setApercuWiki(photo) }).catch(() => {})
    }
    return () => { actif = false }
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
  // Catégorie citée dans le nom (« … Ultra … ») : remplie automatiquement à la création de la fiche.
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
      surValider({ ...champs, nom: champs.nom.trim(), ajout }, photoWiki)
    }}>
      <header className="scan-nouvel-ajout-entete">
        <span className="scan-nouvel-ajout-kicker">STACKMONSTERS · COLLECTION</span>
        <h2>Nouvel <b>ajout.</b></h2>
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
            <input id="scan-ajout-pays" maxLength={80} placeholder="Ex. France" value={champs.pays_ajout}
              onChange={(e) => maj('pays_ajout', e.target.value)} />
          </div>
        </div>
      </section>

      {erreur && <p className="suggestions-wiki-erreur" role="alert">{erreur}</p>}
      <button className="btn btn-primaire actions-principal scan-nouvel-ajout-publier" type="submit" disabled={occupe || !champs.nom.trim() || !dateAjout}>
        {occupe ? <><Loader2 size={18} className="anim-tourne" /> Publication…</> : 'Publier'}
      </button>
    </form>
  )
}
