import { useEffect, useState } from 'react'
import { ArrowLeft, Bell, ChevronRight, Cpu, Database, Eraser, Lock, MessagesSquare, Radio, Repeat2, ShieldCheck, Sparkles, UserCog, Trash2, UserRound, Users } from 'lucide-react'
import { api, ErreurAPI, jeton, NonAutorise } from '../api'
import { CONTACT, URL_ADMINISTRATION } from '../config'
import { consentement, definirConsentement, EVENEMENT_CONSENTEMENT } from '../suivi'
import { moteurNatif } from '../scanner'
import { activerNotifications, desactiverNotifications, notificationsActives, notificationsPossibles } from '../notifications'
import LienInstagram from './LienInstagram'
import { oublierDonneesLocales } from '../notificationsVues'
import { dateSuppression, dateSuppressionSiDemandee, DELAI_SUPPRESSION_JOURS } from '../suppression'

type Props = {
  emailUtilisateur: string
  joignable: boolean
  surVerrouiller: () => void
  /** Page Nouveautés (CHANGELOG.md) ; « admin » : la rubrique Coulisses y est montrée (statut donné par le serveur). */
  surNouveautes: (admin: boolean) => void
  /** Nombre de canettes de la collection (pour la confirmation du vidage). */
  nbCanettes: number
  surCollectionVidee: (retirees: number) => void
  /** Après un changement de réglage qui touche la collection (partage des doubles) : la recharger. */
  surPreferencesChangees: () => Promise<void>
  /** Suppression demandée (m2) : date d'effacement (JJ/MM/AAAA), annoncée sur l'accueil public après la déconnexion. */
  surSuppressionDemandee?: (date: string) => void
  /** Affichage de démonstration accessible sans compte, sans lecture ni écriture de préférences. */
  lectureSeule?: boolean
  surInscription?: () => void
  /** Ouvre le centre des notifications et des échanges. */
  surNotifications?: () => void
}


export default function Settings({
  emailUtilisateur, joignable, surVerrouiller, surNouveautes, nbCanettes, surCollectionVidee, surPreferencesChangees,
  surSuppressionDemandee,
  lectureSeule = false,
  surInscription,
  surNotifications,
}: Props) {
  const [sante, setSante] = useState<{ status: string; version: string; references: number } | null>(null)
  const [categorieActive, setCategorieActive] = useState<'compte' | 'collection' | 'communaute' | 'notifications' | 'confidentialite' | null>(null)

  // Statut de propriétaire (OWNER_EMAIL), donné par le serveur (/auth/moi) : sinon le bouton reste caché.
  // null tant que le serveur n'a pas répondu : le bouton de suppression n'apparaît qu'une fois la réponse connue
  // (sinon il s'affichait puis disparaissait pour le propriétaire, dont le compte ne peut pas être supprimé).
  const [proprietaire, setProprietaire] = useState<boolean | null>(null)
  const [erreurCompte, setErreurCompte] = useState<string | null>(null)
  // Vidage de la collection : panneau de confirmation, puis appel à l'API.
  const [vidage, setVidage] = useState(false)
  const [vidageEnCours, setVidageEnCours] = useState(false)
  // Panneau de confirmation de la suppression : conséquences, puis adresse du compte à saisir.
  const [suppression, setSuppression] = useState(false)
  const [saisieSuppression, setSaisieSuppression] = useState('')
  const [suppressionEnCours, setSuppressionEnCours] = useState(false)
  const adresseConfirmee = saisieSuppression.trim().toLowerCase() === emailUtilisateur.toLowerCase()
  const [mesure, setMesure] = useState(consentement)

  useEffect(() => {
    const maj = () => setMesure(consentement())
    window.addEventListener(EVENEMENT_CONSENTEMENT, maj)
    return () => window.removeEventListener(EVENEMENT_CONSENTEMENT, maj)
  }, [])

  const quitter = () => {
    jeton.effacer()
    surVerrouiller()
  }

  const supprimerCompte = async () => {
    if (!adresseConfirmee || suppressionEnCours) return
    setErreurCompte(null)
    setSuppressionEnCours(true)
    try {
      // Suppression programmée dans 30 jours (#3) : toutes les sessions sont révoquées côté serveur ; cet appareil
      // oublie ses données locales et vide sa copie hors ligne (jeton.effacer → viderCachePrive, #38).
      const r = await api.supprimerCompte(saisieSuppression)
      oublierDonneesLocales(emailUtilisateur)
      surSuppressionDemandee?.(r?.suppression_prevue_le ? dateSuppression(r.suppression_prevue_le) : dateSuppressionSiDemandee())
      quitter()
    } catch (e) {
      if (e instanceof NonAutorise) surVerrouiller()
      // Signalement en cours d'examen (#3) : le serveur explique pourquoi et à qui écrire.
      else if (e instanceof ErreurAPI && e.status === 409) setErreurCompte(e.detail)
      else setErreurCompte('Demande impossible, réessaie avec le réseau. Ton compte n’a pas été supprimé.')
    } finally {
      setSuppressionEnCours(false)
    }
  }

  const fermerSuppression = () => {
    setSuppression(false)
    setSaisieSuppression('')
    setErreurCompte(null)
  }

  const viderCollection = async () => {
    setErreurCompte(null)
    setVidageEnCours(true)
    try {
      const { retirees } = await api.viderCollection()
      setVidage(false)
      surCollectionVidee(retirees)
    } catch (e) {
      if (e instanceof NonAutorise) surVerrouiller()
      else setErreurCompte('Vidage impossible, réessaie avec le réseau. Ta collection n’a pas été modifiée.')
    } finally {
      setVidageEnCours(false)
    }
  }

  // Partage des doubles (réglage du compte) : null tant que le serveur n'a pas répondu.
  const [partage, setPartage] = useState<boolean | null>(null)
  const [partageOccupe, setPartageOccupe] = useState(false)
  const [partagePhotos, setPartagePhotos] = useState(true)
  const [nomPublic, setNomPublic] = useState('')
  const [communauteOccupe, setCommunauteOccupe] = useState(false)
  // Une seule requête (P-F-02) : /auth/moi donne le partage des doubles, le statut de propriétaire, la version du
  // service et le nombre de canettes (avant : /auth/moi, /health et /stats). Sans réponse (hors ligne…) : on ne
  // sait pas, rien n'est affiché.
  useEffect(() => {
    if (lectureSeule) return
    api
      .moi()
      .then((m) => {
        setPartage(m.partage_doubles ?? true)
        setPartagePhotos(m.partage_photos ?? true)
        setNomPublic(m.nom_public ?? '')
        setProprietaire(m.proprietaire ?? null)
        setSante(m.version !== undefined && m.references !== undefined
          ? { status: 'ok', version: m.version, references: m.references }
          : null)
      })
      .catch(() => {
        setPartage(null)
        setSante(null)
        setProprietaire(null)
      })
  }, [joignable, lectureSeule])

  const basculerPartage = async () => {
    if (partage === null) return
    setErreurCompte(null)
    setPartageOccupe(true)
    try {
      setPartage((await api.reglerPartageDoubles(!partage)).partage_doubles)
      await surPreferencesChangees()
    } catch (e) {
      if (e instanceof NonAutorise) surVerrouiller()
      else setErreurCompte('Réglage non modifié, réessaie avec le réseau.')
    } finally {
      setPartageOccupe(false)
    }
  }

  const [communauteEnregistre, setCommunauteEnregistre] = useState(false)
  const enregistrerPreferencesCommunaute = async () => {
    setErreurCompte(null)
    setCommunauteOccupe(true)
    setCommunauteEnregistre(false)
    try {
      const r = await api.reglerCommunaute(partagePhotos, nomPublic.trim())
      setPartagePhotos(r.partage_photos)
      setNomPublic(r.nom_public)
      setCommunauteEnregistre(true)
    } catch (e) {
      if (e instanceof NonAutorise) surVerrouiller()
      else setErreurCompte('Préférences de communauté non enregistrées. Réessaie.')
    } finally {
      setCommunauteOccupe(false)
    }
  }

  // Notifications système de cet appareil (messages du service) : null tant que l'état n'est pas connu.
  const possibles = notificationsPossibles()
  const [notifs, setNotifs] = useState<boolean | null>(null)
  const [notifsOccupe, setNotifsOccupe] = useState(false)
  useEffect(() => {
    if (!lectureSeule && possibles) notificationsActives().then(setNotifs).catch(() => setNotifs(false))
  }, [possibles, lectureSeule])

  const basculerNotifs = async () => {
    setErreurCompte(null)
    setNotifsOccupe(true)
    try {
      if (notifs) {
        await desactiverNotifications()
        setNotifs(false)
      } else {
        const r = await activerNotifications()
        setNotifs(r === 'active')
        if (r === 'refusee') setErreurCompte('Notifications refusées : autorise-les dans les réglages du téléphone.')
        if (r === 'indisponible') setErreurCompte('Notifications indisponibles pour le moment.')
        if (r === 'sans-service-worker') {
          setErreurCompte('Notifications indisponibles ici : elles fonctionnent sur le site en ligne, dans l’appli installée.')
        }
      }
    } catch (e) {
      if (e instanceof NonAutorise) surVerrouiller()
      else setErreurCompte('Notifications non modifiées, réessaie avec le réseau.')
    } finally {
      setNotifsOccupe(false)
    }
  }

  if (lectureSeule) {
    const categories = [
      { id: 'compte' as const, titre: 'Compte et application', detail: 'Informations générales et version', icon: <UserRound size={20} /> },
      { id: 'collection' as const, titre: 'Ma collection', detail: 'Partage des doubles', icon: <Repeat2 size={20} /> },
      { id: 'communaute' as const, titre: 'Communauté', detail: 'Pseudonyme et partage des photos', icon: <Users size={20} /> },
      { id: 'notifications' as const, titre: 'Notifications', detail: 'Alertes et messages StackMonsters', icon: <Bell size={20} /> },
      { id: 'confidentialite' as const, titre: 'Confidentialité', detail: 'Données personnelles et préférences', icon: <ShieldCheck size={20} /> },
    ]
    const titreCategorie = categories.find((c) => c.id === categorieActive)?.titre
    return (
      <section className="collec reglages">
        <span className="lueur-page" aria-hidden="true" />
        <div className="collec-contenu">
          <div className="collec-tete reglages-entete">
            {categorieActive && <button type="button" className="reglages-retour" onClick={() => setCategorieActive(null)}><ArrowLeft size={18} /> Tous les réglages</button>}
            <h1 className="collec-titre">{categorieActive ? <><span>Mes réglages / </span><b>{titreCategorie}</b></> : <>Mes <b>réglages.</b></>}</h1>
          </div>
          <span className="accueil-public-trait" aria-hidden="true" />
          {!categorieActive ? (
            <>
              <div className="reglages-compte reglages-compte-visiteur">
                <span className="reglages-avatar"><UserRound size={24} /></span>
                <div className="reglages-compte-texte"><span className="reglages-etiquette">Mode visiteur</span><b>Aperçu des réglages</b></div>
              </div>
              <p className="reglages-aide">Explore les différentes catégories. Les préférences sont présentées à titre d’aperçu et ne sont pas modifiables sans compte.</p>
              <div className="reglages-categories">
                {categories.map((c) => (
                  <button type="button" className="reglages-categorie" key={c.id} onClick={() => setCategorieActive(c.id)}>
                    <span className="reglages-categorie-icone">{c.icon}</span>
                    <span className="reglages-categorie-texte"><b>{c.titre}</b><small>{c.detail}</small></span>
                    <ChevronRight size={19} />
                  </button>
                ))}
              </div>
            </>
          ) : (
            <div className="reglages-page-categorie">
              <div className="reglages-apercu-badge">APERÇU VISITEUR · LECTURE SEULE</div>
              {categorieActive === 'compte' && <>
                <div className="reglages-carte"><div className="reglages-info"><span className="libelle"><Database size={17} /> Fiches du Wiki</span><span className="valeur">Catalogue partagé</span></div><div className="reglages-info"><span className="libelle"><Radio size={17} /> Version</span><span className="valeur">{__VERSION_APP__}</span></div><div className="reglages-info"><span className="libelle"><Cpu size={17} /> Lecteur de code-barres</span><span className="valeur">{moteurNatif() ? 'Natif' : 'ZXing'}</span></div></div>
                <p className="reglages-aide">Les informations de compte et les fonctions personnelles apparaîtront ici après inscription.</p>
              </>}
              {categorieActive === 'collection' && <>
                <h2 className="reglages-titre">Partage des doubles</h2>
                <div className="reglages-carte"><div className="reglages-info"><span className="libelle"><Repeat2 size={17} /> Partager mes doubles</span><span className="valeur">Activé ou désactivé</span></div><p className="reglages-aide">Lorsque le partage est activé, les autres collectionneurs peuvent être informés qu’un exemplaire est disponible pour un échange, sans voir ton identité.</p></div>
              </>}
              {categorieActive === 'communaute' && <>
                <h2 className="reglages-titre">Profil communautaire</h2>
                <div className="reglages-carte"><label className="reglages-champ">Pseudonyme affiché<input value="Ton pseudonyme" readOnly disabled /></label><div className="reglages-info"><span className="libelle"><Users size={17} /> Partage des photos</span><span className="valeur">Selon tes préférences</span></div><p className="reglages-aide">Choisis le nom visible par les autres membres et décide si les photos de ta collection apparaissent dans le fil.</p></div>
              </>}
              {categorieActive === 'notifications' && <>
                <h2 className="reglages-titre">Notifications</h2>
                <div className="reglages-carte"><div className="reglages-info"><span className="libelle"><Bell size={17} /> Notifications système</span><span className="valeur">Selon appareil</span></div><p className="reglages-aide">Les messages importants de StackMonsters peuvent être reçus dans l’application et, si ton appareil le permet, sous forme de notification système.</p><div className="reglages-info"><span className="libelle"><MessagesSquare size={17} /> Centre de notifications</span><span className="valeur">Réservé aux membres</span></div></div>
              </>}
              {categorieActive === 'confidentialite' && <>
                <h2 className="reglages-titre">Tes données</h2>
                <div className="reglages-carte"><p className="reglages-aide">Retrouve les informations sur les données personnelles, les échanges et la gestion de ton compte dans la politique de confidentialité.</p><button type="button" className="accueil-co-secondaire" onClick={() => { window.location.hash = 'confidentialite' }}><ShieldCheck size={18} /> Lire la politique de confidentialité</button></div>
              </>}
              <div className="reglages-carte reglages-creer-compte"><h2 className="reglages-titre">Tes réglages, à toi</h2><p className="reglages-aide">Crée un compte pour enregistrer tes préférences et retrouver tes réglages sur tes appareils.</p><button type="button" className="accueil-co-secondaire reglages-enregistrer" onClick={surInscription}>Créer un compte</button></div>
            </div>
          )}
          <LienInstagram />
        </div>
      </section>
    )
  }

  return (
    <section className="collec reglages">
      <span className="lueur-page" aria-hidden="true" />

      <div className="collec-contenu">
        <div className="collec-tete reglages-entete">
          {categorieActive && <button type="button" className="reglages-retour" onClick={() => setCategorieActive(null)}><ArrowLeft size={18} /> Tous les réglages</button>}
          <h1 className="collec-titre">{categorieActive ? <><span>Mes réglages / </span><b>{{compte:'Compte et application',collection:'Ma collection',communaute:'Communauté',notifications:'Notifications',confidentialite:'Confidentialité'}[categorieActive]}</b></> : <>Mes <b>réglages.</b></>}</h1>
        </div>
        <span className="accueil-public-trait" aria-hidden="true" />
        {!categorieActive && (
          <div className="reglages-categories">
            <div className="reglages-compte reglages-compte-visiteur">
              <span className="reglages-avatar"><UserRound size={24} /></span>
              <div className="reglages-compte-texte"><span className="reglages-etiquette">Compte</span><b>{emailUtilisateur || '—'}</b></div>
            </div>
            <button type="button" className="reglages-categorie" onClick={() => setCategorieActive('compte')}><span className="reglages-categorie-icone"><UserRound size={20} /></span><span className="reglages-categorie-texte"><b>Compte et application</b><small>Informations, version et sécurité du compte</small></span><ChevronRight size={19} /></button>
            <button type="button" className="reglages-categorie" onClick={() => setCategorieActive('collection')}><span className="reglages-categorie-icone"><Repeat2 size={20} /></span><span className="reglages-categorie-texte"><b>Ma collection</b><small>Partage des doubles et gestion de la collection</small></span><ChevronRight size={19} /></button>
            <button type="button" className="reglages-categorie" onClick={() => setCategorieActive('communaute')}><span className="reglages-categorie-icone"><Users size={20} /></span><span className="reglages-categorie-texte"><b>Communauté</b><small>Pseudonyme et partage des photos</small></span><ChevronRight size={19} /></button>
            <button type="button" className="reglages-categorie" onClick={() => setCategorieActive('notifications')}><span className="reglages-categorie-icone"><Bell size={20} /></span><span className="reglages-categorie-texte"><b>Notifications</b><small>Alertes et centre de notifications</small></span><ChevronRight size={19} /></button>
            <button type="button" className="reglages-categorie" onClick={() => setCategorieActive('confidentialite')}><span className="reglages-categorie-icone"><ShieldCheck size={20} /></span><span className="reglages-categorie-texte"><b>Confidentialité</b><small>Données personnelles et préférences</small></span><ChevronRight size={19} /></button>
          </div>
        )}
        {categorieActive && <div className="reglages-page-categorie">

{categorieActive === 'compte' && (
          <>
        {/* Compte : adresse du compte connecté, en tête. */}
        <div className="reglages-carte reglages-compte">
          <span className="reglages-avatar" aria-hidden="true">
            <UserRound size={24} />
          </span>
          <div className="reglages-compte-texte">
            <span className="reglages-etiquette">Compte</span>
            <b>{emailUtilisateur || '—'}</b>
          </div>
        </div>

        <h2 className="reglages-titre">Service</h2>
        <div className="reglages-carte">
          <div className="reglages-info">
            <span className="libelle">
              <Database size={17} />
              Fiches en base
            </span>
            <span className="valeur">{sante ? sante.references : '—'}</span>
          </div>
          <div className="reglages-info">
            <span className="libelle">
              <Radio size={17} />
              Version
            </span>
            <span className="valeur">
              {/* Une version d'API différente signale un déploiement incomplet ou un cache périmé. */}
              {!sante || sante.version === __VERSION_APP__ ? __VERSION_APP__ : `${__VERSION_APP__} · service ${sante.version}`}
            </span>
          </div>
          <div className="reglages-info">
            <span className="libelle">
              <Cpu size={17} />
              Lecteur de code-barres
            </span>
            <span className="valeur">{moteurNatif() ? 'Natif' : 'ZXing'}</span>
          </div>
        </div>

        {/* Nouveautés de l'application, pour tous les membres (contenu de CHANGELOG.md, disponible hors ligne). */}
        <div className="reglages-actions reglages-admin">
          <button className="accueil-co-secondaire" onClick={() => surNouveautes(proprietaire === true)}>
            <Sparkles size={18} />
            Nouveautés
          </button>
          {/* Administration : réservée au propriétaire (OWNER_EMAIL), dans le Dashboard (SM-038). Le lien seul ne donne
              aucun droit : le Dashboard demande la connexion du compte propriétaire et l'API refuse tout autre compte. */}
          {proprietaire === true && (
            <a className="accueil-co-secondaire" href={URL_ADMINISTRATION} target="_blank" rel="noopener noreferrer">
              <UserCog size={18} />
              Administration
            </a>
          )}
        </div>

        <h2 className="reglages-titre">Compte et confidentialité</h2>
        <div className="reglages-actions">
            </>
        )}
      {categorieActive === 'collection' && (
          <>
          {/* Seul réglage du partage : activé, toutes les canettes en 2 exemplaires ou plus comptent comme doubles. */}
          <button
            className={`accueil-co-secondaire reglages-bascule${partage ? ' actif' : ''}`}
            role="switch"
            aria-checked={partage === true}
            disabled={partage === null || partageOccupe}
            onClick={() => void basculerPartage()}
          >
            <Repeat2 size={18} />
            Partage des doubles
            <span className="reglages-bascule-etat">{partage === null ? '…' : partage ? 'Activé' : 'Désactivé'}</span>
          </button>
          </>
        )}
        {categorieActive === 'notifications' && (
          <>
          {/* Notifications système : sur iPhone, seulement dans l'appli installée (sinon le bouton n'apparaît pas). */}
          {possibles && (
            <button
              className={`accueil-co-secondaire reglages-bascule${notifs ? ' actif' : ''}`}
              role="switch"
              aria-checked={notifs === true}
              disabled={notifs === null || notifsOccupe}
              onClick={() => void basculerNotifs()}
            >
              <Bell size={18} />
              Notifications
              <span className="reglages-bascule-etat">{notifs === null ? '…' : notifs ? 'Activées' : 'Désactivées'}</span>
            </button>
          )}
          <div className="reglages-carte reglages-centre-notifs">
            <h2 className="reglages-titre">Centre de notifications</h2>
            <p className="reglages-aide">Retrouve les messages de StackMonsters, les alertes liées aux échanges et tes conversations.</p>
            <button type="button" className="accueil-co-secondaire" onClick={surNotifications}><Bell size={18} /> Ouvrir mes notifications <ChevronRight size={18} /></button>
          </div>
          </>
        )}
        {categorieActive === 'communaute' && (
          <>
          <div className="reglages-communaute">
            <div className="reglages-communaute-titre">
              <Users size={18} />
              <b>Communauté</b>
            </div>
            <label className="reglages-champ">
              Pseudonyme affiché
              <input value={nomPublic} maxLength={40} placeholder="Ton pseudo (40 caractères max)" onChange={(e) => { setNomPublic(e.target.value); setCommunauteEnregistre(false) }} />
            </label>
            <button
              className={`accueil-co-secondaire reglages-bascule${partagePhotos ? ' actif' : ''}`}
              role="switch"
              aria-checked={partagePhotos}
              disabled={communauteOccupe}
              onClick={() => { setPartagePhotos((v) => !v); setCommunauteEnregistre(false) }}
            >
              Partager mes photos dans le fil
              <span className="reglages-bascule-etat">{partagePhotos ? 'Activé' : 'Désactivé'}</span>
            </button>
            <p className="reglages-aide">Activé par défaut pour tous les comptes. Les photos personnelles de ta collection, ton pseudonyme et leur date d’ajout sont visibles par les membres connectés. Tu peux désactiver le partage à tout moment.</p>
            <button className="accueil-co-secondaire reglages-enregistrer" disabled={communauteOccupe} onClick={() => void enregistrerPreferencesCommunaute()}>
              {communauteOccupe ? 'Enregistrement…' : 'Enregistrer les préférences'}
            </button>
            {communauteEnregistre && <span className="reglages-succes">Préférences enregistrées.</span>}
          </div>
          </>
        )}
        {categorieActive === 'confidentialite' && (
          <>
          <button className="accueil-co-secondaire" onClick={() => { window.location.hash = 'confidentialite' }}>
            <ShieldCheck size={18} />
            Confidentialité
          </button>
          {import.meta.env.PROD && (
            <button className="accueil-co-secondaire" onClick={() => definirConsentement(mesure === 'oui' ? 'non' : 'oui')}>
              <Radio size={18} />
              {mesure === 'oui' ? 'Refuser la mesure d’audience' : 'Accepter la mesure d’audience'}
            </button>
          )}
          </>
        )}
        {categorieActive === 'compte' && (
          <>
          <span className="reglages-espace" aria-hidden="true" />
          {/* Réservé au propriétaire : masqué pour les comptes ordinaires. */}
          {proprietaire === true && !vidage && (
            <button
              className="accueil-co-secondaire reglages-danger"
              disabled={nbCanettes === 0}
              onClick={() => {
                setSuppression(false)
                setVidage(true)
              }}
            >
              <Eraser size={18} />
              {nbCanettes === 0 ? 'Collection déjà vide' : 'Vider ma collection'}
            </button>
          )}
          <button
            className="accueil-co-secondaire"
            onClick={() => {
              void api.deconnexion().catch(() => {})
              jeton.effacer()
              surVerrouiller()
            }}
          >
            <Lock size={18} />
            Se déconnecter
          </button>
          {/* Suppression du compte par le membre lui-même (#3) ; jamais pour le compte propriétaire. */}
          {proprietaire === false && !suppression && (
            <button
              className="accueil-co-secondaire reglages-danger"
              onClick={() => {
                setVidage(false)
                setSuppression(true)
              }}
            >
              <Trash2 size={18} />
              Supprimer mon compte
            </button>
          )}
        </div>
        {vidage && (
          <div className="reglages-suppression" role="region" aria-labelledby="titre-vidage">
            <h3 id="titre-vidage">
              <Eraser size={18} /> Vider ta collection ?
            </h3>
            <p>
              {nbCanettes > 1 ? `Les ${nbCanettes} canettes` : 'La canette'} de ta collection {nbCanettes > 1 ? 'seront retirées' : 'sera retirée'}{' '}
              définitivement, avec leurs quantités, états, notes et photos. Impossible de revenir en arrière.
            </p>
            <p>Ton compte reste ouvert, et les fiches du Wiki ne changent pas : tu pourras rescanner tes canettes.</p>
            <div className="reglages-suppression-actions">
              <button type="button" className="accueil-co-secondaire" onClick={() => setVidage(false)}>
                Annuler
              </button>
              <button
                type="button"
                className="accueil-co-secondaire reglages-danger"
                disabled={vidageEnCours}
                onClick={() => void viderCollection()}
              >
                <Eraser size={18} />
                {vidageEnCours ? 'Vidage…' : 'Vider'}
              </button>
            </div>
          </div>
        )}
        {proprietaire === false && suppression && (
          <form
            className="reglages-suppression"
            aria-labelledby="titre-suppression"
            onSubmit={(e) => {
              e.preventDefault()
              void supprimerCompte()
            }}
          >
            <h3 id="titre-suppression">
              <Trash2 size={18} /> Supprimer ton compte ?
            </h3>
            <p>
              Effacé définitivement le <b>{dateSuppressionSiDemandee()}</b>, dans {DELAI_SUPPRESSION_JOURS} jours, sans
              retour possible ensuite :
            </p>
            <ul>
              <li>ta collection : canettes, quantités, états, notes et photos ;</li>
              <li>ton compte et ton adresse e-mail ;</li>
              <li>tes échanges et tes messages.</li>
            </ul>
            <p>Dès maintenant :</p>
            <ul>
              <li>ton compte est désactivé et tu es déconnecté de tous tes appareils ;</li>
              <li>la copie hors ligne gardée sur cet appareil est effacée ;</li>
              <li>les autres membres ne voient plus ta collection, tes doubles ni tes recherches ;</li>
              <li>tes échanges en cours sont annulés.</li>
            </ul>
            <p>
              Si tu changes d’avis, reconnecte-toi avec ton adresse avant cette date : tu pourras annuler la
              suppression et retrouver ton compte (les échanges annulés le restent).
            </p>
            <p>
              Reste dans le Wiki, sans aucun lien avec toi : les fiches que tu as créées ou complétées, les photos
              devenues celles d’une fiche, tes propositions et tes signalements. Ils n’ont jamais été rattachés à ton
              compte ; le responsable du Wiki peut retirer une photo sur demande.
            </p>
            <p>
              Pour garder une copie de tes données, écris d’abord à <a href={`mailto:${CONTACT}`}>{CONTACT}</a>.
            </p>
            <label htmlFor="confirmation-suppression">
              Pour confirmer, saisis ton adresse : <b>{emailUtilisateur}</b>
            </label>
            <input
              id="confirmation-suppression"
              type="email"
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              value={saisieSuppression}
              onChange={(e) => setSaisieSuppression(e.target.value)}
            />
            <div className="reglages-suppression-actions">
              <button type="button" className="accueil-co-secondaire" onClick={fermerSuppression}>
                Annuler
              </button>
              <button
                type="submit"
                className="accueil-co-secondaire reglages-danger"
                disabled={!adresseConfirmee || suppressionEnCours}
              >
                <Trash2 size={18} />
                {suppressionEnCours ? 'Patiente…' : `Supprimer dans ${DELAI_SUPPRESSION_JOURS} jours`}
              </button>
            </div>
          </form>
        )}
          </>
        )}
                </div>}
        {erreurCompte && <p className="reglages-alerte" role="alert">{erreurCompte}</p>}

        <LienInstagram />
      </div>
    </section>
  )
}
