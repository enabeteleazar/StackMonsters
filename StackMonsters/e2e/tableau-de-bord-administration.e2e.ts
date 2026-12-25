// Administration dans le Dashboard (SM-038) et fusion de fiches (SM-037), contre l'API locale de test : connexion du
// propriétaire, refus d'un membre, comptes, fiches (outils du propriétaire), statistiques, fusion avec prévisualisation,
// journal et annulation, déconnexion. Le Dashboard local est lancé par playwright.config.ts (SM_DASHBOARD_DIR).
// Nom choisi pour passer après parcours.e2e.ts et regressions.e2e.ts (ordre alphabétique, un seul worker).
import { expect, request as requete, test, type APIRequestContext, type Page } from '@playwright/test'
import { administration, API, capture, codes, DASHBOARD, ean13, onglet, PNG_1PX, PROPRIETAIRE, unique } from './aides'

test.skip(!DASHBOARD, 'Dashboard absent (SM_DASHBOARD_DIR)')

const email = () => `adm-${unique()}@example.com`
let api: APIRequestContext
test.beforeAll(async () => {
  api = await requete.newContext({ baseURL: API })
})
test.afterAll(async () => api?.dispose())

let ip = 0
async function jetonPour(adresse: string): Promise<string> {
  const avant = codes(adresse).length
  const entetes = { 'X-Real-IP': `203.0.113.${(ip++ % 250) + 1}` }
  expect((await api.post('/auth/demande', { data: { email: adresse }, headers: entetes })).status()).toBe(200)
  await expect.poll(() => codes(adresse).length).toBeGreaterThan(avant)
  const r = await api.post('/auth/verification', { data: { email: adresse, code: codes(adresse).at(-1) }, headers: entetes })
  expect(r.status()).toBe(200)
  return (await r.json()).token
}
// Une adresse de documentation par appel : les limites par IP (signalements, propositions) ne s'additionnent pas.
const appel = async (methode: 'get' | 'post' | 'put' | 'delete' | 'patch', url: string, jeton: string, data?: unknown) =>
  api[methode](url, { headers: { Authorization: `Bearer ${jeton}`, 'X-Real-IP': `192.0.2.${(ip++ % 250) + 1}` }, data })
/** Code EAN-13 du commerce (hors préfixe interne 20), clé de contrôle comprise. */
const codeReel = (premier: string) => {
  const c = `${premier}${unique().slice(-11).padStart(11, '0')}`
  return `${c}${(10 - ([...c].reverse().reduce((s, x, i) => s + Number(x) * (i % 2 === 0 ? 3 : 1), 0) % 10)) % 10}`
}
const canette = (ean: string, nom: string, extra: object = {}) => ({ ean, nom, nb: 1, ajout: '2026-01-01T00:00:00.000Z', ...extra })

/** Pas de défilement horizontal (mobile comme ordinateur). */
async function sansDebordement(page: Page) {
  const { large, vue } = await page.evaluate(() => ({ large: document.documentElement.scrollWidth, vue: window.innerWidth }))
  expect(large, 'défilement horizontal').toBeLessThanOrEqual(vue)
}

test('connexion : un membre est refusé par l’API, le propriétaire entre ; session gardée, puis déconnexion', async ({ page }) => {
  // Membre : connecté, mais l'API lui refuse tout (403) ; la page le dit.
  const membre = email()
  await jetonPour(membre)
  await administration(page, membre)
  await expect(page.getByRole('alert').filter({ hasText: 'n’est pas le compte propriétaire' })).toBeVisible()
  await expect(page.getByRole('tab')).toHaveCount(0)
  const jetonMembre = await page.evaluate(() => localStorage.getItem('sm-admin-jeton')!)
  expect((await appel('get', '/admin/comptes', jetonMembre)).status()).toBe(403)
  await page.getByRole('button', { name: 'Se déconnecter' }).click()
  await expect(page.getByRole('heading', { name: 'Connexion du propriétaire' })).toBeVisible()
  expect((await appel('get', '/auth/moi', jetonMembre)).status()).toBe(401) // session fermée côté serveur
  await capture(page, 'sm038-connexion')

  // Code faux : refusé, rien n'est gardé.
  await page.fill('#adm-email', PROPRIETAIRE)
  await page.getByRole('button', { name: 'Recevoir le code' }).click()
  await page.fill('#adm-code', '000000')
  await page.getByRole('button', { name: 'Se connecter' }).click()
  await expect(page.getByText(/Code invalide ou expiré|Refusé/)).toBeVisible()

  await administration(page)
  await expect(page.getByRole('tab')).toHaveCount(6)
  await page.reload() // jeton gardé dans le navigateur (comme l'appli)
  await expect(page.locator('#session-email')).toHaveText(PROPRIETAIRE)
  await page.getByRole('button', { name: 'Se déconnecter' }).click()
  await expect(page.getByRole('heading', { name: 'Connexion du propriétaire' })).toBeVisible()
  expect(await page.evaluate(() => localStorage.getItem('sm-admin-jeton'))).toBeNull()
})

test('comptes : recherche, propriétaire protégé, suppression avec l’adresse recopiée ; statistiques', async ({ page }) => {
  const membre = email()
  const jeton = await jetonPour(membre)
  await appel('put', '/cans', jeton, canette(ean13(), `Compte ${unique()}`))
  await administration(page)
  await expect(page.getByRole('tab', { name: 'Comptes', exact: true })).toHaveAttribute('aria-selected', 'true')
  const proprio = page.locator('.adm-carte').filter({ hasText: PROPRIETAIRE })
  await expect(proprio.getByText('Propriétaire', { exact: true })).toBeVisible()
  await expect(proprio.getByRole('button')).toHaveCount(0) // ni blocage ni suppression du propriétaire
  await page.getByLabel('Chercher une adresse').fill(membre)
  await expect(page.locator('.adm-carte')).toHaveCount(1)
  const carte = page.locator('.adm-carte').filter({ hasText: membre })
  await expect(carte).toContainText('1 canette · créé')
  await sansDebordement(page)
  await capture(page, 'sm038-comptes')

  // Adresse mal recopiée : rien n'est supprimé.
  page.once('dialog', (d) => d.accept('autre@example.com'))
  await carte.getByRole('button', { name: 'Supprimer' }).click()
  await expect(page.getByText('Adresse différente : rien n’a été supprimé')).toBeVisible()
  expect((await appel('get', '/auth/moi', jeton)).status()).toBe(200)
  // Annulé : rien non plus.
  page.once('dialog', (d) => d.dismiss())
  await carte.getByRole('button', { name: 'Supprimer' }).click()
  expect((await appel('get', '/auth/moi', jeton)).status()).toBe(200)
  page.once('dialog', (d) => {
    expect(d.message()).toContain(`Supprimer définitivement ${membre}`)
    void d.accept(membre)
  })
  await carte.getByRole('button', { name: 'Supprimer' }).click()
  await expect(page.locator('.adm-carte')).toHaveCount(0)
  expect((await appel('get', '/auth/moi', jeton)).status()).toBe(401)

  // Statistiques (ancienne page de l'appli).
  await onglet(page, 'Statistiques')
  for (const t of ['Utilisateurs', 'Références', 'Connexions uniques']) {
    await expect(page.locator('.kpi').filter({ hasText: t }).locator('b')).toHaveText(/^\d[\d\s ]*$/)
  }
  await capture(page, 'sm038-statistiques')
})

test('fiches : modération, signalement traité, photo, modification, codes et suppression (outils du propriétaire)', async ({ page }) => {
  const jeton = await jetonPour(email())
  const nom = `Proposée ${unique()}`
  const r = await appel('post', '/wiki/propositions', jeton, { nom, confirmer_doublon: true })
  expect(r.status()).toBe(201)
  const ean = (await r.json()).ean as string
  expect((await appel('post', `/wiki/${ean}/signalement`, jeton, { motif: 'nom mal écrit' })).status()).toBe(201)

  await administration(page)
  await onglet(page, 'Fiches')
  const proposees = page.getByRole('list', { name: 'Fiches proposées, à vérifier' })
  await expect(page.getByRole('list', { name: 'Fiches signalées' }).getByText('nom mal écrit')).toBeVisible()
  await proposees.getByRole('button', { name: new RegExp(nom) }).click()
  const fiche = page.getByRole('dialog', { name: nom })
  await expect(fiche.getByText('Fiche à vérifier : ajoutée par un membre')).toBeVisible()
  await expect(fiche.getByText('proposition d’un membre')).toBeVisible()
  await capture(page, 'sm038-fiche')

  // Refus avec motif, puis acceptation : historique gardé.
  await fiche.getByRole('button', { name: 'Refuser la fiche' }).click()
  await fiche.getByLabel('Motif du refus (facultatif)').fill('photo floue')
  await fiche.getByRole('button', { name: 'Confirmer le refus' }).click()
  await expect(fiche.getByText(/Fiche refusée ou masquée/)).toBeVisible()
  await fiche.getByRole('button', { name: 'Accepter la fiche' }).click()
  await expect(fiche.getByRole('list', { name: 'Historique de modération' })).toContainText('Refusée — photo floue')
  await expect(fiche.getByRole('list', { name: 'Historique de modération' })).toContainText('Acceptée')

  // Signalement traité.
  await fiche.getByRole('region', { name: 'Erreurs signalées' }).getByRole('button', { name: 'Marquer comme traité' }).click()
  await expect(fiche.getByRole('region', { name: 'Erreurs signalées' })).toHaveCount(0)

  // Photo : ajout (fichier choisi, réduit dans le navigateur), affichée avec le jeton, puis retrait (confirmation).
  await fiche.getByLabel('Choisir la photo de la fiche').setInputFiles({
    name: 'canette.png', mimeType: 'image/png', buffer: Buffer.from(PNG_1PX.split(',')[1], 'base64'),
  })
  await expect(fiche.getByRole('button', { name: 'Retirer la photo' })).toBeVisible()
  await expect(fiche.locator('.adm-fiche-tete img')).toHaveAttribute('src', /^blob:/)
  page.once('dialog', (d) => d.accept())
  await fiche.getByRole('button', { name: 'Retirer la photo' }).click()
  await expect(fiche.getByRole('button', { name: 'Ajouter une photo' })).toBeVisible()

  // Modification : nom, catégorie, volume.
  await fiche.getByRole('button', { name: 'Modifier la fiche' }).click()
  const nouveau = `${nom} Corrigée`
  await fiche.getByLabel('Nom').fill(nouveau)
  await fiche.getByLabel('Catégorie').selectOption('Juiced')
  await fiche.getByLabel('Volume', { exact: true }).selectOption('500')
  await fiche.getByRole('button', { name: 'Enregistrer' }).click()
  await expect(fiche.getByRole('heading', { name: nouveau })).toBeVisible()
  await expect(fiche.locator('dl')).toContainText('Juiced')
  await expect(fiche.locator('dl')).toContainText('500 ml')
  await fiche.getByRole('button', { name: 'Fermer' }).click()

  // Code secondaire retiré (confirmation), puis fiche encore possédée : suppression refusée, masquage proposé.
  const possedee = codeReel('4')
  const code2 = codeReel('3')
  expect((await appel('put', '/cans', jeton, canette(possedee, `Possédée ${unique()}`))).status()).toBe(200)
  expect((await appel('post', `/wiki/${possedee}/code-barres`, jeton, { ean: code2 })).status()).toBe(200)
  expect((await appel('post', `/wiki/${possedee}/signalement`, jeton, { motif: 'doublon' })).status()).toBe(201)
  await page.reload()
  await onglet(page, 'Fiches')
  await page.getByRole('list', { name: 'Fiches signalées' }).getByRole('button', { name: /Possédée/ }).click()
  const f2 = page.getByRole('dialog', { name: /Possédée/ })
  page.once('dialog', (d) => d.accept())
  await f2.getByRole('button', { name: `Retirer le code ${code2}` }).click()
  await expect(f2.getByText(code2)).toHaveCount(0)
  page.once('dialog', (d) => d.accept())
  await f2.getByRole('button', { name: 'Supprimer la fiche du Wiki' }).click()
  await expect(f2.getByRole('alert')).toContainText('Suppression impossible : cette canette est dans au moins une collection')
  await f2.getByRole('button', { name: 'Masquer du Wiki' }).click()
  await expect(f2.getByText(/Fiche refusée ou masquée/)).toBeVisible()
  await f2.getByRole('button', { name: 'Fermer' }).click()

  // Fiche dans aucune collection : supprimée.
  await onglet(page, 'Fiches')
  const libre = `Libre ${unique()}`
  const rl = await appel('post', '/wiki/propositions', jeton, { nom: libre, confirmer_doublon: true })
  await page.reload()
  await onglet(page, 'Fiches')
  await page.getByRole('list', { name: 'Fiches proposées, à vérifier' }).getByRole('button', { name: new RegExp(libre) }).click()
  page.once('dialog', (d) => d.accept())
  await page.getByRole('dialog', { name: libre }).getByRole('button', { name: 'Supprimer la fiche du Wiki' }).click()
  await expect(page.getByRole('dialog', { name: libre })).toHaveCount(0)
  expect((await appel('get', `/wiki/code/${(await rl.json()).ean}`, jeton)).status()).toBe(200)
  expect((await (await appel('get', `/wiki/code/${(await rl.json()).ean}`, jeton)).json()).fiche).toBeNull()
})

test('fusion de fiches : recherche, prévisualisation, confirmation, journal et annulation', async ({ page }) => {
  test.setTimeout(90_000)
  const proprio = await jetonPour(PROPRIETAIRE)
  const membre = await jetonPour(email())
  const autre = await jetonPour(email())
  const [a, b] = [ean13(), ean13()]
  const base = `Fusion ${unique()}`
  const [nomA, nomB] = [`${base} Mango`, `${base} Mangue Bis`]
  await appel('put', '/cans', proprio, canette(a, nomA))
  await appel('put', '/cans', membre, canette(b, nomB, { nb: 3, notes: 'notes de B', etat: 'Pleine' }))
  await appel('put', '/cans', autre, canette(a, nomA, { nb: 2, notes: 'chez A' }))
  await appel('put', '/cans', autre, canette(b, nomB, { nb: 1, notes: 'chez B' }))
  await appel('delete', `/cans/${a}`, proprio) // le propriétaire ne garde rien : seuls les membres comptent
  const lignes = async (jeton: string) => ((await (await appel('get', '/cans', jeton)).json()) as { ean: string; nb: number; notes: string }[])
    .filter((c) => c.ean === a || c.ean === b).map((c) => [c.ean, c.nb, c.notes])

  await administration(page)
  await onglet(page, 'Fusion')
  for (const [role, nom] of [['gardee', nomA], ['absorbee', nomB]] as const) {
    await page.locator(`#adm-fusion-${role}`).fill(nom)
    await page.locator(`#adm-fusion-${role}`).press('Enter')
    await page.getByRole('list', { name: new RegExp(`Résultats : Fiche ${role === 'gardee' ? 'gardée' : 'absorbée'}`) })
      .getByRole('button', { name: new RegExp(nom) }).first().click()
  }
  await page.getByRole('button', { name: 'Prévisualiser la fusion' }).click()
  const apercu = page.getByRole('region', { name: 'Prévisualisation de la fusion' })
  await expect(apercu).toContainText('2 membres touchés : 3 lignes de collection → 2 (6 exemplaires, aucun perdu).')
  await expect(apercu).toContainText('1 membre avait les deux fiches : une seule ligne, quantités additionnées (2 + 1 = 3)')
  await expect(apercu).toContainText(`Codes-barres rattachés à la fiche gardée : ${b}.`)
  await sansDebordement(page)
  await capture(page, 'sm037-fusion-apercu')
  // Rien n'est écrit par la prévisualisation.
  expect(await lignes(membre)).toEqual([[b, 3, 'notes de B']])

  // Confirmation refusée : rien ne change ; acceptée : fusion faite.
  page.once('dialog', (d) => d.dismiss())
  await apercu.getByRole('button', { name: 'Fusionner' }).click()
  expect(await lignes(autre)).toHaveLength(2)
  page.once('dialog', (d) => {
    expect(d.message()).toContain(`dans « ${nomA} » (${a})`)
    void d.accept()
  })
  await apercu.getByRole('button', { name: 'Fusionner' }).click()
  await expect(page.getByRole('status').filter({ hasText: /Fusion n° \d+ faite/ }).first()).toBeVisible()
  expect(await lignes(membre)).toEqual([[a, 3, 'notes de B']])
  expect(await lignes(autre)).toEqual([[a, 3, 'chez A\n\nchez B']])
  expect((await (await appel('get', `/wiki/code/${b}`, membre)).json()).fiche.ean).toBe(a) // scan du code de B → A
  const ligne = page.locator('tbody tr').filter({ hasText: nomB })
  await expect(ligne.getByText('Faite')).toBeVisible()
  await capture(page, 'sm037-fusion-journal')

  // Annulation exacte.
  page.once('dialog', (d) => d.accept())
  await ligne.getByRole('button', { name: 'Annuler' }).click()
  await expect(ligne.getByText(/Annulée le/)).toBeVisible()
  expect(await lignes(membre)).toEqual([[b, 3, 'notes de B']])
  expect((await lignes(autre)).sort()).toEqual([[a, 2, 'chez A'], [b, 1, 'chez B']].sort())

  // Nouvelle fusion, puis un membre change sa canette : l'annulation est refusée et dit pourquoi.
  await expect(page.getByRole('button', { name: 'Prévisualiser la fusion' })).toBeEnabled({ enabled: false })
  await page.locator('#adm-fusion-absorbee').fill(nomB)
  await page.locator('#adm-fusion-absorbee').press('Enter')
  await page.getByRole('list', { name: /Résultats : Fiche absorbée/ }).getByRole('button', { name: new RegExp(nomB) }).first().click()
  await page.getByRole('button', { name: 'Prévisualiser la fusion' }).click()
  page.once('dialog', (d) => d.accept())
  await page.getByRole('region', { name: 'Prévisualisation de la fusion' }).getByRole('button', { name: 'Fusionner' }).click()
  await expect(page.getByRole('status').filter({ hasText: /Fusion n° \d+ faite/ }).first()).toBeVisible()
  expect((await appel('patch', `/cans/${a}/nb`, membre, { delta: 1 })).status()).toBe(200)
  const recente = page.locator('tbody tr').first()
  page.once('dialog', (d) => d.accept())
  await recente.getByRole('button', { name: 'Annuler' }).click()
  await expect(recente.getByRole('alert')).toContainText('annulation impossible sans perte')
  await expect(recente.getByText('Faite')).toBeVisible()
  await sansDebordement(page)
  await capture(page, 'sm037-fusion-annulation-refusee')
})

test('message et accueil : onglet Message du Dashboard lisible, sans débordement', async ({ page }) => {
  await administration(page)
  await onglet(page, 'Message')
  await expect(page.getByLabel('Message à tous les membres')).toBeVisible()
  await expect(page.getByRole('switch')).toBeVisible()
  await page.getByLabel('Message à tous les membres').fill('x'.repeat(1000))
  await expect(page.getByText('1000 / 1000')).toBeVisible()
  await sansDebordement(page)
  await capture(page, 'sm038-message')
  await onglet(page, 'Membres')
  await expect(page.getByRole('button', { name: 'Actualiser' })).toBeVisible()
  await capture(page, 'sm038-membres')
})
