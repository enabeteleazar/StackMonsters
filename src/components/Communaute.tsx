import { useCallback, useEffect, useState } from 'react'
import { Bell, CheckCheck, Facebook, Heart, Instagram, MessageCircle, RefreshCw, Share2, Users, X } from 'lucide-react'
import { api, NonAutorise } from '../api'
import type { NotificationCommunaute, PublicationCommunaute } from '../types'

function PhotoPublication({ publication }: { publication: PublicationCommunaute }) {
  const [url, setUrl] = useState<string | null>(null)
  const [erreur, setErreur] = useState(false)
  useEffect(() => {
    let actif = true
    let creee: string | null = null
    setUrl(null)
    setErreur(false)
    api.communautePhoto(publication.user_id, publication.ean, publication.photo_version)
      .then((u) => {
        creee = u
        if (actif) setUrl(u)
        else URL.revokeObjectURL(u)
      })
      .catch(() => { if (actif) setErreur(true) })
    return () => {
      actif = false
      if (creee) URL.revokeObjectURL(creee)
    }
  }, [publication.user_id, publication.ean, publication.photo_version])
  if (url) return <img src={url} alt={publication.nom ? `Photo de ${publication.nom}` : 'Photo partagée'} loading="lazy" />
  return <div className="communaute-photo-attente">{erreur ? 'Photo indisponible — actualise le fil' : 'Chargement de la photo…'}</div>
}

function ActionsPublication({ userId, ean, nom, pseudo, aimeInitial = 0, obtenirPhoto, surNonAutorise, visiteur = false }: {
  userId: number; ean: string; nom: string; pseudo: string; aimeInitial?: number;
  obtenirPhoto: () => Promise<Blob>; surNonAutorise: () => void; visiteur?: boolean
}) {
  const [aime, setAime] = useState(false)
  const [compte, setCompte] = useState(aimeInitial)
  const [envoi, setEnvoi] = useState(false)
  const [menuPartage, setMenuPartage] = useState(false)
  const [partageErreur, setPartageErreur] = useState('')
  const [invitationConnexion, setInvitationConnexion] = useState(false)

  useEffect(() => {
    if (visiteur) return
    let actif = true
    api.etatLikeCommunaute(userId, ean)
      .then((r) => { if (actif) setAime(r.aime) })
      .catch(() => {})
    return () => { actif = false }
  }, [userId, ean, visiteur])

  const basculer = async () => {
    if (visiteur) { setInvitationConnexion(true); return }
    if (envoi) return
    const aimeAvant = aime
    const compteAvant = compte
    const aimeApres = !aimeAvant
    setAime(aimeApres)
    setCompte(Math.max(0, compteAvant + (aimeApres ? 1 : -1)))
    setEnvoi(true)
    try {
      const r = await api.basculerLikeCommunaute(userId, ean)
      setAime(r.aime)
      setCompte(r.aime_count)
    } catch (e) {
      setAime(aimeAvant)
      setCompte(compteAvant)
      if (e instanceof NonAutorise) surNonAutorise()
    } finally {
      setEnvoi(false)
    }
  }

  const url = window.location.href
  const titre = nom + ' — StackMonsters'
  const texte = pseudo + ' a partagé ' + nom + ' sur StackMonsters.'
  const partager = () => {
    setPartageErreur('')
    setMenuPartage(true)
  }
  const partagerPhoto = async (reseau: 'Facebook' | 'Instagram') => {
    setPartageErreur('')
    try {
      if (typeof navigator.share !== 'function') {
        setPartageErreur('Le partage de photo nécessite un navigateur compatible sur mobile.')
        return
      }
      const blob = await obtenirPhoto()
      const extension = blob.type.includes('png') ? 'png' : 'jpg'
      const fichier = new File([blob], 'stackmonsters-' + ean + '.' + extension, { type: blob.type || 'image/jpeg' })
      if (typeof navigator.canShare === 'function' && !navigator.canShare({ files: [fichier] })) {
        setPartageErreur('Ton appareil ne permet pas de partager directement cette photo.')
        return
      }
      await navigator.share({ files: [fichier], title: titre, text: texte })
      setMenuPartage(false)
    } catch (erreur) {
      if (erreur instanceof DOMException && erreur.name === 'AbortError') return
      setPartageErreur('Impossible de préparer la photo. Réessaie.')
    }
  }
  return (
    <div className="communaute-actions">
      <button type="button" className={`communaute-action-like${aime ? ' est-aime' : ''}`} onClick={() => void basculer()} disabled={envoi} aria-label={aime ? 'Ne plus aimer cette photo' : 'Aimer cette photo'} aria-pressed={aime}>
        <Heart size={20} fill={aime ? 'currentColor' : 'none'} />
        <span>{compte}</span>
      </button>
      <button type="button" className="communaute-action-partage" onClick={() => void partager()} aria-label="Partager cette photo">
        <Share2 size={20} />
      </button>
      {invitationConnexion && (
        <div className="communaute-like-invitation" role="status">
          <span>Connecte-toi pour aimer cette photo.</span>
          <button type="button" onClick={surNonAutorise}>Se connecter</button>
          <button type="button" className="communaute-like-fermer" onClick={() => setInvitationConnexion(false)} aria-label="Fermer"><X size={16} /></button>
        </div>
      )}
      {menuPartage && (
        <div className="communaute-partage-fond" role="presentation" onClick={() => setMenuPartage(false)}>
          <section className="communaute-partage-menu" role="dialog" aria-modal="true" aria-label="Partager cette publication" onClick={(e) => e.stopPropagation()}>
            <div className="communaute-partage-entete">
              <div><span>PARTAGER</span><strong>{nom}</strong></div>
              <button type="button" className="communaute-partage-fermer" aria-label="Fermer" onClick={() => setMenuPartage(false)}><X size={20} /></button>
            </div>
            <button type="button" onClick={() => void partagerPhoto('Facebook')}><Facebook size={19} /><span>Partager la photo sur Facebook</span></button>
            <button type="button" onClick={() => void partagerPhoto('Instagram')}><Instagram size={19} /><span>Partager la photo sur Instagram</span></button>
            <a href={'https://wa.me/?text=' + encodeURIComponent(texte + ' ' + url)} target="_blank" rel="noreferrer"><MessageCircle size={19} /><span>WhatsApp</span></a>
            {partageErreur && <p className="communaute-partage-erreur" role="status">{partageErreur}</p>}
          </section>
        </div>
      )}
    </div>
  )
}

type Props = { surNonAutorise: () => void; visiteur?: boolean }

const PUBLICATIONS_DEMO = [
  { id: 'demo-1', avatar: 'L', pseudo: 'LimeCollector', nom: 'Original', date: '2026-12-08T18:42:00.000Z', photo: '/images/original.jpeg' },
  { id: 'demo-2', avatar: 'M', pseudo: 'MonsterAddict', nom: 'Mango Loco', date: '2026-12-07T14:16:00.000Z', photo: '/images/mango_loco.jpeg' },
]

function EntetePublication({ pseudo, date, nom, demo = false }: { pseudo: string; date: string; nom: string; demo?: boolean }) {
  return (
    <div className="communaute-publication-meta">
      <div className="communaute-publication-ligne">
        <b className="communaute-auteur">{pseudo}</b>
        <time dateTime={date}>{new Intl.DateTimeFormat('fr-FR', { day: 'numeric', month: 'long', ...(demo ? {} : { year: 'numeric' }), hour: '2-digit', minute: '2-digit' }).format(new Date(date))}</time>
      </div>
      <strong className="communaute-publication-nom">{nom}</strong>
    </div>
  )
}

export default function Communaute({ surNonAutorise, visiteur = false }: Props) {
  const [publications, setPublications] = useState<PublicationCommunaute[]>([])
  const [chargement, setChargement] = useState(true)
  const [erreur, setErreur] = useState(false)
  const [notifications, setNotifications] = useState<NotificationCommunaute[]>([])
  const [nonLues, setNonLues] = useState(0)
  const [panneauNotifications, setPanneauNotifications] = useState(false)
  const [chargementNotifications, setChargementNotifications] = useState(false)
  const [marquage, setMarquage] = useState(false)
  const chargerNotifications = useCallback(async () => {
    if (visiteur) return
    setChargementNotifications(true)
    try {
      const r = await api.notificationsCommunaute()
      setNotifications(r.notifications)
      setNonLues(r.non_lues)
    } catch (e) {
      if (e instanceof NonAutorise) surNonAutorise()
    } finally {
      setChargementNotifications(false)
    }
  }, [surNonAutorise, visiteur])
  const toutMarquerCommeLu = async () => {
    if (marquage || nonLues === 0) return
    setMarquage(true)
    try {
      await api.marquerNotificationsCommunauteLues()
      setNotifications((actuelles) => actuelles.map((n) => ({ ...n, lu: true })))
      setNonLues(0)
    } catch (e) {
      if (e instanceof NonAutorise) surNonAutorise()
    } finally {
      setMarquage(false)
    }
  }
  const charger = useCallback(async () => {
    setChargement(true)
    setErreur(false)
    try {
      setPublications(await api.communaute())
    } catch (e) {
      if (e instanceof NonAutorise) surNonAutorise()
      else setErreur(true)
    } finally {
      setChargement(false)
    }
  }, [surNonAutorise])
  useEffect(() => {
    if (visiteur) return
    const actualiser = () => { void charger() }
    window.addEventListener('stackmonsters:communaute-refresh', actualiser)
    void charger()
    void chargerNotifications()
    const intervalle = window.setInterval(() => { void chargerNotifications() }, 30000)
    const retourVisible = () => { if (document.visibilityState === 'visible') void chargerNotifications() }
    document.addEventListener('visibilitychange', retourVisible)
    return () => {
      window.removeEventListener('stackmonsters:communaute-refresh', actualiser)
      window.clearInterval(intervalle)
      document.removeEventListener('visibilitychange', retourVisible)
    }
  }, [charger, chargerNotifications, visiteur])

  return (
    <section className="communaute-page">
      <div className="communaute-entete">
        <div>
          <h1>La <b>communauté.</b></h1>
          <p>Les dernières canettes partagées par les collectionneurs.</p>
        </div>
        {!visiteur && (
          <div className="communaute-entete-actions">
            <button
              type="button"
              className={'communaute-cloche' + (panneauNotifications ? ' est-active' : '')}
              onClick={() => { setPanneauNotifications((ouvert) => !ouvert); void chargerNotifications() }}
              aria-label={'Notifications' + (nonLues ? ', ' + nonLues + ' non lue(s)' : '')}
              aria-expanded={panneauNotifications}
            >
              <Bell size={20} />
              {nonLues > 0 && <span className="communaute-cloche-compteur">{nonLues > 99 ? '99+' : nonLues}</span>}
            </button>
            <button className="communaute-refresh" onClick={() => void charger()} disabled={chargement} aria-label="Actualiser le fil">
              <RefreshCw size={18} />
            </button>
          </div>
        )}
      </div>

      {!visiteur && panneauNotifications && (
        <aside className="communaute-notifications" aria-label="Notifications">
          <div className="communaute-notifications-entete">
            <div><strong>Notifications</strong><span>{nonLues ? nonLues + ' non lue(s)' : 'Tout est à jour'}</span></div>
            <button type="button" onClick={() => void toutMarquerCommeLu()} disabled={marquage || nonLues === 0}>
              <CheckCheck size={16} /> Tout marquer comme lu
            </button>
          </div>
          {chargementNotifications && notifications.length === 0 ? (
            <p className="communaute-notifications-vide">Chargement…</p>
          ) : notifications.length === 0 ? (
            <p className="communaute-notifications-vide">Aucune notification pour le moment.</p>
          ) : (
            <ul>
              {notifications.map((n) => (
                <li key={n.id} className={n.lu ? '' : 'est-non-lue'}>
                  <span className="communaute-notifications-pastille"><Heart size={16} /></span>
                  <div><p>« <b>{n.acteur_pseudo}</b> » aime votre photo.</p><time dateTime={n.cree}>{new Intl.DateTimeFormat('fr-FR', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }).format(new Date(n.cree))}</time></div>
                  {!n.lu && <i aria-label="Non lue" />}
                </li>
              ))}
            </ul>
          )}
        </aside>
      )}

      {!visiteur && chargement && publications.length === 0 && <p className="communaute-message">Chargement du fil…</p>}
      {!visiteur && erreur && <div className="communaute-message"><p>Impossible de charger le fil.</p><button onClick={() => void charger()}>Réessayer</button></div>}
      {!visiteur && !chargement && !erreur && publications.length === 0 && (
        <div className="communaute-vide">
          <span><Users size={30} /></span>
          <h2>Le fil commence ici.</h2>
          <p>Aucune photo n’a encore été partagée. Ajoute une photo à une canette de ta collection pour alimenter le fil.</p>
        </div>
      )}
      <div className={`communaute-fil${visiteur ? ' communaute-fil-demo' : ''}`}>
        {visiteur && PUBLICATIONS_DEMO.map((p) => (
          <article className="communaute-publication" key={p.id}>
            <EntetePublication pseudo={p.pseudo} date={p.date} nom={p.nom} demo />
            <div className="communaute-publication-photo">
              <img src={p.photo} alt={`Photo de ${p.nom}`} loading="lazy" />
            </div>
            <ActionsPublication userId={0} ean={p.id} nom={p.nom} pseudo={p.pseudo} obtenirPhoto={async () => {
              const reponse = await fetch(p.photo)
              if (!reponse.ok) throw new Error('Photo indisponible')
              return reponse.blob()
            }} surNonAutorise={surNonAutorise} visiteur />
          </article>
        ))}
        {!visiteur && publications.map((p) => (
          <article className="communaute-publication" key={`${p.user_id}-${p.ean}-${p.ajout}`}>
            <EntetePublication pseudo={p.nom_public || 'Collectionneur'} date={p.ajout} nom={p.nom || 'Canette Monster'} />
            <div className="communaute-publication-photo"><PhotoPublication publication={p} /></div>
            <ActionsPublication userId={p.user_id} ean={p.ean} nom={p.nom || 'Canette Monster'} pseudo={p.nom_public || 'Collectionneur'} aimeInitial={p.aime_count || 0} obtenirPhoto={() => api.communautePhotoBlob(p.user_id, p.ean, p.photo_version)} surNonAutorise={surNonAutorise} />
          </article>
        ))}
      </div>
    </section>
  )
}
