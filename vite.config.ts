/// <reference types="vitest/config" />
import { defineConfig, loadEnv, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import { createHash } from 'node:crypto'
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { cwd, env as processEnv } from 'node:process'

// Inscrit dans sw.js la liste des fichiers du build et une version propre à ce build :
// tout est préchargé dès l'installation, et chaque déploiement renouvelle le cache.
function serviceWorkerDuBuild(): Plugin {
  let sortie = ''
  return {
    name: 'service-worker-du-build',
    apply: 'build',
    configResolved(config) {
      sortie = resolve(config.root, config.build.outDir)
    },
    // Rolldown appelle aussi closeBundle après un build en échec (avec l'erreur) : rien à compléter dans ce cas,
    // et l'erreur d'origine doit rester visible.
    closeBundle(erreur?: Error) {
      if (erreur) return
      const fichiers = readdirSync(resolve(sortie, 'assets')).sort().map((nom) => `/assets/${nom}`)
      // Les polices .woff ne servent qu'aux navigateurs sans woff2 (antérieurs à la cible Safari 16.4) : jamais
      // demandées par l'appli, elles ne sont pas préchargées (−75 Ko par installation et par déploiement, P-F-05).
      // Elles restent dans le build et dans le CSS, et sont servies normalement si un navigateur les demande.
      const aPrecharger = fichiers.filter((nom) => !nom.endsWith('.woff'))
      const version = createHash('sha256')
        .update(fichiers.join())
        .update(readFileSync(resolve(sortie, 'index.html')))
        .digest('hex')
        .slice(0, 12)
      const chemin = resolve(sortie, 'sw.js')
      const source = readFileSync(chemin, 'utf8')
      const final = source
        .replace("const V = 'sm-dev'", `const V = 'sm-${version}'`)
        .replace('const FICHIERS_BUILD = []', `const FICHIERS_BUILD = ${JSON.stringify(aPrecharger)}`)
      if (!final.includes(version) || final.includes('FICHIERS_BUILD = []')) {
        throw new Error('sw.js : emplacements de version ou de fichiers introuvables.')
      }
      writeFileSync(chemin, final)
    },
  }
}

// Sur Vercel le site est servi à la racine, et l'API sous /api (voir api/index.py).
// Aucune URL absolue ni aucun port ne doit apparaître dans le bundle :
// le front parle toujours au service par un chemin relatif (voir src/config.ts).
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, cwd(), '')
  const statusApp = (processEnv.STATUS_APP ?? env.STATUS_APP ?? 'PRODUCTION').trim().toUpperCase()

  if (!['MAINTENANCE', 'PRODUCTION'].includes(statusApp)) {
    throw new Error('STATUS_APP must be either MAINTENANCE or PRODUCTION.')
  }

  return {
    // Version de l'application, lue dans package.json (même source que l'API).
    define: {
      __VERSION_APP__: JSON.stringify(JSON.parse(readFileSync(resolve(cwd(), 'package.json'), 'utf8')).version),
    },
    plugins: [
      react(),
      serviceWorkerDuBuild(),
      {
        name: 'status-app-page',
        transformIndexHtml: {
          order: 'pre',
          handler(html) {
            return statusApp === 'MAINTENANCE'
              ? readFileSync(resolve(cwd(), 'maintenance.html'), 'utf8')
              : html
          },
        },
      },
    ],
    build: {
      // Cible par défaut de Vite 8 (baseline-widely-available : Safari 16.4, Chrome et Edge 111, Firefox 114) :
      // iOS 14 à 16.3 n'est plus pris en charge (décision du 29/11). Un navigateur plus ancien reçoit un message
      // au lieu d'une page blanche (public/navigateur.js, appelé par index.html).
      assetsInlineLimit: 0,
      // ZXing part dans son propre morceau, chargé au premier scan seulement.
      // Vite 8 (Rolldown) : la forme objet de manualChunks n'existe plus, remplacée par codeSplitting.groups.
      rolldownOptions: {
        output: {
          codeSplitting: {
            groups: [{ name: 'zxing', test: /[\\/]node_modules[\\/](barcode-detector|zxing-wasm)[\\/]/ }],
          },
        },
      },
    },
    // Tests unitaires du dossier src seulement : ni les copies de .vercel/, ni les tests Playwright (e2e/).
    test: {
      include: ['src/**/*.test.{ts,tsx,js}'],
    },
    server: {
      port: 5273,
      // Ne surveiller que le front : le reste (environnement Python, caches, résultats de tests) n'a pas à recharger
      // la page et consommerait des surveillances de fichiers du système (limite fs.inotify.max_user_watches).
      // SM_POLLING=1 : relecture régulière des fichiers au lieu des surveillances du système, quand la limite
      // est atteinte (erreur ENOSPC « System limit for number of file watchers reached »).
      watch: {
        ...(processEnv.SM_POLLING === '1' || env.SM_POLLING === '1' ? { usePolling: true, interval: 400 } : {}),
        ignored: ['**/.venv/**', '**/.vercel/**', '**/__pycache__/**', '**/.pytest_cache/**', '**/test-results/**',
          '**/e2e-results/**', '**/dist/**', '**/api/**', '**/tests/**', '**/scripts/**'],
      },
      // En développement, ./dev.sh lance l'API (uvicorn) sur 8055.
      proxy: {
        '/api': { target: 'http://127.0.0.1:8055', changeOrigin: true },
      },
    },
  }
})
