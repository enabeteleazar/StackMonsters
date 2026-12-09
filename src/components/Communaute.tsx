import { useCallback, useEffect, useState } from 'react'
import { ImageOff, RefreshCw, Users } from 'lucide-react'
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
  return url ? <img src={url} alt={publication.nom ? `Canette ${publication.nom}` : 'Canette ajoutée'} loading="lazy" /> : (
    <div className="communaute-photo-attente"><ImageOff size={28} /></div>
  )
}

type Props = { surNonAutorise: () => void; visiteur?: boolean }

const PUBLICATIONS_DEMO = [
  { id: 'demo-1', avatar: 'L', pseudo: 'LimeCollector', nom: 'Monster Ultra White', date: '2026-12-08T18:42:00.000Z', photo: '/images/monster-mega-detouree.webp', variante: 'communaute-demo-photo-white' },
  { id: 'demo-2', avatar: 'M', pseudo: 'MonsterAddict', nom: 'Monster Original', date: '2026-12-07T14:16:00.000Z', photo: '/images/monster-mega-detouree.webp', variante: 'communaute-demo-photo-original' },
]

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
          <span className="communaute-sur titre-sur">STACKMONSTERS / MEMBRES</span>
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
      {visiteur && (
        <div className="communaute-fil communaute-fil-demo">
          {PUBLICATIONS_DEMO.map((p) => (
            <article className="communaute-publication" key={p.id}>
              <div className="communaute-publication-photo">
                <img className={p.variante} src={p.photo} alt={'Canette ' + p.nom} loading="lazy" />
              </div>
              <div className="communaute-publication-meta">
                <div className="communaute-auteur">
                  <span className={'communaute-avatar communaute-avatar-' + p.avatar.toLowerCase()} aria-hidden="true">{p.avatar}</span>
                  <b>{p.pseudo}</b>
                </div>
                <strong>{p.nom}</strong>
                <time dateTime={p.date}>{new Intl.DateTimeFormat('fr-FR', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' }).format(new Date(p.date))}</time>
              </div>
            </article>
          ))}
        </div>
      )}
      <div className="communaute-fil">
        {!visiteur && publications.map((p) => (
          <article className="communaute-publication" key={`${p.user_id}-${p.ean}-${p.ajout}`}>
            <div className="communaute-publication-photo"><PhotoPublication publication={p} /></div>
            <div className="communaute-publication-meta">
              <div className="communaute-auteur"><span className="communaute-avatar">{(p.nom_public || 'C').slice(0,1).toUpperCase()}</span><b>{p.nom_public || 'Collectionneur'}</b></div>
              <time dateTime={p.ajout}>{new Intl.DateTimeFormat('fr-FR', { day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' }).format(new Date(p.ajout))}</time>
              <strong>{p.nom || 'Canette Monster'}</strong>
            </div>
          </article>
        ))}
      </div>
    </section>
  )
}
