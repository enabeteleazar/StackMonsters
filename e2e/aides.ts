// Aides communes aux parcours e2e (I-35, 0.7.3) : une seule définition au lieu d'une copie par fichier.
// Ce fichier ne finit pas par .e2e.ts : Playwright ne le prend pas pour des tests.
import { expect, test, type Page } from '@playwright/test'
import { mkdirSync, readFileSync } from 'node:fs'

export const JOURNAL_API = 'e2e-results/api.log' // écrit par le serveur d'API (playwright.config.ts)
export const API = 'http://127.0.0.1:8055'
export const PWA = 'http://127.0.0.1:5274' // build de production (vite preview)
/** Dashboard local (SM-038) : '' s'il n'est pas lancé (dépôt DashboardStackMonster absent, voir playwright.config.ts). */
export const DASHBOARD = process.env.SM_E2E_DASHBOARD ?? ''
export const PROPRIETAIRE = 'proprietaire-e2e@example.com'
export const PNG_1PX =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg=='

let compteur = 0
export const unique = () => `${Date.now()}${++compteur}`

/** Code EAN-13 complété de sa clé de contrôle. */
export function avecCle(corps: string): string {
  const total = [...corps].reverse().reduce((s, c, i) => s + Number(c) * (i % 2 === 0 ? 3 : 1), 0)
  return `${corps}${(10 - (total % 10)) % 10}`
}
/** Code interne (préfixe 20), unique pour la suite. */
export const ean13 = () => avecCle(`20${unique().slice(-10).padStart(10, '0')}`)

/** Codes de connexion envoyés à cette adresse, lus dans le journal de l'API. */
export const codes = (adresse: string) =>
  [...readFileSync(JOURNAL_API, 'utf8').matchAll(new RegExp(`code de connexion pour ${adresse} : (\\d{6})`, 'g'))].map(
    (m) => m[1],
  )

export const nav = (page: Page, nom: string) => page.locator('nav.nav-bas').getByRole('button', { name: nom })

/** Connexion par code, jusqu'au clic sur « Se connecter » (sans présumer de l'écran qui suit). */
export async function saisirCodeDeConnexion(page: Page, adresse: string) {
  const avant = codes(adresse).length
  await page.goto('/')
  await page.getByRole('button', { name: 'C’est parti' }).click()
  await page.fill('#f-email', adresse)
  await page.getByRole('button', { name: 'Recevoir le code' }).click()
  await page.waitForSelector('#f-code')
  await expect.poll(() => codes(adresse).length).toBeGreaterThan(avant)
  await page.fill('#f-code', codes(adresse).at(-1)!)
  await page.getByRole('button', { name: 'Se connecter' }).click()
}

/** Invitation à installer l'appli (première connexion sur cet appareil) : refermée pour la suite du parcours. */
export async function fermerInvitation(page: Page) {
  // Elle attend la réponse du message d'accueil (#34) : on lui laisse un court instant pour apparaître.
  const invitation = page.getByRole('dialog', { name: /Installe StackMonsters/ })
  await invitation.waitFor({ timeout: 1500 }).catch(() => {})
  if (await invitation.isVisible()) await invitation.getByRole('button', { name: /Compris|Plus tard/ }).click()
}

// Captures de preuves : SM_E2E_PREUVES (RECETTE_PREUVES, ancien nom, encore accepté). Chaque capture est préfixée par
// le nom du profil Playwright (mobile-pixel7, desktop-1024, desktop-1366).
const PREUVES = process.env.SM_E2E_PREUVES ?? process.env.RECETTE_PREUVES ?? 'e2e-results/preuves'
export const capture = (page: Page, nom: string) => {
  mkdirSync(PREUVES, { recursive: true })
  return page.screenshot({ path: `${PREUVES}/${test.info().project.name}-${nom}.png`, fullPage: true })
}
export const cheminPreuve = (nom: string) => {
  mkdirSync(PREUVES, { recursive: true })
  return `${PREUVES}/${test.info().project.name}-${nom}`
}

/** Administration du Dashboard, connectée au compte du propriétaire (même parcours que l'appli : code par e-mail). */
export async function administration(page: Page, adresse = PROPRIETAIRE) {
  const avant = codes(adresse).length
  await page.goto(`${DASHBOARD}/administration`)
  await page.fill('#adm-email', adresse)
  await page.getByRole('button', { name: 'Recevoir le code' }).click()
  await expect.poll(() => codes(adresse).length).toBeGreaterThan(avant)
  await page.fill('#adm-code', codes(adresse).at(-1)!)
  await page.getByRole('button', { name: 'Se connecter' }).click()
  await expect(page.locator('#session-email')).toHaveText(adresse)
}

/** Onglet de l'administration du Dashboard. */
export const onglet = (page: Page, nom: string) => page.getByRole('tab', { name: nom, exact: true }).click()
