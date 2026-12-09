import { useCallback, useEffect, useState } from 'react'
import { Heart, RefreshCw, Share2, Users } from 'lucide-react'
import { api, NonAutorise } from '../api'
import type { PublicationCommunaute } from '../types'

function PhotoPublication({ publication }: { publication: PublicationCommunaute }) {
  const [url, setUrl] = useState<string | null>(null)
  useEffect(() => {
    let actif = true
    let creee: string | null = null
    api.communautePhoto(publication.user_id, publication.ean, publication.photo_version)
      .then((u) => {
        creee = u
        if (actif) setUrl(u)
        else URL.revokeObjectURL(u)
      })
      .catch(() => {})
    return () => {
      actif = false
      if (creee) URL.revokeObjectURL(creee)
    }
  }, [publication.user_id, publication.ean, publication.photo_version])
  return url ? <img src={url} alt={publication.nom ? `Photo de ${publication.nom}` : 'Photo partagée'} loading="lazy" /> : (
    <div className="communaute-photo-attente" />
  )
}

function ActionsPublication({ userId, ean, nom, pseudo, aimeInitial = 0, surNonAutorise, visiteur = false }: {
  userId: number; ean: string; nom: string; pseudo: string; aimeInitial?: number;
  surNonAutorise: () => void; visiteur?: boolean
}) {
  const [aime, setAime] = useState(false)
  const [compte, setCompte] = useState(aimeInitial)
  const [envoi, setEnvoi] = useState(false)

  useEffect(() => {
    if (visiteur) return
    let actif = true
    api.etatLikeCommunaute(userId, ean)
      .then((r) => { if (actif) setAime(r.aime) })
      .catch(() => {})
    return () => { actif = false }
  }, [userId, ean, visiteur])

  const basculer = async () => {
    if (visiteur) { surNonAutorise(); return }
    if (envoi) return
    setEnvoi(true)
    try {
      const r = await api.basculerLikeCommunaute(userId, ean)
      setAime(r.aime)
      setCompte(r.aime_count)
    } catch (e) {
      if (e instanceof NonAutorise) surNonAutorise()
    } finally {
      setEnvoi(false)
    }
  }

  const partager = async () => {
    const url = window.location.href
    const titre = `${nom} — StackMonsters`
    const texte = `${pseudo} a partagé ${nom} sur StackMonsters.`
    try {
      if (navigator.share) await navigator.share({ title: titre, text: texte, url })
      else if (navigator.clipboard) await navigator.clipboard.writeText(`${texte} ${url}`)
    } catch { /* Partage annulé par l'utilisateur ou indisponible. */ }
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
  useEffect(() => { if (!visiteur) void charger() }, [charger, visiteur])

  return (
    <section className="communaute-page">
      <div className="communaute-entete">
        <div>
          <h1>La <b>communauté.</b></h1>
          <p>Les dernières canettes partagées par les collectionneurs.</p>
        </div>
        {!visiteur && (
          <button className="communaute-refresh" onClick={() => void charger()} disabled={chargement} aria-label="Actualiser le fil">
            <RefreshCw size={18} />
          </button>
        )}
      </div>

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
            <ActionsPublication userId={0} ean={p.id} nom={p.nom} pseudo={p.pseudo} surNonAutorise={surNonAutorise} visiteur />
          </article>
        ))}
        {!visiteur && publications.map((p) => (
          <article className="communaute-publication" key={`${p.user_id}-${p.ean}-${p.ajout}`}>
            <EntetePublication pseudo={p.nom_public || 'Collectionneur'} date={p.ajout} nom={p.nom || 'Canette Monster'} />
            <div className="communaute-publication-photo"><PhotoPublication publication={p} /></div>
            <ActionsPublication userId={p.user_id} ean={p.ean} nom={p.nom || 'Canette Monster'} pseudo={p.nom_public || 'Collectionneur'} aimeInitial={p.aime_count || 0} surNonAutorise={surNonAutorise} />
          </article>
        ))}
      </div>
    </section>
  )
}
