import { api } from './api'

/** Notifications système (Web Push). Sur iPhone, seulement dans l'appli installée (iOS 16.4 et plus). */
export function notificationsPossibles(): boolean {
  return 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window
}

/** Clé publique VAPID (base64url) → octets attendus par pushManager.subscribe. */
function octets(cle: string): ArrayBuffer {
  const b64 = (cle + '='.repeat((4 - (cle.length % 4)) % 4)).replace(/-/g, '+').replace(/_/g, '/')
  // Uint8Array.from alloue un ArrayBuffer autonome, accepté par l'API Web Push même avec les types DOM récents.
  return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)).buffer as ArrayBuffer
}

function versBase64Url(tampon: ArrayBuffer | null): string {
  if (!tampon) return ''
  return btoa(String.fromCharCode(...new Uint8Array(tampon))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

async function abonnementActuel(): Promise<PushSubscription | null> {
  if (!notificationsPossibles()) return null
  const enregistrement = await navigator.serviceWorker.getRegistration()
  return (await enregistrement?.pushManager.getSubscription()) ?? null
}

/** Vrai si cet appareil reçoit déjà les notifications. */
export async function notificationsActives(): Promise<boolean> {
  return Notification.permission === 'granted' && (await abonnementActuel()) !== null
}

/** sans-service-worker : le service worker n'est enregistré que sur le site en ligne (build de production),
 * pas avec ./dev.sh : aucun appareil ne peut s'y abonner. */
type ResultatActivation = 'active' | 'refusee' | 'indisponible' | 'sans-service-worker'

/** Demande l'autorisation (à appeler depuis un geste de l'utilisateur), abonne l'appareil et l'enregistre. */
export async function activerNotifications(): Promise<ResultatActivation> {
  if (!notificationsPossibles()) return 'indisponible'
  // Sans service worker, navigator.serviceWorker.ready ne se résoudrait jamais : on répond tout de suite.
  if (!(await navigator.serviceWorker.getRegistration())) return 'sans-service-worker'
  const { cle } = await api.pushCle()
  if (!cle) return 'indisponible'
  if ((await Notification.requestPermission()) !== 'granted') return 'refusee'
  const enregistrement = await navigator.serviceWorker.ready
  const abonnement =
    (await enregistrement.pushManager.getSubscription()) ??
    (await enregistrement.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: octets(cle) }))
  await api.pushAbonner({
    endpoint: abonnement.endpoint,
    p256dh: versBase64Url(abonnement.getKey('p256dh')),
    auth: versBase64Url(abonnement.getKey('auth')),
  })
  return 'active'
}

/** Arrête les notifications sur cet appareil. */
export async function desactiverNotifications(): Promise<void> {
  const abonnement = await abonnementActuel()
  if (!abonnement) return
  await api
    .pushDesabonner({
      endpoint: abonnement.endpoint,
      p256dh: versBase64Url(abonnement.getKey('p256dh')),
      auth: versBase64Url(abonnement.getKey('auth')),
    })
    .catch(() => {})
  await abonnement.unsubscribe()
}
