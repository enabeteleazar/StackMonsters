import { useEffect, useRef, useState } from 'react'
import { ImageOff } from 'lucide-react'
import { api } from '../api'
import { PhotosEnMemoire } from '../photosEnMemoire'

// URL locales déjà chargées (clé : source + EAN + version), en nombre borné (P-F-09). Évite de retélécharger à
// chaque affichage.
const photos = new PhotosEnMemoire()

/** À la déconnexion : les photos d'une collection ne restent pas en mémoire pour le compte suivant. */
export function viderPhotos() {
  photos.vider()
}

type Props = {
  /** Catalogue partagé (défaut) ou collection privée du compte connecté. */
  source?: 'wiki' | 'collection'
  ean: string
  /** Marqueur de version renvoyé par /wiki ; null quand la fiche n'a pas de photo. */
  version: string | null
  taille?: number
  legende?: string
  publique?: boolean
  /** Afficher une canette illustrée lorsque la fiche ne possède pas encore de photo. */
  simulerSansPhoto?: boolean
  nom?: string
  categorie?: string
}

function classeCanette(categorie: string) {
  const valeur = categorie.toLowerCase()
  if (valeur.includes('ultra')) return 'canette-ultra'
  if (valeur.includes('rehab')) return 'canette-rehab'
  if (valeur.includes('java')) return 'canette-java'
  if (valeur.includes('juice')) return 'canette-juice'
  if (valeur.includes('reserve')) return 'canette-reserve'
  if (valeur.includes('nitro')) return 'canette-nitro'
  return 'canette-original'
}

/**
 * Photo d'une fiche du Wiki. L'image n'est demandée que lorsque la vignette approche de l'écran :
 * le catalogue peut compter beaucoup de fiches, et la liste, elle, ne transporte aucune photo.
 */
export default function PhotoWiki({ source = 'wiki', ean, version, taille = 26, legende, publique = false, simulerSansPhoto = false, nom = 'Monster', categorie = 'Original' }: Props) {
  const cle = `${source}:${ean}:${version}`
  const [url, setUrl] = useState<string | null>(() => (version ? (photos.lire(cle) ?? null) : null))
  const racine = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!version) {
      setUrl(null)
      return
    }
    // Tant que la vignette affiche la photo, elle la retient : la photo n'est jamais libérée sous ses yeux.
    const connue = photos.lire(cle)
    if (connue) {
      photos.retenir(cle)
      setUrl(connue)
      return () => photos.relacher(cle)
    }
    setUrl(null)

    let actif = true
    let retenue = false
    const charger = () =>
      (source === 'collection' ? api.photo(ean, version) : publique ? api.wikiPhotoPublique(ean, version) : api.wikiPhoto(ean, version))
        .then((u) => {
          const affichee = photos.ranger(cle, u, actif)
          if (actif) {
            retenue = true
            setUrl(affichee)
          }
        })
        .catch(() => {
          /* la vignette reste sur l'icône : une photo manquante ne doit rien bloquer */
        })

    const fin = () => {
      actif = false
      if (retenue) photos.relacher(cle)
    }
    const el = racine.current
    if (!el || !('IntersectionObserver' in window)) {
      void charger()
      return fin
    }
    const obs = new IntersectionObserver(
      (entrees) => {
        if (entrees.some((e) => e.isIntersecting)) {
          obs.disconnect()
          void charger()
        }
      },
      { rootMargin: '200px' },
    )
    obs.observe(el)
    return () => {
      fin()
      obs.disconnect()
    }
  }, [source, ean, version, cle])

  return (
    <div ref={racine} className="photo-wiki">
      {url ? (
        <img src={url} alt="" />
      ) : simulerSansPhoto ? (
        <div className={`canette-simulee ${classeCanette(categorie)}`} aria-label={`Illustration de ${nom}`}>
          <span className="canette-simulee-couvercle" />
          <span className="canette-simulee-corps">
            <span className="canette-simulee-marque">MONSTER</span>
            <span className="canette-simulee-griffe">M</span>
            <span className="canette-simulee-nom">{nom}</span>
            <span className="canette-simulee-gamme">{categorie}</span>
          </span>
          <span className="canette-simulee-base" />
        </div>
      ) : (
        <div className="ph-vide">
          <ImageOff size={taille} />
          {legende && <span>{legende}</span>}
        </div>
      )}
    </div>
  )
}
