import { defineConfig, devices } from '@playwright/test'
import { existsSync, mkdirSync } from 'node:fs'
import { resolve } from 'node:path'

// Une base dédiée est obligatoire : ces tests créent et suppriment des comptes.
const base = process.env.E2E_DATABASE_URL
if (!base) throw new Error('E2E_DATABASE_URL manquante : utiliser une base jetable, jamais la production.')

// Journal de l'API (les tests y lisent les codes de connexion). Il est vidé par la commande du serveur, au démarrage
// d'uvicorn, une seule fois par suite : pas ici, car cette config est relue par chaque processus de test (et par le
// nouveau processus lancé après un échec), ce qui effaçait le journal en cours de suite (#36).
const JOURNAL_API = 'e2e-results/api.log'
mkdirSync('e2e-results', { recursive: true })

const python = process.env.E2E_PYTHON ?? 'python'
// Administration dans le Dashboard (SM-038) : dépôt DashboardStackMonster à côté de celui-ci (ou SM_DASHBOARD_DIR),
// servi par son serveur local (node server.js, SQLite jetable, sans mot de passe) et branché sur l'API de test. Sans
// ce dépôt, les parcours d'administration sont sautés (SM_E2E_DASHBOARD reste vide) et le reste de la suite tourne.
const DASHBOARD_DIR = resolve(process.env.SM_DASHBOARD_DIR ?? '../DashboardStackMonster')
const DASHBOARD_PORT = 5291
const AVEC_DASHBOARD = existsSync(resolve(DASHBOARD_DIR, 'server.js'))
process.env.SM_E2E_DASHBOARD = AVEC_DASHBOARD ? `http://127.0.0.1:${DASHBOARD_PORT}` : ''

// Build de l'appli pour les parcours PWA : dans e2e-results/ (ignoré par git et par la surveillance de Vite).
const SORTIE_PWA = 'e2e-results/pwa'

// Profils (une seule config depuis la 0.7.3, I-13 ; l'ancienne playwright.recette.config.ts est retirée) :
// - par défaut : mobile-pixel7 seul (Pixel 7, Chromium), tous les parcours sauf « ordinateur » ;
// - SM_E2E_ORDINATEUR=1 : en plus, desktop-1366 (parcours « ordinateur » seulement : au-delà de 1024 px avec
//   souris, l'appli affiche volontairement l'écran « Site développé pour mobile ») et desktop-1024 (tous les autres
//   parcours en fenêtre 1024×768, souris, pas de tactile : seule façon d'utiliser l'appli sur ordinateur).
// Un seul profil : --project=desktop-1024 (avec SM_E2E_ORDINATEUR=1).
const ORDINATEUR = process.env.SM_E2E_ORDINATEUR === '1'
const PROFILS = [
  { name: 'mobile-pixel7', use: { ...devices['Pixel 7'] }, testIgnore: /ordinateur/ },
  ...(ORDINATEUR
    ? [
        { name: 'desktop-1366', use: { ...devices['Desktop Chrome'], viewport: { width: 1366, height: 768 } }, testMatch: /ordinateur\.e2e\.ts/ },
        { name: 'desktop-1024', use: { ...devices['Desktop Chrome'], viewport: { width: 1024, height: 768 } }, testIgnore: /ordinateur/ },
      ]
    : []),
]

export default defineConfig({
  testDir: 'e2e',
  testMatch: '*.e2e.ts', // nom distinct : Vitest ne doit pas exécuter ces fichiers
  // Les parcours « ordinateur » exigent un profil bureau : voir PROFILS (jamais sous le profil Pixel 7).
  projects: PROFILS,
  // Dossier des résultats (traces, captures d'échec) ; RECETTE_SORTIE : ancien nom, encore accepté.
  outputDir: process.env.SM_E2E_SORTIE ?? process.env.RECETTE_SORTIE ?? 'test-results',
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  // Animations réduites (l'appli respecte prefers-reduced-motion) : les fumées floutées et animées en boucle de
  // l'accueil et de la connexion rendaient chaque image coûteuse dans Chromium sans écran ; sur une machine chargée,
  // Playwright attendait jusqu'à 12 s qu'un bouton soit « stable », et les parcours à plusieurs comptes dépassaient
  // les 30 s par test (échecs intermittents, par exemple « signaler un membre » au clic sur l'onglet Membres).
  // Trace gardée seulement en cas d'échec : de quoi analyser une instabilité sans ralentir les passages verts
  // (« --trace off » en ligne de commande la désactive).
  use: { baseURL: 'http://127.0.0.1:5273', reducedMotion: 'reduce', trace: 'retain-on-failure', screenshot: 'only-on-failure' },
  webServer: [
    {
      // Base e2e remise à zéro AVANT le démarrage de l'API (scripts/reinit_e2e.py, garde-fou : locale, « sm_e2e » ou
      // « e2e_… » seulement ; un refus empêche la suite de démarrer) : ordre garanti, indépendant de Playwright.
      // « > » vide le journal au démarrage d'uvicorn.
      command: `${python} scripts/reinit_e2e.py && ${python} -m uvicorn api.index:app --host 127.0.0.1 --port 8055 > ${JOURNAL_API} 2>&1`,
      url: 'http://127.0.0.1:8055/auth/moi',
      ignoreHTTPSErrors: true,
      reuseExistingServer: false,
      env: {
        DATABASE_URL: base,
        AUTH_DEV: '1',
        RESEND_API_KEY: '',
        SESSION_SECRET: 'e2e-session-secret',
        OWNER_EMAIL: 'proprietaire-e2e@example.com',
        // Tous les comptes de test viennent de 127.0.0.1 : les limites par IP les bloqueraient.
        SM_COMPTES_MAX_IP_JOUR: '1000',
        SM_COMPTES_MAX_HEURE: '1000',
        // Notification de test (#31) : active ici comme en Preview (absente en production : route 404, bouton caché).
        NOTIF_TEST_ACTIVE: '1',
        // Le Dashboard local (autre origine) appelle l'API : seule son origine est autorisée (CORS).
        SM_ADMIN_ORIGINS: `http://127.0.0.1:${DASHBOARD_PORT}`,
        SM_DEMANDES_MAX_HEURE: '1000',
        SM_DEMANDES_MAX_IP: '1000',
        SM_DEMANDES_MAX_IP_JOUR: '1000',
        SM_VERIFICATIONS_MAX_IP: '1000',
      },
    },
    {
      command: 'pnpm exec vite --host 127.0.0.1 --port 5273 --strictPort',
      url: 'http://127.0.0.1:5273',
      reuseExistingServer: false,
      // Bouton « Administration » des Réglages : vers le Dashboard local.
      env: { VITE_ADMIN_URL: `http://127.0.0.1:${DASHBOARD_PORT}/administration` },
    },
    {
      // Appli construite comme en production (service worker actif, version sm-<hash>) pour les parcours PWA hors
      // ligne (#38) : le serveur de développement n'enregistre pas le service worker. Même proxy /api que ci-dessus.
      command: `pnpm exec vite build --outDir ${SORTIE_PWA} --emptyOutDir --logLevel warn && pnpm exec vite preview --outDir ${SORTIE_PWA} --host 127.0.0.1 --port 5274 --strictPort`,
      url: 'http://127.0.0.1:5274',
      reuseExistingServer: false,
      timeout: 180_000,
      env: { VITE_ADMIN_URL: `http://127.0.0.1:${DASHBOARD_PORT}/administration` },
    },
    ...(AVEC_DASHBOARD
      ? [
          {
            // Base SQLite jetable du Dashboard (statistiques de visite), vidée à chaque suite. Toutes les variables lues
            // dans un éventuel .env du Dashboard sont neutralisées ici (jamais sa base ni ses jetons réels).
            command: `rm -f ${resolve('e2e-results/dashboard.db')}* && node server.js`,
            cwd: DASHBOARD_DIR,
            url: `http://127.0.0.1:${DASHBOARD_PORT}/healthz`,
            reuseExistingServer: false,
            env: {
              PORT: String(DASHBOARD_PORT), HOST: '127.0.0.1', DB_PATH: resolve('e2e-results/dashboard.db'),
              DATABASE_URL: '', POSTGRES_URL: '', DASHBOARD_PASSWORD: '', VERCEL: '', VERCEL_TOKEN: '', SITE_VERCEL_TOKEN: '',
              SITE_VERCEL_PROJECT_ID: '', SM_API_URL: 'http://127.0.0.1:8055',
            },
          },
        ]
      : []),
  ],
})
