import { useEffect, useState, type ReactNode } from 'react'
import { ArrowLeft, Bell, ChevronRight, Cpu, Database, Eraser, Lock, Radio, Repeat2, ShieldCheck, Sparkles, UserCog, Trash2, UserRound, Users } from 'lucide-react'
import { api, ErreurAPI, jeton, NonAutorise } from '../api'
import { CONTACT, URL_ADMINISTRATION } from '../config'
import { consentement, definirConsentement, EVENEMENT_CONSENTEMENT } from '../suivi'
import { activerNotifications, desactiverNotifications, notificationsActives, notificationsPossibles } from '../notifications'
import LienInstagram from './LienInstagram'
import { oublierDonneesLocales } from '../notificationsVues'
import { dateSuppression, dateSuppressionSiDemandee, DELAI_SUPPRESSION_JOURS } from '../suppression'

// Le navigateur utilise BarcodeDetector lorsqu'il est disponible, sinon le lecteur ZXing.
const moteurNatif = () => typeof window !== 'undefined' && 'BarcodeDetector' in window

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
  /** Ouvre le centre des notifications et des échanges. */
  surNotifications?: () => void
}


export default function Settings({
  emailUtilisateur, joignable, surVerrouiller, surNouveautes, nbCanettes, surCollectionVidee, surPreferencesChangees,
  surSuppressionDemandee,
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
  const [nomPublic, setNomPublic] = useState('')
  const [communauteOccupe, setCommunauteOccupe] = useState(false)
  // Une seule requête (P-F-02) : /auth/moi donne le partage des doubles, le statut de propriétaire, la version du
  // service et le nombre de canettes (avant : /auth/moi, /health et /stats). Sans réponse (hors ligne…) : on ne
  // sait pas, rien n'est affiché.
  useEffect(() => {
    api
      .moi()
      .then((m) => {
        setPartage(m.partage_doubles ?? true)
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
  }, [joignable])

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
      const r = await api.reglerCommunaute(true, nomPublic.trim())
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
    if (possibles) notificationsActives().then(setNotifs).catch(() => setNotifs(false))
  }, [possibles])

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

  const titres: Record<NonNullable<typeof categorieActive>, string> = {
    compte: 'Compte et application',
    collection: 'Ma collection',
    communaute: 'Communauté',
    notifications: 'Notifications',
    confidentialite: 'Confidentialité',
  }

  const rubrique = (id: NonNullable<typeof categorieActive>, titre: string, description: string, icone: ReactNode, groupe: string) => (
    <button type="button" className="reglages-categorie" onClick={() => setCategorieActive(id)}>
      <span className="reglages-categorie-icone">{icone}</span>
      <span className="reglages-categorie-texte">
        <small>{groupe}</small>
        <b>{titre}</b>
        <span>{description}</span>
      </span>
      <ChevronRight size={19} aria-hidden="true" />
    </button>
  )

  return (
    <section className="collec reglages">
      <span className="lueur-page" aria-hidden="true" />
      <div className="collec-contenu reglages-contenu">
        <header className="reglages-marque">
          <div className="reglages-marque-texte">
            <span className="reglages-surtitre">STACKMONSTERS <i /></span>
            <h1>{categorieActive ? titres[categorieActive] : <>Mes <b>réglages.</b></>}</h1>
            <p>{categorieActive ? 'Personnalise ton expérience.' : 'Ton espace. Tes préférences. Ta collection.'}</p>
          </div>
          {categorieActive ? (
            <button type="button" className="reglages-retour" onClick={() => setCategorieActive(null)} aria-label="Retour aux réglages">
              <ArrowLeft size={19} />
            </button>
          ) : (
            <span className="reglages-version-top">V{__VERSION_APP__}</span>
          )}
        </header>

        {!categorieActive ? (
          <div className="reglages-accueil">
            <section className="reglages-identite">
              <span className="reglages-avatar"><UserRound size={23} /></span>
              <div className="reglages-identite-texte">
                <span>CONNECTÉ EN TANT QUE</span>
                <b>{emailUtilisateur || '—'}</b>
                <small><i /> Session active</small>
              </div>
              <span className="reglages-identite-chevron"><ChevronRight size={17} /></span>
            </section>

            <div className="reglages-section-entete">
              <span>CONFIGURATION</span>
              <p>Tout ce dont tu as besoin pour gérer ton compte et ton expérience.</p>
            </div>
            <div className="reglages-categories">
              {rubrique('compte', 'Compte et application', 'Informations, version et sécurité', <UserRound size={20} />, '01 / PROFIL')}
              {rubrique('collection', 'Ma collection', 'Partage des doubles et gestion', <Repeat2 size={20} />, '02 / COLLECTION')}
              {rubrique('communaute', 'Communauté', 'Ton pseudonyme et tes publications', <Users size={20} />, '03 / SOCIAL')}
              {rubrique('notifications', 'Notifications', 'Alertes, messages et échanges', <Bell size={20} />, '04 / ALERTES')}
              {rubrique('confidentialite', 'Confidentialité', 'Données personnelles et mesure d’audience', <ShieldCheck size={20} />, '05 / DONNÉES')}
            </div>
            <div className="reglages-pied-accueil">
              <span className="reglages-pied-pastille" />
              <span>STACKMONSTERS <b>·</b> VERSION {__VERSION_APP__}</span>
              <span>FAIT POUR LES COLLECTIONNEURS</span>
            </div>
          </div>
        ) : (
          <div className="reglages-page-categorie">
            <button type="button" className="reglages-fil-ariane" onClick={() => setCategorieActive(null)}>
              <span>RÉGLAGES</span><ChevronRight size={13} /><b>{titres[categorieActive]}</b>
            </button>

            {categorieActive === 'compte' && (
              <>
                <section className="reglages-bloc reglages-profil">
                  <div className="reglages-bloc-kicker">TON PROFIL</div>
                  <div className="reglages-profil-ligne">
                    <span className="reglages-avatar"><UserRound size={24} /></span>
                    <div className="reglages-identite-texte">
                      <b>{emailUtilisateur || '—'}</b>
                      <small><i /> Compte connecté</small>
                    </div>
                  </div>
                </section>

                <section className="reglages-groupe">
                  <div className="reglages-section-entete"><span>ÉTAT DE L’APPLICATION</span><p>Informations techniques de cette installation.</p></div>
                  <div className="reglages-bloc reglages-donnees">
                    <div className="reglages-info"><span className="libelle"><Database size={17} /> Fiches en base</span><span className="valeur">{sante ? sante.references : '—'}</span></div>
                    <div className="reglages-info"><span className="libelle"><Radio size={17} /> Version</span><span className="valeur">{!sante || sante.version === __VERSION_APP__ ? __VERSION_APP__ : `${__VERSION_APP__} · service ${sante.version}`}</span></div>
                    <div className="reglages-info"><span className="libelle"><Cpu size={17} /> Lecteur de code-barres</span><span className="valeur">{moteurNatif() ? 'Natif' : 'ZXing'}</span></div>
                  </div>
                </section>

                <section className="reglages-groupe">
                  <div className="reglages-section-entete"><span>À DÉCOUVRIR</span><p>Les dernières évolutions de StackMonsters.</p></div>
                  <div className="reglages-actions">
                    <button className="reglages-action" onClick={() => surNouveautes(proprietaire === true)}><Sparkles size={18} /><span><b>Nouveautés</b><small>Voir ce qui a changé</small></span><ChevronRight size={18} /></button>
                    {proprietaire === true && <a className="reglages-action" href={URL_ADMINISTRATION} target="_blank" rel="noopener noreferrer"><UserCog size={18} /><span><b>Administration</b><small>Outils de gestion du service</small></span><ChevronRight size={18} /></a>}
                  </div>
                </section>

                <section className="reglages-groupe">
                  <div className="reglages-section-entete"><span>SESSION</span><p>Gérer l’accès à ton compte.</p></div>
                  <div className="reglages-actions">
                    <button className="reglages-action" onClick={() => { void api.deconnexion().catch(() => {}); jeton.effacer(); surVerrouiller() }}><Lock size={18} /><span><b>Se déconnecter</b><small>Fermer cette session</small></span><ChevronRight size={18} /></button>
                    {proprietaire === false && !suppression && <button className="reglages-action reglages-action-danger" onClick={() => { setVidage(false); setSuppression(true) }}><Trash2 size={18} /><span><b>Supprimer mon compte</b><small>Demander l’effacement de tes données</small></span><ChevronRight size={18} /></button>}
                  </div>
                </section>

                {proprietaire === false && suppression && (
                  <form className="reglages-suppression" aria-labelledby="titre-suppression" onSubmit={(e) => { e.preventDefault(); void supprimerCompte() }}>
                    <h3 id="titre-suppression"><Trash2 size={18} /> Supprimer ton compte ?</h3>
                    <p>Effacé définitivement le <b>{dateSuppressionSiDemandee()}</b>, dans {DELAI_SUPPRESSION_JOURS} jours, sans retour possible ensuite :</p>
                    <ul><li>ta collection : canettes, quantités, états, notes et photos ;</li><li>ton compte et ton adresse e-mail ;</li><li>tes échanges et tes messages.</li></ul>
                    <p>Dès maintenant :</p>
                    <ul><li>ton compte est désactivé et tu es déconnecté de tous tes appareils ;</li><li>la copie hors ligne gardée sur cet appareil est effacée ;</li><li>les autres membres ne voient plus ta collection, tes doubles ni tes recherches ;</li><li>tes échanges en cours sont annulés.</li></ul>
                    <p>Si tu changes d’avis, reconnecte-toi avec ton adresse avant cette date : tu pourras annuler la suppression et retrouver ton compte (les échanges annulés le restent).</p>
                    <p>Reste dans le Wiki, sans aucun lien avec toi : les fiches que tu as créées ou complétées, les photos devenues celles d’une fiche, tes propositions et tes signalements. Ils n’ont jamais été rattachés à ton compte ; le responsable du Wiki peut retirer une photo sur demande.</p>
                    <p>Pour garder une copie de tes données, écris d’abord à <a href={`mailto:${CONTACT}`}>{CONTACT}</a>.</p>
                    <label htmlFor="confirmation-suppression">Pour confirmer, saisis ton adresse : <b>{emailUtilisateur}</b></label>
                    <input id="confirmation-suppression" type="email" autoComplete="off" autoCapitalize="none" spellCheck={false} value={saisieSuppression} onChange={(e) => setSaisieSuppression(e.target.value)} />
                    <div className="reglages-suppression-actions">
                      <button type="button" className="reglages-action" onClick={fermerSuppression}>Annuler</button>
                      <button type="submit" className="reglages-action reglages-action-danger" disabled={!adresseConfirmee || suppressionEnCours}><Trash2 size={17} />{suppressionEnCours ? 'Patiente…' : `Supprimer dans ${DELAI_SUPPRESSION_JOURS} jours`}</button>
                    </div>
                  </form>
                )}
              </>
            )}

            {categorieActive === 'collection' && (
              <>
                <section className="reglages-intro-bloc"><span className="reglages-intro-icone"><Repeat2 size={22} /></span><div><b>Ta collection, tes règles.</b><p>Choisis si les autres collectionneurs peuvent voir les canettes que tu possèdes en plusieurs exemplaires.</p></div></section>
                <section className="reglages-groupe">
                  <div className="reglages-section-entete"><span>ÉCHANGES</span><p>Visibilité de tes exemplaires supplémentaires.</p></div>
                  <button className={`reglages-action reglages-action-switch${partage ? ' actif' : ''}`} role="switch" aria-checked={partage === true} disabled={partage === null || partageOccupe} onClick={() => void basculerPartage()}>
                    <Repeat2 size={19} /><span><b>Partage des doubles</b><small>{partage === null ? 'Chargement du réglage…' : partage ? 'Tes doubles sont visibles pour les échanges.' : 'Tes doubles sont masqués aux autres membres.'}</small></span><span className={`reglages-switch${partage ? ' actif' : ''}`}><i /></span>
                  </button>
                </section>
                {proprietaire === true && (
                  <section className="reglages-groupe">
                    <div className="reglages-section-entete"><span>ZONE SENSIBLE</span><p>Action irréversible sur ta collection.</p></div>
                    {!vidage ? <button className="reglages-action reglages-action-danger" disabled={nbCanettes === 0} onClick={() => { setSuppression(false); setVidage(true) }}><Eraser size={18} /><span><b>{nbCanettes === 0 ? 'Collection déjà vide' : 'Vider ma collection'}</b><small>{nbCanettes} canette{nbCanettes > 1 ? 's' : ''} dans ta collection</small></span><ChevronRight size={18} /></button> : (
                      <div className="reglages-suppression" role="region" aria-labelledby="titre-vidage">
                        <h3 id="titre-vidage"><Eraser size={18} /> Vider ta collection ?</h3>
                        <p>{nbCanettes > 1 ? `Les ${nbCanettes} canettes` : 'La canette'} de ta collection {nbCanettes > 1 ? 'seront retirées' : 'sera retirée'} définitivement, avec leurs quantités, états, notes et photos. Impossible de revenir en arrière.</p>
                        <p>Ton compte reste ouvert, et les fiches du Wiki ne changent pas : tu pourras rescanner tes canettes.</p>
                        <div className="reglages-suppression-actions"><button type="button" className="reglages-action" onClick={() => setVidage(false)}>Annuler</button><button type="button" className="reglages-action reglages-action-danger" disabled={vidageEnCours} onClick={() => void viderCollection()}><Eraser size={17} />{vidageEnCours ? 'Vidage…' : 'Vider'}</button></div>
                      </div>
                    )}
                  </section>
                )}
              </>
            )}

            {categorieActive === 'communaute' && (
              <>
                <section className="reglages-intro-bloc"><span className="reglages-intro-icone"><Users size={22} /></span><div><b>Ta présence dans la communauté.</b><p>Choisis le nom affiché aux autres collectionneurs dans le fil d’actualité.</p></div></section>
                <section className="reglages-groupe">
                  <div className="reglages-section-entete"><span>IDENTITÉ PUBLIQUE</span><p>Ton pseudonyme est visible avec tes publications.</p></div>
                  <div className="reglages-bloc reglages-communaute">
                    <label className="reglages-champ">Pseudonyme affiché<input value={nomPublic} maxLength={40} placeholder="Ton pseudo (40 caractères max)" onChange={(e) => { setNomPublic(e.target.value); setCommunauteEnregistre(false) }} /></label>
                    <div className="reglages-compteur">{nomPublic.length}/40 caractères</div>
                    <p className="reglages-aide">Le partage des photos est toujours activé : chaque photo ajoutée à ta collection est publiée automatiquement dans le fil Communauté, avec ton pseudonyme et sa date d’ajout.</p>
                    <button className="reglages-action reglages-action-primaire" disabled={communauteOccupe} onClick={() => void enregistrerPreferencesCommunaute()}>{communauteOccupe ? 'Enregistrement…' : 'Enregistrer les préférences'}<ChevronRight size={18} /></button>
                    {communauteEnregistre && <span className="reglages-succes">Préférences enregistrées.</span>}
                  </div>
                </section>
              </>
            )}

            {categorieActive === 'notifications' && (
              <>
                <section className="reglages-intro-bloc"><span className="reglages-intro-icone"><Bell size={22} /></span><div><b>Reste au courant.</b><p>Retrouve les informations importantes et tes échanges avec les autres membres.</p></div></section>
                {possibles && <section className="reglages-groupe"><div className="reglages-section-entete"><span>SUR CET APPAREIL</span><p>Autoriser les notifications système.</p></div><button className={`reglages-action reglages-action-switch${notifs ? ' actif' : ''}`} role="switch" aria-checked={notifs === true} disabled={notifs === null || notifsOccupe} onClick={() => void basculerNotifs()}><Bell size={19} /><span><b>Notifications</b><small>{notifs === null ? 'Vérification en cours…' : notifs ? 'Les notifications sont activées.' : 'Les notifications sont désactivées.'}</small></span><span className={`reglages-switch${notifs ? ' actif' : ''}`}><i /></span></button></section>}
                <section className="reglages-groupe"><div className="reglages-section-entete"><span>MESSAGES ET ÉCHANGES</span><p>Conversations, alertes et messages du service.</p></div><button type="button" className="reglages-action" onClick={surNotifications}><Bell size={19} /><span><b>Centre de notifications</b><small>Ouvrir tes notifications et conversations</small></span><ChevronRight size={18} /></button></section>
              </>
            )}

            {categorieActive === 'confidentialite' && (
              <>
                <section className="reglages-intro-bloc"><span className="reglages-intro-icone"><ShieldCheck size={22} /></span><div><b>Tu gardes le contrôle.</b><p>Consulte les informations relatives à tes données et règle la mesure d’audience.</p></div></section>
                <section className="reglages-groupe"><div className="reglages-section-entete"><span>INFORMATIONS</span><p>Comprendre l’utilisation de tes données.</p></div><button className="reglages-action" onClick={() => { window.location.hash = 'confidentialite' }}><ShieldCheck size={19} /><span><b>Politique de confidentialité</b><small>Consulter les informations détaillées</small></span><ChevronRight size={18} /></button></section>
                {import.meta.env.PROD && <section className="reglages-groupe"><div className="reglages-section-entete"><span>MESURE D’AUDIENCE</span><p>Tu peux modifier ton choix à tout moment.</p></div><button className={`reglages-action reglages-action-switch${mesure === 'oui' ? ' actif' : ''}`} role="switch" aria-checked={mesure === 'oui'} onClick={() => definirConsentement(mesure === 'oui' ? 'non' : 'oui')}><Radio size={19} /><span><b>Mesure d’audience</b><small>{mesure === 'oui' ? 'Tu as accepté la mesure d’audience.' : 'Tu as refusé la mesure d’audience.'}</small></span><span className={`reglages-switch${mesure === 'oui' ? ' actif' : ''}`}><i /></span></button></section>}
              </>
            )}
          </div>
        )}

        {erreurCompte && <p className="reglages-alerte" role="alert">{erreurCompte}</p>}
        <LienInstagram />
      </div>
    </section>
  )
}
