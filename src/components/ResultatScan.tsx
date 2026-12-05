import { useEffect, useRef, useState } from 'react'
import { AlertTriangle, Camera as CameraIcon, CheckCircle2, ImageOff, Loader2, Plus, Sparkles, X } from 'lucide-react'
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
  | { nom: 'creation' }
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
    setEtape({ nom: 'carte', carte: deja ? cartePossedee(deja) : carteNouvelle(fiche) })
  }

  useEffect(() => {
    if (lance.current || p.existante) return
    lance.current = true
    void (async () => {
      try {
        // Fiche cherchée par son code sur le serveur (P-F-01) : le catalogue complet n'est plus téléchargé à chaque scan.
        const fiche = codeValide ? (await api.wikiParCode(code)).fiche : null
        if (!fiche) {
          // Code inconnu : le catalogue sert aux propositions par le nom saisi (« Déjà dans le Wiki ? ») pour tout code
          // lisible (SM-039) : un code en 20… (étiquette de magasin) ne s'associe pas, mais la fiche existante reste
          // proposée pour éviter un doublon.
          if (codeValide) setFiches((await api.wiki()).fiches)
          setEtape({ nom: 'inconnue' })
          return
        }
        // Code secondaire, ou liste locale en retard sur le serveur : la possession est relue sous le code principal.
        await montrerFiche(fiche, fiche.ean !== code || fiche.je_possede === true)
      } catch (e) {
        abandonner()
        if (e instanceof NonAutorise) p.surNonAutorise()
        else setEtape({ nom: 'erreur' })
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
      const photo = carte.photo.source === 'wiki' && carte.photo.version
        ? await api.wikiPhotoData(carte.canette.ean, carte.photo.version).catch(() => null)
        : (carte.canette.photo ?? null)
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
    afficherAjoutee(carte.canette, canette, apercu)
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

  /** Formulaire court validé (« Ajouter ») : création seule, jamais d'écrasement d'une canette possédée. */
  const creer = (champs: ChampsCreation) =>
    void valider({ cas: 'nouvelle', canette: { ...CANETTE_VIDE(code), ...champs }, photo: { source: 'collection', version: null } })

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

        {etape.nom === 'ajoutee' && (
          <>
            <span className="badge badge-possede scan-badge">
              <Sparkles size={13} /> Ajoutée à ta collection
            </span>
            <CarteMini
              succes
              titre={etape.canette.nom || 'Nouvelle canette'}
              detail={etape.canette.volume}
              photo={
                etape.apercu ? (
                  <img src={etape.apercu} alt="" />
                ) : etape.canette.photo_version ? (
                  <PhotoWiki source="collection" ean={etape.canette.ean} version={etape.canette.photo_version} />
                ) : (
                  <ImageOff size={26} />
                )
              }
            />
            <div className="scan-etat" role="group" aria-labelledby="titre-etat">
              <h3 id="titre-etat">Dans quel état est-elle ?</h3>
              <p className="sous">Facultatif : ta canette est déjà enregistrée.</p>
              <div className="choix-etat">
                {ETATS.map((etat) => (
                  <button key={etat} disabled={occupe} onClick={() => void choisirEtat(etape.canette, etat)}>
                    {etat}
                  </button>
                ))}
              </div>
            </div>
            <div className="actions">
              <button
                className="btn btn-fantome"
                disabled={occupe}
                onClick={() => p.surTermine(messageAjout('nouvelle', etape.canette.nom, etape.canette.nb))}
              >
                Terminé
              </button>
            </div>
          </>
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
            <div className="scan-inconnu">
              <Sparkles size={42} />
              <h2>Canette inconnue&nbsp;!</h2>
              <p>
                {codeValide
                  ? 'Sois le premier à l’ajouter au Wiki Monster.'
                  : 'Ce code-barres n’a pas pu être lu correctement. Vérifie-le dans le formulaire complet.'}
              </p>
            </div>
            <div className="actions">
              {codeValide && (
                <button className="btn btn-primaire actions-principal" onClick={() => setEtape({ nom: 'creation' })}>
                  Ajouter au Wiki
                </button>
              )}
              <button className="btn btn-fantome" onClick={p.surFicheComplete}>Formulaire complet</button>
              <button className="btn btn-fantome" onClick={p.surScanner}>Scanner une autre canette</button>
            </div>
          </>
        )}

        {etape.nom === 'creation' && (
          <CreationRapide
            occupe={occupe}
            fichesExistantes={fiches}
            peutAssocier={peutAssocier}
            surAssocier={(fiche) => void associer(fiche)}
            surChoisir={(fiche) => void choisir(fiche)}
            surValider={creer}
            surAnnuler={() => setEtape({ nom: 'inconnue' })}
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


type ChampsCreation = Pick<Canette, 'nom' | 'photo'> & Partial<Pick<Canette, 'categorie' | 'variante'>>

function CreationRapide({
  occupe,
  fichesExistantes,
  peutAssocier,
  surAssocier,
  surChoisir,
  surValider,
  surAnnuler,
}: {
  occupe: boolean
  /** Fiches du Wiki : celles dont le nom correspond sont proposées (et reçoivent le code scanné s'il est associable). */
  fichesExistantes: FicheWiki[]
  /** Faux pour un code qui ne s'associe pas (préfixe 20, LOCAL-) : la fiche est seulement choisie (SM-039). */
  peutAssocier: boolean
  surAssocier: (fiche: FicheWiki) => void
  surChoisir: (fiche: FicheWiki) => void
  surValider: (champs: ChampsCreation) => void
  surAnnuler: () => void
}) {
  const [champs, setChamps] = useState<ChampsCreation>({ nom: '', photo: null })
  const [erreurPhoto, setErreurPhoto] = useState<string | null>(null)
  const maj = <K extends keyof ChampsCreation>(k: K, v: ChampsCreation[K]) => setChamps((c) => ({ ...c, [k]: v }))
  const propositions = fichesCorrespondantes(fichesExistantes, champs.nom)
  // Catégorie citée dans le nom (« … Ultra … ») : remplie automatiquement à la création de la fiche.
  const categorie = categorieDuNom(champs.nom)
  const variante = varianteDuNom(champs.nom)

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault()
        surValider({ ...champs, nom: champs.nom.trim(), ...(categorie ? { categorie } : {}), ...(variante ? { variante } : {}) })
      }}
    >
      <div className="bandeau-info">
        <h2>Nouvelle fiche</h2>
        <p>Le nom rejoint le Wiki ; si la fiche n’a pas encore de photo, la tienne y sera publiée.</p>
      </div>
      <div className="champs">
        <div>
          <label htmlFor="s-nom">Nom de la boisson</label>
          <input
            id="s-nom"
            required
            maxLength={200}
            placeholder="Monster Mango Loco"
            value={champs.nom}
            onChange={(e) => maj('nom', e.target.value)}
          />
          {(categorie || variante) && (
            <p className="categorie-detectee" aria-live="polite">
              {categorie && <>Catégorie détectée : <b>{categorie}</b></>}
              {categorie && variante && ' · '}
              {variante && <>Variante : <b>{variante}</b></>}
            </p>
          )}
        </div>
        {propositions.length > 0 && (
          <div className="suggestions-wiki" aria-live="polite">
            <div className="suggestions-wiki-titre">Déjà dans le Wiki ?</div>
            <p className="sous">
              {peutAssocier
                ? 'C’est la même canette ? Associe-lui le code que tu viens de scanner plutôt que de créer un doublon.'
                : 'C’est la même canette ? Choisis sa fiche plutôt que de créer un doublon.'}
            </p>
            <div className="suggestions-wiki-liste">
              {propositions.map((fiche) => (
                <div className="suggestion-wiki" key={fiche.ean}>
                  <span>
                    <b>{fiche.nom}</b>
                    <small>
                      {[fiche.volume, estCodeInterne(fiche.ean) ? 'sans code-barres' : null].filter(Boolean).join(' · ')}
                    </small>
                  </span>
                  <button
                    className="btn btn-fantome"
                    type="button"
                    disabled={occupe}
                    onClick={() => (peutAssocier ? surAssocier(fiche) : surChoisir(fiche))}
                  >
                    {peutAssocier ? 'Associer ce code-barres' : 'Choisir cette fiche'}
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}
        <div className="photo-zone">
          <CameraIcon size={22} />
          Prendre une photo (facultatif)
          <input
            type="file"
            accept="image/*"
            capture="environment"
            aria-label="Prendre une photo de la canette"
            onChange={async (e) => {
              const fichier = e.target.files?.[0]
              if (!fichier) return
              setErreurPhoto(null)
              try {
                maj('photo', await reduirePhoto(fichier))
              } catch {
                setErreurPhoto('Photo illisible, essaie une autre image.')
              }
            }}
          />
          {champs.photo && <img src={champs.photo} alt="" />}
        </div>
        {erreurPhoto && <p className="suggestions-wiki-erreur" role="alert">{erreurPhoto}</p>}
      </div>
      <div className="actions">
        <button className="btn btn-primaire actions-principal" type="submit" disabled={occupe || !champs.nom.trim()}>
          {occupe ? 'Ajout…' : 'Ajouter'}
        </button>
        <button className="btn btn-fantome" type="button" onClick={surAnnuler}>
          Retour
        </button>
      </div>
    </form>
  )
}
