// Recette 0.7.1 (SM-020) : ordinateur 1366×768 (Chromium desktop). L'appli y affiche volontairement l'écran
// « Site développé pour mobile » ; on vérifie cet écran, la confidentialité, et qu'une session ouverte n'y expose rien.
import { expect, request as requete, test, type Page } from '@playwright/test'
import { mkdirSync, readFileSync } from 'node:fs'

const PREUVES = process.env.RECETTE_PREUVES ?? 'e2e-results/recette-preuves'
mkdirSync(PREUVES, { recursive: true })
const capture = (page: Page, nom: string) =>
  page.screenshot({ path: `${PREUVES}/${test.info().project.name}-${nom}.png`, fullPage: true })

function erreursConsole(page: Page) {
  const erreurs: string[] = []
  page.on('console', (m) => { if (m.type() === 'error') erreurs.push(m.text()) })
  page.on('pageerror', (e) => erreurs.push(e.message))
  return erreurs
}

// Sur le build de production (5274) : en développement, le worktree (node_modules en lien symbolique hors du dossier)
// fait refuser par Vite les polices @fontsource (403 « outside of Vite serving allow list »), artefact local.
test('ordinateur : écran « mobile » sans erreur ni débordement, appli masquée (build de production)', async ({ page }) => {
  const erreurs = erreursConsole(page)
  await page.goto('http://127.0.0.1:5274/')
  await expect(page.getByText(/Site développé pour/)).toBeVisible()
  await expect(page.locator('#racine')).toBeHidden()
  const { large, vue } = await page.evaluate(() => ({ large: document.documentElement.scrollWidth, vue: window.innerWidth }))
  expect(large).toBeLessThanOrEqual(vue)
  await capture(page, 'ecran-ordinateur')
  expect(erreurs).toEqual([])
})

test('ordinateur : la confidentialité reste lisible (lien du pied de page)', async ({ page }) => {
  await page.goto('/')
  await page.getByRole('link', { name: 'Confidentialité' }).click()
  await expect(page.locator('#racine')).toBeVisible()
  await expect(page.getByText('contact@stackmonsters.fr').first()).toBeVisible()
  await capture(page, 'confidentialite-ordinateur')
})

test('ordinateur : une session ouverte n’affiche aucune donnée privée sur l’écran réservé', async ({ page }) => {
  const api = await requete.newContext({ baseURL: 'http://127.0.0.1:8055' })
  const adresse = `r071-ord-${Date.now()}@example.com`
  await api.post('/auth/demande', { data: { email: adresse }, headers: { 'X-Real-IP': '203.0.113.7' } })
  await expect.poll(() => readFileSync('e2e-results/api.log', 'utf8').includes(adresse)).toBe(true)
  const code = [...readFileSync('e2e-results/api.log', 'utf8').matchAll(new RegExp(`code de connexion pour ${adresse} : (\\d{6})`, 'g'))].at(-1)![1]
  const jeton = (await (await api.post('/auth/verification', { data: { email: adresse, code }, headers: { 'X-Real-IP': '203.0.113.7' } })).json()).token
  await api.put('/cans', { headers: { Authorization: `Bearer ${jeton}` }, data: { ean: '2000000000015', nom: 'Privée ordinateur', nb: 1, ajout: '2026-01-01T00:00:00.000Z' } })
  await page.goto('/')
  await page.evaluate((j) => localStorage.setItem('canstack-jeton', j), jeton)
  await page.reload()
  await expect(page.getByText(/Site développé pour/)).toBeVisible()
  await expect(page.getByText('Privée ordinateur')).toBeHidden()
  await api.dispose()
})
