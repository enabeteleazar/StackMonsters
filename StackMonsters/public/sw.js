// Service worker StackMonsters : coquille de l'appli + dernière liste et photos vues.
// Le build (voir vite.config.ts) remplace les deux lignes suivantes : version et fichiers à précharger.
const V = 'sm-dev'
const FICHIERS_BUILD = []
// Données privées (liste et photos de la collection) : un seul cache, mais chaque entrée est rangée sous une clé
// propre à la session qui l'a obtenue (empreinte du jeton). Une autre session du même navigateur ne la retrouve
// jamais, même hors ligne (#38). Le cache survit aux déploiements ; il est vidé à la déconnexion, à l'ouverture
// d'une nouvelle session et quand le serveur refuse le jeton (voir src/cachePrive.ts).
// L'ancien cache « sm-donnees », commun à toutes les sessions (clé = adresse seule), est supprimé à l'activation
// comme tout cache autre que V et PRIVE.
const PRIVE = 'sm-prive'
const COQUILLE = ['/', '/app', '/navigateur.js', '/favicon.svg', '/manifest.webmanifest', '/icon-192.png', ...FICHIERS_BUILD]

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(V).then((c) => c.addAll(COQUILLE)))
  self.skipWaiting()
})

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((ks) => Promise.all(ks.filter((k) => k !== V && k !== PRIVE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  )
})

const estCoquille = (u, res) =>
  (u.pathname === '/' || u.pathname === '/app' || u.pathname === '/app/' || u.pathname === '/index.html') && (res.headers.get('content-type') || '').startsWith('text/html')

const garder = (nom, req, res) => {
  if (res.ok) {
    const copie = res.clone()
    caches.open(nom).then((c) => c.put(req, copie))
  }
  return res
}

// Empreinte du jeton (SHA-256, hexadécimal) : le jeton lui-même n'est jamais écrit dans le cache.
// Même calcul que src/cachePrive.ts (empreinteJeton) : les deux doivent rester identiques.
const empreinte = async (jeton) => {
  const octets = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(jeton)))
  return Array.from(octets, (o) => o.toString(16).padStart(2, '0')).join('')
}

const jetonDe = (req) => {
  const m = /^Bearer\s+(\S+)$/.exec(req.headers.get('Authorization') || '')
  return m ? m[1] : ''
}

// Clé d'une donnée privée : adresse + empreinte de la session. Sans jeton, aucune clé : ni lecture ni écriture.
const clePrivee = async (req) => {
  const j = jetonDe(req)
  if (!j) return null
  const u = new URL(req.url)
  u.searchParams.set('sm-session', await empreinte(j))
  return new Request(u.toString())
}

const lirePrive = async (req) => {
  try {
    const cle = await clePrivee(req)
    return cle ? await caches.open(PRIVE).then((c) => c.match(cle, { ignoreVary: true })) : undefined
  } catch {
    return undefined
  }
}

const garderPrive = async (req, res) => {
  try {
    const cle = await clePrivee(req)
    if (cle && res.ok) {
      const copie = res.clone()
      await caches.open(PRIVE).then((c) => c.put(cle, copie))
    } else if (cle && (res.status === 401 || res.status === 403)) {
      // Session refusée par le serveur (expirée, révoquée, compte bloqué) : ses données ne restent pas en cache.
      await caches.open(PRIVE).then((c) => c.delete(cle))
    }
  } catch {
    // Stockage plein ou bloqué : la réponse du réseau est rendue quand même, sans copie hors ligne.
  }
  return res
}

self.addEventListener('fetch', (e) => {
  const r = e.request
  const u = new URL(r.url)
  if (r.method !== 'GET' || u.origin !== location.origin) return

  if (u.pathname.startsWith('/api/')) {
    // Seules la liste et les photos déjà vues sont gardées hors ligne ; le reste exige le réseau.
    if (u.pathname === '/api/cans') {
      e.respondWith(
        fetch(r)
          .then((res) => garderPrive(r, res))
          .catch(() => lirePrive(r).then((m) => m || Response.error())),
      )
    } else if (/^\/api\/cans\/[^/]+\/photo$/.test(u.pathname)) {
      // L'adresse porte la version de la photo : une réponse gardée reste valable.
      e.respondWith(lirePrive(r).then((m) => m || fetch(r).then((res) => garderPrive(r, res))))
    }
    return
  }

  // Page : réseau d'abord (mises à jour), cache en secours. Seule la page de l'appli (« / », en HTML) remplace la
  // coquille hors ligne : ouvrir /robots.txt, /sitemap.xml ou /maintenance.html ne doit pas l'écraser (K-01).
  if (r.mode === 'navigate') {
    e.respondWith(fetch(r).then((res) => (estCoquille(u, res) ? garder(V, u.pathname === '/app/' ? '/app' : u.pathname, res) : res)).catch(() => caches.match(u.pathname.startsWith('/app') ? '/app' : '/')))
    return
  }

  // Fichiers du build et coquille : cache d'abord, renouvelé à chaque déploiement. ignoreVary : un fichier du build
  // porte son empreinte dans son nom, sa copie vaut pour toute requête. Sans cela, une réponse « Vary: Origin » (vite
  // preview) préchargée sans en-tête Origin ne servait pas l'import() d'un écran chargé à la demande (P-F-04).
  e.respondWith(caches.match(r, { ignoreVary: true }).then((m) => m || fetch(r).then((res) => garder(V, r, res))))
})

// Notifications : message du propriétaire à tous (voir « Administration » dans le README).
self.addEventListener('push', (e) => {
  let d = {}
  try {
    d = e.data ? e.data.json() : {}
  } catch {
    d = { texte: e.data ? e.data.text() : '' }
  }
  // Appli ouverte : elle affiche aussitôt le message en popup (en plus de la notification système).
  const prevenir = self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((fenetres) => {
    for (const f of fenetres) f.postMessage({ type: 'notification', annonce: d.annonce || null })
  })
  e.waitUntil(
    Promise.all([
      prevenir,
      self.registration.showNotification(d.titre || 'StackMonsters', {
        body: d.texte || '',
        icon: '/icon-192.png',
        badge: '/icon-192.png',
        tag: d.annonce ? `annonce-${d.annonce}` : (d.notification ? `notification-${d.notification}` : undefined),
        data: { url: d.url || '/' },
      }),
    ]),
  )
})

// Toucher la notification ouvre l'appli (ou la ramène au premier plan) ; le message s'y affiche en popup.
self.addEventListener('notificationclick', (e) => {
  e.notification.close()
  e.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((fenetres) => {
      const ouverte = fenetres.find((f) => 'focus' in f)
      return ouverte ? ouverte.focus() : self.clients.openWindow(e.notification.data?.url || '/')
    }),
  )
})
