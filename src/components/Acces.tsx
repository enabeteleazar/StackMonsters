import { useState } from 'react'
import { ArrowLeft, ArrowRight, KeyRound, Mail } from 'lucide-react'
import { api, ErreurAPI, jeton, NonAutorise } from '../api'
import { suivre } from '../suivi'

/** Délai lisible : minutes sous 1 h 30, heures au-delà. */
function delai(secondes: number): string {
  const minutes = Math.ceil(secondes / 60)
  if (minutes < 90) return `${minutes} minute${minutes > 1 ? 's' : ''}`
  const heures = Math.round(minutes / 60)
  return `${heures} heure${heures > 1 ? 's' : ''}`
}

/** Message des limites : demandes de code, essais, adresse IP, créations de comptes. */
function messageLimite(err: ErreurAPI): string {
  const quand = err.attente ? `dans ${delai(err.attente)}` : 'plus tard'
  if (err.detail === 'inscriptions limitées')
    return `Trop de comptes créés récemment depuis ce réseau. Ton code est bon : réessaie ${quand}.`
  return err.attente ? `Trop de tentatives. Réessaie ${quand}.` : 'Trop de tentatives. Réessaie dans une heure.'
}

/** Configuration d'envoi d'e-mail invalide côté serveur (clé Resend, expéditeur non vérifié). */
const estConfigurationEmail = (err: ErreurAPI) =>
  err.detail.includes('Resend') || err.detail.includes("d'e-mail non configuré")

/**
 * Message affiché quand le serveur ne peut pas traiter la demande : il décrit la vraie cause
 * au lieu d'accuser l'adresse saisie (un 503 « Base de données à mettre à jour » n'a rien à voir avec elle).
 */
function messageIndisponible(err: unknown): string {
  if (err instanceof NonAutorise)
    return 'Accès refusé par l’hébergeur : ce site de test est protégé. Utilise l’adresse principale du site.'
  if (!(err instanceof ErreurAPI)) return 'Service injoignable. Vérifie ta connexion internet et réessaie.'
  if (err.status === 429) return messageLimite(err)
  if (err.status === 503) return 'Service en maintenance, réessaie dans quelques minutes.'
  if (err.status === 502) return 'L’envoi du code a échoué. Réessaie dans quelques minutes.'
  return 'Une erreur est survenue. Réessaie dans quelques minutes.'
}

type Props = {
  mode: 'inscription' | 'connexion'
  /** Appelé après connexion : le parent recharge la collection (ou montre l'écran de suppression programmée). */
  surValider: (email: string, suppressionPrevueLe: string | null) => void
  surRetour: () => void
  /** Vrai quand une session existante a été rejetée (expirée, révoquée). */
  refuse: boolean
}

export default function Acces({ mode, surValider, surRetour, refuse }: Props) {
  const [email, setEmail] = useState('')
  const [code, setCode] = useState('')
  const [etape, setEtape] = useState<'email' | 'code'>('email')
  const [message, setMessage] = useState('')
  const [occupe, setOccupe] = useState(false)

  const demander = async () => {
    const e = email.trim().toLowerCase()
    if (!e || occupe) return
    setOccupe(true)
    setMessage('')
    try {
      await api.demande(e)
      setEmail(e)
      setEtape('code')
    } catch (err) {
      if (err instanceof ErreurAPI && err.status === 503 && estConfigurationEmail(err)) {
        setMessage(
          "L'envoi e-mail n'est pas configuré correctement. Le site doit utiliser un expéditeur vérifié ; onboarding@resend.dev ne livre qu'à l'adresse du compte Resend.",
        )
      } else if (err instanceof ErreurAPI && err.status === 422) {
        // Seul cas où l'adresse elle-même est en cause.
        setMessage("Adresse e-mail refusée. Vérifie l'adresse et réessaie.")
      } else {
        setMessage(messageIndisponible(err))
      }
    } finally {
      setOccupe(false)
    }
  }

  const verifier = async () => {
    const c = code.trim()
    if (!c || occupe) return
    setOccupe(true)
    setMessage('')
    try {
      const r = await api.verification(email, c)
      await jeton.ouvrir(r.token)
      suivre('connection')
      surValider(r.email, r.suppression_prevue_le ?? null)
    } catch (err) {
      // 401 à cette étape : le code saisi est refusé (et non l'accès au site).
      setMessage(err instanceof NonAutorise ? 'Code invalide ou expiré.' : messageIndisponible(err))
      setCode('')
    } finally {
      setOccupe(false)
    }
  }

  const etapeCode = etape === 'code'
  const information =
    message ||
    (etapeCode
      ? `Code envoyé à ${email}. Il est valable 10 minutes.`
      : refuse
        ? 'Ta session a expiré. Reconnecte-toi avec ton e-mail.'
        : mode === 'inscription'
          ? 'Entre ton e-mail. Après validation du code, ton compte sera créé automatiquement si c’est ta première visite.'
          : 'Entre ton e-mail pour recevoir un code. Si tu n’as pas encore de compte, il sera créé automatiquement.')

  return (
    <div className="connexion app-access">
      <header className="accueil-public-entete app-public-header">
        <a className="sv-brand app-brand" href="/" aria-label="StackMonsters, accueil">
          <img className="sv-brand-logo" src="/images/logo-badge.svg" alt="" />
          <span>STACK<em>MONSTERS</em></span>
        </a>
        <span className="app-header-label">ACCÈS À TON COMPTE</span>
      </header>

      <main className="connexion-contenu app-access-content">
        <span className="connexion-fumee" aria-hidden="true" />
        <span className="sv-eyebrow app-access-eyebrow"><span /> {mode === 'inscription' ? 'REJOINS LA COMMUNAUTÉ' : 'HEUREUX DE TE REVOIR'}</span>
        <h1 className="connexion-titre">
          {mode === 'inscription' ? <>Créer ton compte <b>gratuitement.</b></> : <>Connexion <b>par e-mail.</b></>}
        </h1>
        <span className="accueil-public-trait" aria-hidden="true" />

        <ol className="connexion-etapes" aria-label="Étapes de connexion">
          <li aria-current={!etapeCode ? 'step' : undefined}>
            <Mail size={16} /> E-mail
          </li>
          <li aria-current={etapeCode ? 'step' : undefined}>
            <KeyRound size={16} /> Code
          </li>
        </ol>

        <div className="connexion-carte">
          <p className={message ? 'connexion-info connexion-info-alerte' : 'connexion-info'} role={message ? 'alert' : undefined}>
            {information}
          </p>
          {etapeCode ? (
            <div className="connexion-champ">
              <label htmlFor="f-code">Code reçu</label>
              <input
                id="f-code"
                className="connexion-code"
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={6}
                placeholder="••••••"
                value={code}
                onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
                onKeyDown={(e) => e.key === 'Enter' && verifier()}
              />
            </div>
          ) : (
            <div className="connexion-champ">
              <label htmlFor="f-email">E-mail</label>
              <input
                id="f-email"
                type="email"
                inputMode="email"
                autoComplete="email"
                autoCapitalize="off"
                placeholder="toi@exemple.fr"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && demander()}
              />
            </div>
          )}

          <button
            className="accueil-public-cta connexion-cta"
            disabled={occupe}
            onClick={etapeCode ? verifier : demander}
          >
            {etapeCode ? <KeyRound size={22} strokeWidth={1.8} /> : <Mail size={22} strokeWidth={1.8} />}
            <span className="accueil-public-cta-separateur" aria-hidden="true" />
            {occupe ? 'Patiente…' : etapeCode ? 'Valider et continuer' : 'Recevoir le code'}
            <ArrowRight size={22} />
          </button>

          {etapeCode && (
            <button className="connexion-lien" onClick={() => { setEtape('email'); setCode(''); setMessage('') }}>
              Changer d&rsquo;e-mail
            </button>
          )}
        </div>

        <button className="connexion-lien connexion-retour" onClick={surRetour}>
          <ArrowLeft size={16} /> Retour à l&rsquo;accueil
        </button>
      </main>
    </div>
  )
}
