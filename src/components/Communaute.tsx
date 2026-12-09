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

type Props = { surNonAutorise: () => void }

export default function Communaute({ surNonAutorise }: Props) {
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
  useEffect(() => { void charger() }, [charger])

  return (
    <section className="communaute-page">
      <div className="communaute-entete">
        <div>
          <span className="communaute-sur titre-sur">STACKMONSTERS / MEMBRES</span>
          <h1>La <b>communauté.</b></h1>
          <p>Les dernières canettes partagées par les collectionneurs.</p>
        </div>
        <button className="communaute-refresh" onClick={() => void charger()} disabled={chargement} aria-label="Actualiser le fil">
          <RefreshCw size={18} />
        </button>
      </div>

      {chargement && publications.length === 0 && <p className="communaute-message">Chargement du fil…</p>}
      {erreur && <div className="communaute-message"><p>Impossible de charger le fil.</p><button onClick={() => void charger()}>Réessayer</button></div>}
      {!chargement && !erreur && publications.length === 0 && (
        <div className="communaute-vide">
          <span><Users size={30} /></span>
          <h2>Le fil commence ici.</h2>
          <p>Aucune photo n’a encore été partagée. Active le partage de tes photos dans Réglages pour participer à la communauté.</p>
        </div>
      )}
      <div className="communaute-fil">
        {publications.map((p) => (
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
