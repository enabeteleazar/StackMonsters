import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ArrowLeft, AlertTriangle, Camera as CameraIcon, CheckCircle2, ImageOff, ImagePlus, Repeat2, SearchCheck, Sparkles, X } from 'lucide-react'
import { api, NonAutorise } from '../api'
import { CATEGORIES, categorieDuNom, libelleStatut, REGIONS, STATUTS_COLLECTION, varianteDuNom } from '../categories'
import { ChampSaveur, ChampVariante, ChampVolume } from './ChampsFiche'
import { codeInhabituel, normaliserCodeBarres } from '../codeBarres'
import { reduirePhoto } from '../photo'
import { CANETTE_VIDE, ETATS, type Canette, type FicheWiki } from '../types'
import { suggererFiches, trouverFicheParCodeBarres } from '../wiki'
import { usePhotoEtirable } from '../etirement'
import PhotoWiki from './PhotoWiki'
import { SuggestionsNom, useSuggestionsNom } from './SuggestionsNom'

type Props = {
  ean: string
  existante: Canette | null
  canettes: Canette[]
  surNonAutorise: () => void
  /** nouvelle : création seule ; renvoie le code de la canette déjà possédée si le serveur la refuse (409). */
  surEnregistrer: (c: Canette, o?: { nouvelle?: boolean }) => Promise<string | null>
  /** Ouvre la fiche d'une canette de la collection. */
  surOuvrir: (ean: string) => void
  surSupprimer: (ean: string) => Promise<void>
  surFermeture: () => void
  /** Après un changement fait ici sans passer par le formulaire (doubles proposés…) : recharger la collection. */
  surCollectionChangee: () => Promise<void>
  lectureSeule?: boolean
}

export default function Verdict(p: Props) {
  const [edition, setEdition] = useState(p.lectureSeule ? false : !p.existante)
  // Création décidée à l'ouverture (SM-036) : si la canette arrive entre-temps dans la liste, le formulaire
  // reste une création et le serveur refuse d'écraser la ligne existante.
  const [creation, setCreation] = useState(!p.existante)
  const [dejaPossedee, setDejaPossedee] = useState<string | null>(null)
  const [occupe, setOccupe] = useState(false)
  const [erreurPhoto, setErreurPhoto] = useState<string | null>(null)
  const [eanAffiche, setEanAffiche] = useState(p.ean)
  const photoInput = useRef<HTMLInputElement>(null)

  const connue = !creation && !!p.existante
  const titre = connue ? p.existante!.nom || 'Déjà dans la collection' : 'Nouvelle canette'

  const proteger = async (action: () => Promise<void>) => {
    setOccupe(true)
    try {
      await action()
    } finally {
      setOccupe(false)
    }
  }

  const remplacerPhoto = async (fichier: File) => {
    setErreurPhoto(null)
    setOccupe(true)
    try {
      const photo = await reduirePhoto(fichier)
      await p.surEnregistrer({ ...p.existante!, photo })
    } catch (erreur) {
      setErreurPhoto(
        erreur instanceof Error ? `Photo non modifiée : ${erreur.message}` : 'Photo non modifiée.',
      )
    } finally {
      setOccupe(false)
    }
  }

  // Même design que la fiche du Wiki : photo étirable (tirer vers le bas pour la voir en entier).
  const zoneFiche = useRef<HTMLDivElement>(null)
  const cadrePhoto = useRef<HTMLDivElement>(null)
  usePhotoEtirable(zoneFiche, cadrePhoto)
  const photoEtirable = connue && !edition && !!p.existante?.photo_version

  return (
    <div ref={zoneFiche} className={`verdict${connue ? ' fiche-wiki' : ' verdict-sans-photo'}`}>
      {/* Nouvelle canette : pas d'espace photo en haut, seulement le bouton de fermeture. */}
      {!connue && (
        <button className="btn-icone fermer" onClick={p.surFermeture} aria-label="Fermer">
          <X size={20} />
        </button>
      )}
      {connue && (
        <div ref={cadrePhoto} className={`photo-hero${photoEtirable ? ' photo-hero-plein photo-etirable' : ''}`}>
          {!edition && p.existante?.photo_version ? (
            <PhotoWiki
              source="collection"
              ean={p.existante.ean}
              version={p.existante.photo_version}
              taille={34}
              legende="Pas de photo"
            />
          ) : (
            <div className="ph-vide">
              <ImageOff size={34} />
              <span>Pas de photo</span>
            </div>
          )}
          <button className="btn-icone fermer" onClick={p.surFermeture} aria-label="Fermer">
            <X size={20} />
          </button>
          {!edition && (
            <span className={`badge ${connue ? 'badge-possede' : 'badge-nouveau'} badge-etat`}>
              {connue ? <CheckCircle2 size={13} /> : <Sparkles size={13} />}
              {connue ? 'Possédée' : 'Nouvelle'}
            </span>
          )}
        </div>
      )}

      <div className="verdict-scroll">
        {connue && (
          <div className="fiche-wiki-entete">
            <button type="button" className="fiche-wiki-retour" onClick={p.surFermeture}>
              <ArrowLeft size={21} /> Retour à la collection
            </button>
          </div>
        )}
        <div className="bandeau-info">
          {/* Un code LOCAL- n'est qu'un identifiant technique : il n'est jamais montré. */}
          {!eanAffiche.startsWith('LOCAL-') && <div className="ean">{eanAffiche}</div>}
          <h2>{titre}</h2>
          {!edition && (
            <p>
              Ajoutée le {new Date(p.existante!.ajout).toLocaleDateString('fr-FR')}
            </p>
          )}
        </div>

        {edition ? (
          <Formulaire
            depart={connue ? p.existante! : CANETTE_VIDE(p.ean)}
            nouvelle={creation}
            canettes={p.canettes}
            surNonAutorise={p.surNonAutorise}
            occupe={occupe}
            libelle={connue ? 'Enregistrer' : 'Ajouter à la collection'}
            surValider={(c) =>
              proteger(async () => {
                setDejaPossedee(null)
                if (!creation) {
                  await p.surEnregistrer(c)
                  return
                }
                setDejaPossedee(await p.surEnregistrer(c, { nouvelle: true }))
              })
            }
            dejaPossedee={dejaPossedee}
            surOuvrirExistante={() => {
              if (!dejaPossedee) return
              if (dejaPossedee !== p.ean) {
                p.surOuvrir(dejaPossedee)
                return
              }
              // Même code : la fiche existante s'affiche ici, en lecture, avec ses valeurs enregistrées.
              setDejaPossedee(null)
              setCreation(false)
              setEdition(false)
            }}
            surSelectionFiche={setEanAffiche}
            surAnnuler={() => (connue ? setEdition(false) : p.surFermeture())}
          />
        ) : (
          <>
            <div className="fiche-infos">
              <dl>
                {(
                  [
                    ['Catégorie', p.existante!.categorie],
                    ['Pays d’origine', p.existante!.region],
                    ['Contenance', p.existante!.volume],
                    ['Variante', p.existante!.variante],
                    ['Statut', p.existante!.status],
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
              <span className="etiquette">Description</span>
              <p>{p.existante!.description?.trim() || 'Aucune description renseignée pour cette canette.'}</p>
            </section>

            <section className="fiche-collection-resume" aria-label="Ma collection">
              <span className="etiquette">Ma collection</span>
              <div className="fiche-collection-stats">
                <div>
                  <small>Mes exemplaires</small>
                  <strong>{p.existante!.nb}</strong>
                  <span>{p.existante!.nb > 1 ? 'canettes possédées' : 'canette possédée'}</span>
                </div>
                <div>
                  <small>Mes doublons</small>
                  <strong>{Math.max(0, p.existante!.nb - 1)}</strong>
                  <span>{p.existante!.nb > 1 ? (p.existante!.nb - 1 > 1 ? 'exemplaires en double' : 'exemplaire en double') : 'aucun doublon'}</span>
                </div>
              </div>
              <div className="fiche-collection-etat">
                <span>État de ma canette</span>
                <strong>{p.existante!.etat || 'Non renseigné'}</strong>
              </div>
            </section>

            {/* Partage des doubles désactivé dans les Réglages : pas de bloc Échanges. */}
            {p.existante!.partage_doubles !== false && (p.existante!.nb >= 2 || !!p.existante!.recherches) && (
              <div className="fiche-echanges" role="region" aria-label="Échanges">
                <span className="etiquette">Mes échanges</span>
                {!!p.existante!.recherches && (
                  <p>
                    <SearchCheck size={17} aria-hidden="true" />
                    {p.existante!.recherches} collectionneur{p.existante!.recherches > 1 ? 's' : ''} la cherche
                    {p.existante!.recherches > 1 ? 'nt' : ''}
                  </p>
                )}
                {p.existante!.nb >= 2 ? (
                  <p>
                    <Repeat2 size={17} aria-hidden="true" />
                    {`${p.existante!.nb - 1} double${p.existante!.nb > 2 ? 's' : ''} partagé${p.existante!.nb > 2 ? 's' : ''} (sans ton nom)`}
                  </p>
                ) : (
                  <p className="fiche-echanges-note">Dès 2 exemplaires, tes doubles sont partagés (réglable dans les Réglages).</p>
                )}
              </div>
            )}
            {p.existante!.notes && p.existante!.notes.trim() !== (p.existante!.description ?? '').trim() && (
              <div className="fiche-saveur fiche-notes">
                <span className="etiquette">Mes notes</span>
                <p>{p.existante!.notes}</p>
              </div>
            )}

            {!p.lectureSeule && (
            <div className="actions">
              <input
                ref={photoInput}
                type="file"
                accept="image/*"
                capture="environment"
                aria-label="Choisir une nouvelle photo de la canette"
                hidden
                onChange={(e) => {
                  const input = e.currentTarget
                  const fichier = input.files?.[0]
                  input.value = ''
                  if (fichier) void remplacerPhoto(fichier)
                }}
              />
              {/* La photo du Wiki prime : une photo personnelle ne serait pas affichée. */}
              {!p.existante!.photo_wiki && (
                <button
                  className="btn btn-fantome"
                  disabled={occupe}
                  onClick={() => photoInput.current?.click()}
                >
                  <ImagePlus size={18} />
                  {p.existante!.photo_version ? 'Remplacer la photo' : 'Ajouter une photo'}
                </button>
              )}
              {!p.existante!.photo_wiki && (
                <p className="sous">Ta photo deviendra celle de la fiche du Wiki, visible par tous.</p>
              )}
              {erreurPhoto && <p className="sous" role="alert">{erreurPhoto}</p>}
              <button className="btn btn-fantome" onClick={() => setEdition(true)}>
                Modifier la fiche
              </button>
              <button className="btn btn-fantome" onClick={p.surFermeture}>
                Scanner la suivante
              </button>
              <button
                className="btn btn-fantome btn-danger"
                disabled={occupe}
                onClick={() => {
                  if (confirm('Retirer définitivement cette canette ?'))
                    proteger(() => p.surSupprimer(p.ean))
                }}
              >
                Retirer de la collection
              </button>
            </div>
            )}

          </>
        )}
      </div>
    </div>
  )
}

function Formulaire({
  depart,
  nouvelle,
  canettes,
  surNonAutorise,
  occupe,
  libelle,
  surValider,
  surSelectionFiche,
  surAnnuler,
  dejaPossedee,
  surOuvrirExistante,
}: {
  depart: Canette
  nouvelle: boolean
  canettes: Canette[]
  surNonAutorise: () => void
  occupe: boolean
  libelle: string
  surValider: (c: Canette) => void
  surSelectionFiche: (ean: string) => void
  surAnnuler: () => void
  /** Création refusée (SM-036) : code de la canette déjà dans la collection. */
  dejaPossedee: string | null
  surOuvrirExistante: () => void
}) {
  const [c, setC] = useState<Canette>(depart)
  const [fiches, setFiches] = useState<FicheWiki[] | null>(null)
  const [erreurWiki, setErreurWiki] = useState<string | null>(null)
  const [chargementFiche, setChargementFiche] = useState<string | null>(null)
  const [erreurFiche, setErreurFiche] = useState<string | null>(null)
  const [ficheChoisie, setFicheChoisie] = useState<string | null>(null)
  const champ = <K extends keyof Canette>(k: K, v: Canette[K]) =>
    setC((prec) => ({ ...prec, [k]: v }))
  // Seule une nouvelle canette reçoit la forme canonique : une fiche existante garde son code.
  const codeCanonique = nouvelle ? (normaliserCodeBarres(c.ean) ?? c.ean) : c.ean

  const chargerWiki = useCallback(async () => {
    setErreurWiki(null)
    try {
      setFiches((await api.wiki()).fiches)
    } catch (erreur) {
      if (erreur instanceof NonAutorise) surNonAutorise()
      else setErreurWiki('Le Wiki est indisponible. Tu peux réessayer ou continuer sans suggestion.')
    }
  }, [surNonAutorise])

  useEffect(() => {
    if (nouvelle) void chargerWiki()
  }, [chargerWiki, nouvelle])

  const suggestions = useMemo(
    () => {
      const catalogue = fiches ?? []
      const parNom = suggererFiches(catalogue, c.nom)
      const parCode = trouverFicheParCodeBarres(catalogue, codeCanonique)
      return [...(parCode ? [parCode] : []), ...parNom.filter((fiche) => fiche.ean !== parCode?.ean)].slice(0, 4)
    },
    [fiches, c.nom, codeCanonique],
  )
  const ficheCodeBarres = trouverFicheParCodeBarres(fiches ?? [], codeCanonique)
  const ficheCodeDisponible =
    ficheCodeBarres && !canettes.some((canette) => canette.ean === ficheCodeBarres.ean)
      ? ficheCodeBarres
      : undefined
  const codeBarresDejaUtilise = canettes.find(
    (canette) => canette.ean === codeCanonique && canette.ean !== depart.ean,
  )
  const codeBarresLocal = nouvelle && c.ean.startsWith('LOCAL-')
  // À sa création, une canette sans code-barres reçoit un code tiré de son nom et rejoint le Wiki,
  // qui porte ces champs descriptifs ; une ancienne canette LOCAL- reste hors du Wiki.
  const champsWiki = codeBarresLocal || !c.ean.startsWith('LOCAL-')
  // Le Wiki garde la première valeur saisie : un champ déjà rempli ne se modifie pas depuis une collection.
  const valeursWiki = nouvelle ? fiches?.find((fiche) => fiche.ean === ficheChoisie) : depart
  const verrouille = (k: 'categorie' | 'flavor' | 'status' | 'region' | 'variante') => !!valeursWiki?.[k]
  const champsVerrouilles = (['categorie', 'flavor', 'status', 'region', 'variante'] as const).some(verrouille)
  // Nom et volume affichés viennent du Wiki : les modifier ici n'aurait aucun effet visible.
  const texteVerrouille = (k: 'nom' | 'volume') => !nouvelle && !!depart.dans_wiki && !!depart[k]
  // Le code n'est contrôlé qu'à la création : une fiche existante reste toujours modifiable.
  const codeBarresValide = !nouvelle || codeBarresLocal || normaliserCodeBarres(c.ean) !== null
  const codeBarresInvalide = nouvelle && !!c.ean && !codeBarresValide
  const quantiteInvalide = !Number.isInteger(c.nb) || c.nb < 1 || c.nb > 9999
  // Sans code-barres, le code de la fiche est tiré du nom : il est obligatoire.
  const nomRequis = codeBarresLocal && !c.nom.trim()
  // Le message n'apparaît qu'après un passage dans le champ : rien de rouge à l'ouverture du formulaire.
  const [nomQuitte, setNomQuitte] = useState(false)
  // Dernière catégorie remplie automatiquement depuis le nom (une catégorie choisie à la main n'est jamais écrasée).
  const categorieAuto = useRef('')
  const varianteAuto = useRef('')
  const choixFicheRequis =
    nouvelle && !!ficheCodeDisponible && ficheChoisie !== ficheCodeDisponible.ean
  const rechercheActive = c.nom.trim().length >= 2 || (c.ean.trim().length >= 2 && !c.ean.startsWith('LOCAL-'))
  const wikiEnChargement = nouvelle && rechercheActive && fiches === null && !erreurWiki

  const choisirFiche = async (fiche: FicheWiki) => {
    if (canettes.some((canette) => canette.ean === fiche.ean)) return
    setChargementFiche(fiche.ean)
    setErreurFiche(null)
    try {
      const photo = fiche.photo ? await api.wikiPhotoData(fiche.ean, fiche.photo) : null
      setC((prec) => ({
        ...prec,
        ean: fiche.ean,
        nom: fiche.nom,
        volume: fiche.volume,
        categorie: fiche.categorie,
        flavor: fiche.flavor,
        status: fiche.status,
        region: fiche.region,
        variante: fiche.variante,
        photo,
      }))
      setFicheChoisie(fiche.ean)
      surSelectionFiche(fiche.ean)
    } catch (erreur) {
      if (erreur instanceof NonAutorise) surNonAutorise()
      else setErreurFiche(
        erreur instanceof Error ? `Impossible de reprendre cette fiche : ${erreur.message}` : 'Impossible de reprendre cette fiche.',
      )
    } finally {
      setChargementFiche(null)
    }
  }

  // SM-041 : fiches proposées dans une liste collée sous le champ du nom, sans titre ; la toucher reprend la fiche
  // comme avant (« Utiliser cette fiche »). Une canette déjà dans la collection reste affichée mais non choisissable.
  const dejaAjoutee = (fiche: FicheWiki) => canettes.some((canette) => canette.ean === fiche.ean)
  const listeNom = useSuggestionsNom(
    'f-nom-suggestions',
    c.nom,
    // La fiche reprise n'est plus proposée : la liste se referme après le choix.
    nouvelle && rechercheActive && fiches ? suggestions.filter((fiche) => fiche.ean !== ficheChoisie) : [],
    (fiche) => void choisirFiche(fiche),
    (fiche) => !dejaAjoutee(fiche) && chargementFiche === null,
  )

  return (
    <>
      <div className="champs">
        {/* Canette sans code-barres : pas de champ, le code est tiré du nom à l'enregistrement. */}
        {!c.ean.startsWith('LOCAL-') && (
          <div>
            <label htmlFor="f-code-barres">Code-barres</label>
            <input
              id="f-code-barres"
              value={c.ean}
              readOnly={!nouvelle}
              inputMode="numeric"
              maxLength={64}
              aria-label="Code-barres de la canette"
              onChange={(e) => {
                const ean = e.target.value.trim()
                champ('ean', ean)
                setFicheChoisie(null)
                surSelectionFiche(ean)
              }}
            />
            {nouvelle && fiches && !ficheCodeBarres && codeInhabituel(c.ean, fiches) && (
              <p className="scan-avertissement">
                <AlertTriangle size={16} aria-hidden="true" />
                <span>
                  <b>Ce code ne ressemble pas à une Monster.</b> Vérifie-le ; tu peux quand même continuer.
                </span>
              </p>
            )}
          </div>
        )}
        <div>
          <label htmlFor="f-nom">Nom</label>
          <input
            id="f-nom"
            value={c.nom}
            placeholder="Monster Mango Loco"
            disabled={texteVerrouille('nom')}
            onChange={(e) => {
              const nom = e.target.value
              champ('nom', nom)
              // Catégorie citée dans le nom : remplie seule, sauf si elle a été choisie à la main ou vient du Wiki.
              if (nouvelle && !verrouille('categorie') && (!c.categorie || c.categorie === categorieAuto.current)) {
                const detectee = categorieDuNom(nom)
                categorieAuto.current = detectee
                champ('categorie', detectee)
              }
              if (nouvelle && !verrouille('variante') && (!c.variante || c.variante === varianteAuto.current)) {
                const detectee = varianteDuNom(nom)
                varianteAuto.current = detectee
                champ('variante', detectee)
              }
            }}
            {...(nouvelle ? listeNom.champ : {})}
            onBlur={() => {
              if (nouvelle) listeNom.champ.onBlur()
              setNomQuitte(true)
            }}
          />
          {nouvelle && (
            <SuggestionsNom
              liste={listeNom.liste}
              detail={(fiche) =>
                [
                  fiche.volume,
                  dejaAjoutee(fiche) ? 'déjà dans ta collection' : chargementFiche === fiche.ean ? 'chargement…' : null,
                ].filter(Boolean).join(' · ')
              }
            />
          )}
          {nouvelle && rechercheActive && erreurWiki && (
            <div className="suggestions-wiki-erreur" role="alert">
              {erreurWiki}
              <button className="btn btn-fantome" type="button" onClick={() => void chargerWiki()}>
                Réessayer
              </button>
            </div>
          )}
          {erreurFiche && <p className="suggestions-wiki-erreur" role="alert">{erreurFiche}</p>}
        </div>
        <div>
          <label htmlFor="f-volume">Volume</label>
          <ChampVolume
            id="f-volume"
            valeur={c.volume}
            desactive={texteVerrouille('volume')}
            surChange={(v) => champ('volume', v)}
          />
        </div>
        {champsWiki && (
          <>
            {(champsVerrouilles || texteVerrouille('nom')) && (
              <p className="sous">
                Nom, volume, catégorie, saveur, variante, statut et région viennent du Wiki partagé : seuls les champs
                encore vides peuvent être complétés ici.
              </p>
            )}
            <div>
              <label htmlFor="f-categorie">Catégorie</label>
              <select
                id="f-categorie"
                value={c.categorie}
                disabled={verrouille('categorie')}
                onChange={(e) => champ('categorie', e.target.value)}
              >
                <option value="">Non renseignée</option>
                {CATEGORIES.map((categorie) => (
                  <option key={categorie} value={categorie}>{categorie}</option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="f-flavor">Saveur</label>
              <ChampSaveur
                id="f-flavor"
                valeur={c.flavor}
                desactive={verrouille('flavor')}
                surChange={(v) => champ('flavor', v)}
              />
            </div>
            <div>
              <label htmlFor="f-variante">Variante</label>
              <ChampVariante
                id="f-variante"
                valeur={c.variante ?? ''}
                desactive={verrouille('variante')}
                surChange={(v) => champ('variante', v)}
              />
            </div>
            <div className="duo">
              <div>
                <label htmlFor="f-status">Status</label>
                <select id="f-status" value={c.status} disabled={verrouille('status')} onChange={(e) => champ('status', e.target.value)}>
                  <option value="">Non renseigné</option>
                  {/* Une Nouveauté déjà validée reste affichée, mais ne se choisit pas ici. */}
                  {[...STATUTS_COLLECTION, ...(c.status === 'Nouveauté' ? ['Nouveauté'] : [])].map((status) => (
                    <option key={status} value={status}>{libelleStatut(status)}</option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor="f-region">Pays</label>
                <select id="f-region" value={c.region} disabled={verrouille('region')} onChange={(e) => champ('region', e.target.value)}>
                  <option value="">Non renseignée</option>
                  {REGIONS.map((region) => (
                    <option key={region} value={region}>{region}</option>
                  ))}
                </select>
              </div>
            </div>
          </>
        )}
        {!nouvelle && (
          <div className="duo">
            <div>
              <label htmlFor="f-etat">État</label>
              <select id="f-etat" value={c.etat} onChange={(e) => champ('etat', e.target.value)}>
                {ETATS.map((etat) => (
                  <option key={etat} value={etat}>{etat}</option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="f-nb">Quantité</label>
              <input
                id="f-nb"
                type="number"
                min={1}
                max={9999}
                value={c.nb}
                onChange={(e) => champ('nb', Number(e.target.value))}
              />
            </div>
          </div>
        )}
        <div>
          <label htmlFor="f-notes">Notes</label>
          <textarea
            id="f-notes"
            rows={3}
            maxLength={4000}
            value={c.notes}
            onChange={(e) => champ('notes', e.target.value)}
          />
        </div>
        <div className="photo-zone">
          <CameraIcon size={22} />
          Photo de la canette (facultatif — si la fiche du Wiki n’a pas encore de photo, celle-ci y sera publiée)
          <input
            type="file"
            accept="image/*"
            capture="environment"
            aria-label="Photo de la canette"
            onChange={async (e) => {
              const f = e.target.files?.[0]
              if (f) champ('photo', await reduirePhoto(f))
            }}
          />
          {c.photo && <img src={c.photo} alt="" />}
        </div>
      </div>
      {codeBarresInvalide && (
        <p className="suggestions-wiki-erreur" role="alert">
          Code-barres invalide : il doit compter 8, 12 ou 13 chiffres, clé de contrôle comprise.
        </p>
      )}
      {nomRequis && nomQuitte && (
        <p className="suggestions-wiki-erreur" role="alert">
          Donne un nom à la canette, c’est lui qui identifie sa fiche dans le Wiki.
        </p>
      )}
      {quantiteInvalide && (
        <p className="suggestions-wiki-erreur" role="alert">
          La quantité doit être comprise entre 1 et 9999.
        </p>
      )}
      {codeBarresDejaUtilise && (
        <p className="suggestions-wiki-erreur" role="alert">
          Ce code-barres est déjà utilisé par « {codeBarresDejaUtilise.nom || 'une autre canette'} » dans ta collection.
        </p>
      )}
      {choixFicheRequis && (
        <p className="suggestions-wiki-erreur" role="alert">
          Choisis la fiche existante du Wiki avant l’ajout pour éviter un doublon.
        </p>
      )}
      {dejaPossedee && (
        <div className="suggestions-wiki-erreur" role="alert">
          <p>Tu as déjà cette canette dans ta collection : rien n’a été modifié.</p>
          <button type="button" className="btn btn-fantome" onClick={surOuvrirExistante}>
            Ouvrir ma canette
          </button>
        </div>
      )}
      <div className="actions">
        <button
          className="btn btn-primaire actions-principal"
          disabled={
            occupe || !c.ean.trim() || !codeBarresValide || !!codeBarresDejaUtilise ||
            choixFicheRequis || wikiEnChargement || quantiteInvalide || nomRequis
          }
          onClick={() => surValider({ ...c, ean: codeCanonique })}
        >
          {occupe ? 'Enregistrement…' : libelle}
        </button>
        <button className="btn btn-fantome" onClick={surAnnuler}>
          Annuler
        </button>
      </div>
    </>
  )
}
