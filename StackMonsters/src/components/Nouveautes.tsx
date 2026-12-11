// Page « Nouveautés » (Réglages) : maquette 2 « Cartes » retenue le 29/11. Une carte par élément, groupées par
// version ; la plus récente ouverte en haut, les anciennes repliables (<details>, accessible au clavier).
// Contenu : CHANGELOG.md (voir src/nouveautes.ts). La rubrique « Coulisses » n'est montrée qu'à l'administration.
import { Fragment, useMemo } from 'react'
import {
  ArrowLeft, BadgeCheck, Bell, ChevronDown, ClipboardCheck, CopyPlus, FilePlus2, Flag, Flashlight, Handshake, ImageOff,
  Info, KeyRound, Layers, LayoutGrid, LockKeyhole, Mail, MessagesSquare, PanelBottom, PartyPopper, Repeat2, Smartphone,
  Sparkles, Star, UserCog, UserX, Users, Vibrate, Volume2, Wrench, ZoomIn, type LucideIcon,
} from 'lucide-react'
import {
  LIBELLES_TYPES, NOUVEAUTES, nombreElements, pourLecteur, type ElementNouveautes, type TypeElement,
  type VersionNouveautes,
} from '../nouveautes'

type Props = {
  /** Statut d'administrateur, tel que le serveur l'a donné (champ « proprietaire » de /api/auth/moi, lu par les réglages). */
  admin: boolean
  surRetour: () => void
}

// Icône d'un élément, d'après ses mots (le premier motif trouvé l'emporte) ; sinon, celle de son type.
const ICONES: [RegExp, LucideIcon][] = [
  [/lampe|flash/i, Flashlight],
  [/zoom/i, ZoomIn],
  [/son d['’]ouverture/i, Volume2],
  [/vibration/i, Vibrate],
  [/double compté/i, Layers],
  [/possédée/i, Star],
  [/badge/i, BadgeCheck],
  [/message d['’]accueil/i, PartyPopper],
  [/suppression de compte/i, UserX],
  [/proposer/i, FilePlus2],
  [/photo/i, ImageOff],
  [/données privées|cache hors ligne/i, LockKeyhole],
  [/demi-échange|échanges plus fiables/i, Repeat2],
  [/code de connexion/i, KeyRound],
  [/recette/i, ClipboardCheck],
  [/\biOS\b|navigateur/i, Smartphone],
  [/outils de construction/i, Wrench],
  [/notification/i, Bell],
  [/contact@/i, Mail],
  [/mise en relation/i, Users],
  [/doubles/i, CopyPlus],
  [/messagerie/i, MessagesSquare],
  [/validation à deux/i, Handshake],
  [/signalement/i, Flag],
  [/collection allégée|onglet/i, LayoutGrid],
  [/gestion des comptes/i, UserCog],
  [/barre de navigation/i, PanelBottom],
]
const ICONES_TYPES: Record<TypeElement, LucideIcon> = {
  nouveaute: Sparkles,
  correction: Wrench,
  'a-savoir': Info,
  coulisses: Wrench,
}
const iconeDe = (e: ElementNouveautes) =>
  ICONES.find(([motif]) => motif.test(`${e.titre ?? ''} ${e.texte}`))?.[1] ?? ICONES_TYPES[e.type]

/** Texte du CHANGELOG : seul le gras (**…**) est interprété ; tout le reste est du texte brut (aucun HTML injecté). */
function TexteMd({ texte }: { texte: string }) {
  return (
    <>
      {texte.split(/\*\*(.+?)\*\*/).map((morceau, i) => (i % 2 ? <b key={i}>{morceau}</b> : <Fragment key={i}>{morceau}</Fragment>))}
    </>
  )
}

/** Type d'un élément : pastille de couleur doublée d'un texte (la couleur seule ne porte pas l'information). */
function EtiquetteType({ type }: { type: TypeElement }) {
  return (
    <span className={`nv-type nv-ton-${type}`}>
      <i aria-hidden="true" />
      {LIBELLES_TYPES[type]}
    </span>
  )
}

function DateVersion({ v }: { v: VersionNouveautes }) {
  return v.dateIso ? <time dateTime={v.dateIso}>{v.date}</time> : <span>{v.date}</span>
}

function Carte({ e }: { e: ElementNouveautes }) {
  const Icone = iconeDe(e)
  return (
    <li className={`nv-carte nv-ton-${e.type}`}>
      <span className="nv-carte-icone">
        <Icone size={22} aria-hidden="true" />
      </span>
      <div className="nv-carte-texte">
        <EtiquetteType type={e.type} />
        {e.titre && <h4>{e.titre}</h4>}
        <p>
          <TexteMd texte={e.texte} />
        </p>
        {e.details.length > 0 && (
          <ul className="nv-details">
            {e.details.map((d) => (
              <li key={d}>
                <TexteMd texte={d} />
              </li>
            ))}
          </ul>
        )}
      </div>
    </li>
  )
}

function Rubriques({ v }: { v: VersionNouveautes }) {
  return (
    <>
      {v.rubriques.map((r) => (
        <section key={r.titre} className="nv-rubrique" aria-label={`${v.numero} — ${r.titre}`}>
          <h3 className="reglages-titre">
            {r.titre}
            {r.type === 'coulisses' && <span className="badge nv-badge-admin">Admin seulement</span>}
          </h3>
          <ul className="nv-grille">
            {r.elements.map((e) => (
              <Carte key={e.texte} e={e} />
            ))}
          </ul>
        </section>
      ))}
    </>
  )
}

/** Ligne courte pour une version sans détail affiché (non publiée ou en cours) : numéro, date et résumé. */
function NoteVersion({ v }: { v: VersionNouveautes }) {
  return (
    <p className="reglages-carte nv-note">
      <b>Version {v.numero}</b> · {v.date.toLowerCase()}.{' '}
      {v.resume && <TexteMd texte={v.resume} />}
    </p>
  )
}

const pluriel = (n: number, mot: string) => `${n} ${mot}${n > 1 ? 's' : ''}`

export default function Nouveautes({ admin, surRetour }: Props) {
  const { intro, versions } = useMemo(() => pourLecteur(NOUVEAUTES, admin), [admin])
  // Version « en cours » (develop) : simple note en tête ; la « Dernière » reste la dernière version publiée.
  const enCours = versions.filter((v) => v.enCours)
  const [derniere, ...anciennes] = versions.filter((v) => !v.enCours)

  return (
    <section className="collec nouveautes" aria-labelledby="nv-titre">
      <span className="lueur-page" aria-hidden="true" />
      <div className="collec-contenu">
        <button type="button" className="nv-retour" onClick={surRetour}>
          <ArrowLeft size={16} aria-hidden="true" />
          Réglages
        </button>
        <div className="collec-tete">
          <h1 className="collec-titre" id="nv-titre">
            <b>Nouveautés</b>
          </h1>
        </div>
        <span className="accueil-public-trait" aria-hidden="true" />
        {intro && <p className="sous nv-intro">{intro}</p>}

        {enCours.map((v) => (
          <NoteVersion key={v.numero} v={v} />
        ))}

        {derniere && (
          <section className="nv-version" aria-labelledby="nv-v-derniere">
            <div className="nv-version-tete">
              <h2 id="nv-v-derniere">Version {derniere.numero}</h2>
              <span className="badge badge-possede">Dernière</span>
            </div>
            <p className="nv-date">
              <DateVersion v={derniere} />
            </p>
            {derniere.resume && (
              <p className="nv-resume">
                <TexteMd texte={derniere.resume} />
              </p>
            )}
            <Rubriques v={derniere} />
          </section>
        )}

        {anciennes.length > 0 && <h2 className="nv-anciennes">Versions précédentes</h2>}
        {anciennes.map((v) =>
          v.publiee && nombreElements(v) > 0 ? (
            <details key={v.numero} className="reglages-carte nv-repli">
              <summary>
                <span>
                  <b>Version {v.numero}</b>
                  <small>
                    <DateVersion v={v} /> · {pluriel(nombreElements(v), 'élément')}
                  </small>
                </span>
                <ChevronDown size={20} aria-hidden="true" />
              </summary>
              <Rubriques v={v} />
            </details>
          ) : (
            <NoteVersion key={v.numero} v={v} />
          ),
        )}
      </div>
    </section>
  )
}
