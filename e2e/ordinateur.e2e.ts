// Ordinateur 1366×768 (Chromium desktop), profil desktop-1366 avec SM_E2E_ORDINATEUR=1.
import { expect, request as requete, test, type Page } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { capture } from './aides'

function erreursConsole(page: Page) {
  const erreurs: string[] = []
  page.on('console', (m) => { if (m.type() === 'error') erreurs.push(m.text()) })
  page.on('pageerror', (e) => erreurs.push(e.message))
  return erreurs
}

// Build de production : la vitrine doit rester visible sur ordinateur, contrairement à l'application /app.
test('ordinateur : la vitrine publique reste visible, complète et sans débordement', async ({ page }) => {
  const erreurs = erreursConsole(page)
  await page.goto('http://127.0.0.1:5274/')
  await expect(page.locator('.sv-site')).toBeVisible()
  await expect(page.getByRole('heading', { name: /Ta passion mérite/ })).toBeVisible()
  await expect(page.locator('.sv-hero-art')).toBeVisible()
  const { large, vue, colonnes } = await page.evaluate(() => ({
    large: document.documentElement.scrollWidth,
    vue: window.innerWidth,
    colonnes: getComputedStyle(document.querySelector('.sv-hero')!).gridTemplateColumns,
  }))
  expect(large).toBeLessThanOrEqual(vue)
  expect(colonnes.split(' ').length).toBe(2)
  await capture(page, 'vitrine-ordinateur')
  expect(erreurs).toEqual([])
})

test('ordinateur : seule la route /app affiche l’écran réservé au mobile', async ({ page }) => {
  await page.goto('http://127.0.0.1:5274/app')
  await expect(page.getByText(/Site développé pour/)).toBeVisible()
  await expect(page.locator('#racine')).toBeHidden()
  const { large, vue } = await page.evaluate(() => ({ large: document.documentElement.scrollWidth, vue: window.innerWidth }))
  expect(large).toBeLessThanOrEqual(vue)
  await capture(page, 'ecran-application-ordinateur')
})

test('ordinateur : la confidentialité est lisible depuis la vitrine', async ({ page }) => {
  await page.goto('http://127.0.0.1:5274/')
  await page.getByRole('link', { name: 'Confidentialité' }).click()
  await expect(page.locator('#racine')).toBeVisible()
  await expect(page.getByText('contact@stackmonsters.fr').first()).toBeVisible()
  await expect(page.getByRole('heading', { name: /Confidentialité.*mentions légales/ })).toBeVisible()
  await capture(page, 'confidentialite-ordinateur')
})

test('ordinateur : une session ouverte ne révèle aucune donnée privée sur /app', async ({ page }) => {
  const api = await requete.newContext({ baseURL: 'http://127.0.0.1:8055' })
  const adresse = `r071-ord-${Date.now()}@example.com`
  await api.post('/auth/demande', { data: { email: adresse }, headers: { 'X-Real-IP': '203.0.113.7' } })
  await expect.poll(() => readFileSync('e2e-results/api.log', 'utf8').includes(adresse)).toBe(true)
  const code = [...readFileSync('e2e-results/api.log', 'utf8').matchAll(new RegExp(`code de connexion pour ${adresse} : (\\d{6})`, 'g'))].at(-1)![1]
  const jeton = (await (await api.post('/auth/verification', { data: { email: adresse, code }, headers: { 'X-Real-IP': '203.0.113.7' } })).json()).token
  await api.put('/cans', { headers: { Authorization: `Bearer ${jeton}` }, data: { ean: '2000000000015', nom: 'Privée ordinateur', nb: 1, ajout: '2026-01-01T00:00:00.000Z' } })
  await page.goto('http://127.0.0.1:5274/app')
  await page.evaluate((j) => localStorage.setItem('canstack-jeton', j), jeton)
  await page.reload()
  await expect(page.getByText(/Site développé pour/)).toBeVisible()
  await expect(page.getByText('Privée ordinateur')).toBeHidden()
  await api.dispose()
})
