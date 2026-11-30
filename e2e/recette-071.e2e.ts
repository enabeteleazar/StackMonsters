// Recette 0.7.1 (SM-020) : scénarios ciblés N1 à N7 et interactions, sur mobile (Pixel 7) et ordinateur (1366×768).
// Fichier de campagne : ne modifie pas l'application. Lancement : SM_E2E_ORDINATEUR=1 pnpm exec playwright test
// (une seule config depuis la 0.7.3). Les captures sont préfixées par le nom du profil (mobile-pixel7, desktop-1024…).
import { expect, request as requete, test, type APIRequestContext, type Browser, type Page } from '@playwright/test'
import { mkdirSync, readFileSync } from 'node:fs'

const JOURNAL_API = 'e2e-results/api.log'
const API = 'http://127.0.0.1:8055'
const PWA = 'http://127.0.0.1:5274'
const PROPRIETAIRE = 'proprietaire-e2e@example.com'
const PREUVES = process.env.RECETTE_PREUVES ?? 'e2e-results/recette-preuves'
mkdirSync(PREUVES, { recursive: true })

let compteur = 0
const unique = () => `${Date.now()}${++compteur}`
const email = () => `r071-${unique()}@example.com`
function avecCle(corps: string): string {
  const total = [...corps].reverse().reduce((s, c, i) => s + Number(c) * (i % 2 === 0 ? 3 : 1), 0)
  return `${corps}${(10 - (total % 10)) % 10}`
}
const ean13 = () => avecCle(`20${unique().slice(-10).padStart(10, '0')}`)
const PNG_1PX =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg=='

const codes = (adresse: string) =>
  [...readFileSync(JOURNAL_API, 'utf8').matchAll(new RegExp(`code de connexion pour ${adresse} : (\\d{6})`, 'g'))].map((m) => m[1])
const nav = (page: Page, nom: string) => page.locator('nav.nav-bas').getByRole('button', { name: nom })
const capture = (page: Page, nom: string) =>
  page.screenshot({ path: `${PREUVES}/${test.info().project.name}-${nom}.png`, fullPage: true })

/** Pas de défilement horizontal (mise en page mobile-first). */
async function sansDebordement(page: Page) {
  const { large, vue } = await page.evaluate(() => ({ large: document.documentElement.scrollWidth, vue: window.innerWidth }))
  expect(large, 'défilement horizontal').toBeLessThanOrEqual(vue)
}

// --- API directe (préparation rapide des données ; les parcours vérifiés passent par l'interface) ---
let api: APIRequestContext
test.beforeAll(async () => {
  api = await requete.newContext({ baseURL: API })
})
test.afterAll(async () => api.dispose())

// Préparation par l'API : une adresse IP de documentation par compte (X-Real-IP). La limite de 60 vérifications de code
// par heure et par IP est aussi relevée par SM_VERIFICATIONS_MAX_IP dans la config (tout vient de 127.0.0.1).
let ip = 0
async function jetonPour(adresse: string): Promise<string> {
  const avant = codes(adresse).length
  const entetes = { 'X-Real-IP': `198.51.100.${(ip++ % 250) + 1}` }
  expect((await api.post('/auth/demande', { data: { email: adresse }, headers: entetes })).status()).toBe(200)
  await expect.poll(() => codes(adresse).length).toBeGreaterThan(avant)
  const r = await api.post('/auth/verification', { data: { email: adresse, code: codes(adresse).at(-1) }, headers: entetes })
  expect(r.status()).toBe(200)
  return (await r.json()).token
}
const h = (jeton: string) => ({ Authorization: `Bearer ${jeton}` })
async function appel(methode: 'get' | 'post' | 'put' | 'delete' | 'patch', url: string, jeton: string, data?: unknown) {
  const r = await api[methode](url, { headers: h(jeton), data })
  return r
}
const canette = (ean: string, nom: string, nb = 1, extra: object = {}) => ({
  ean, nom, nb, ajout: '2026-01-01T00:00:00.000Z', ...extra,
})

/** Conversation ouverte : A possède la canette en 2 exemplaires, B la cherche, les deux ont dit « Échange ». */
async function conversationOuverte(nom: string) {
  const ean = ean13()
  const [a, b] = [email(), email()]
  const [ja, jb] = [await jetonPour(a), await jetonPour(b)]
  expect((await appel('put', '/cans', ja, canette(ean, nom, 2))).status()).toBe(200)
  expect((await appel('post', `/wiki/${ean}/recherche`, jb)).status()).toBe(200)
  const n = (await (await appel('get', '/echanges', jb)).json()).notifications[0]
  await appel('post', `/echanges/${n.id}/accepter`, jb)
  expect((await appel('post', `/echanges/${n.id}/accepter`, ja)).status()).toBe(200)
  return { ean, a, b, ja, jb, eid: n.id as number }
}

/** Ouvre l'appli déjà connectée avec ce jeton (comme après une connexion), invitations refermées. */
async function ouvrir(browser: Browser, jeton: string, base?: string) {
  const ctx = await browser.newContext(base ? { baseURL: base } : {})
  const page = await ctx.newPage()
  await page.goto('/')
  await page.evaluate((j) => localStorage.setItem('canstack-jeton', j), jeton)
  await page.goto('/')
  return page
}
async function fermerInvitation(page: Page) {
  const invitation = page.getByRole('dialog', { name: /Installe StackMonsters/ })
  await invitation.waitFor({ timeout: 1500 }).catch(() => {})
  if (await invitation.isVisible()) await invitation.getByRole('button', { name: /Compris|Plus tard/ }).click()
}
async function saisirCodeDeConnexion(page: Page, adresse: string) {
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

async function accueil(jetonProprio: string, corps: { titre: string; texte: string; actif: boolean }) {
  expect((await appel('put', '/admin/accueil', jetonProprio, corps)).status()).toBe(200)
}

// ------------------------------------------------------------------------------------------------ N7

test('N7 : texte HTML du message d’accueil affiché tel quel, popup lisible sans débordement', async ({ page }) => {
  const jp = await jetonPour(PROPRIETAIRE)
  const html = '<img src=x onerror="window.__xss=1"><b>gras</b> ' + 'très long texte '.repeat(55)
  try {
    await accueil(jp, { titre: 'Bienvenue <script>', texte: html.slice(0, 1000), actif: true })
    await saisirCodeDeConnexion(page, email())
    const popup = page.getByRole('dialog', { name: 'Bienvenue <script>' })
    await expect(popup).toBeVisible()
    await expect(popup.locator('img, b, script')).toHaveCount(0)
    await expect(popup).toContainText('<img src=x onerror=')
    expect(await page.evaluate(() => (window as unknown as { __xss?: number }).__xss)).toBeUndefined()
    await sansDebordement(page)
    await expect(popup.getByRole('button', { name: 'OK' })).toBeInViewport()
    await capture(page, 'n7-accueil-html-long')
  } finally {
    await accueil(jp, { titre: '', texte: '', actif: false })
  }
})

// B2 (SM-023) : petit écran 320×568. La popup tient dans la hauteur visible, son corps défile, OK reste visible en bas.
function texteDuMessageDAccueil(): { titre: string; texte: string } {
  const blocs = [...readFileSync('docs/message-accueil.md', 'utf8').matchAll(/```\n([\s\S]*?)\n```/g)].map((m) => m[1])
  expect(blocs.length, 'docs/message-accueil.md : titre et texte attendus').toBe(2)
  return { titre: blocs[0], texte: blocs[1] }
}
async function popupDansLEcran(page: Page, popup: ReturnType<Page['getByRole']>) {
  const vue = page.viewportSize()!
  const cadre = (await popup.boundingBox())!
  expect(cadre.y, 'haut de la popup hors écran').toBeGreaterThanOrEqual(0)
  expect(cadre.y + cadre.height, 'bas de la popup hors écran').toBeLessThanOrEqual(vue.height + 0.5)
  const ok = popup.getByRole('button', { name: 'OK' })
  await expect(ok).toBeInViewport({ ratio: 1 })
  // Le bouton OK est réellement atteignable : c'est lui, pas un autre élément, qui est sous le doigt.
  const b = (await ok.boundingBox())!
  const dessus = await page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.closest('button')?.textContent, [
    b.x + b.width / 2, b.y + b.height / 2,
  ])
  expect(dessus).toBe('OK')
}

test('B2 : message d’accueil réel à 320×568, popup dans l’écran, corps défilant, OK atteignable, « vu » envoyé une fois', async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 568 })
  const jp = await jetonPour(PROPRIETAIRE)
  const message = texteDuMessageDAccueil()
  const vus: string[] = []
  page.on('request', (r) => {
    if (r.method() === 'POST' && r.url().endsWith('/accueil/vu')) vus.push(r.url())
  })
  try {
    await accueil(jp, { ...message, actif: true })
    await saisirCodeDeConnexion(page, email())
    const popup = page.getByRole('dialog', { name: message.titre })
    await expect(popup).toBeVisible()
    await popupDansLEcran(page, popup)
    await sansDebordement(page)
    // Pas de bouton de notification dans l'accueil (m4).
    await expect(popup.getByRole('button', { name: /notification/i })).toHaveCount(0)
    // Le texte entier est présent et lisible en faisant défiler le corps jusqu'à la dernière ligne.
    const corps = popup.locator('.annonce-corps')
    expect(await corps.innerText()).toContain(message.texte.split('\n').at(-1)!)
    await capture(page, 'b2-accueil-320x568-haut')
    await corps.evaluate((e) => e.scrollTo(0, e.scrollHeight))
    await expect(popup.getByText('L’équipe StackMonsters', { exact: false }).or(popup.getByText("L'équipe StackMonsters"))).toBeInViewport()
    await popupDansLEcran(page, popup)
    await page.screenshot({ path: `${PREUVES}/${test.info().project.name}-b2-accueil-320x568-bas.png` })
    const ok = popup.getByRole('button', { name: 'OK' })
    await ok.dblclick()
    await expect(popup).toHaveCount(0)
    await page.waitForTimeout(800)
    expect(vus.length, '/accueil/vu envoyé une seule fois').toBe(1)
    // Déjà vu : jamais remontré au rechargement.
    await page.reload()
    await expect(nav(page, 'Réglages')).toBeVisible()
    await page.waitForTimeout(1200)
    await expect(page.getByRole('dialog', { name: message.titre })).toHaveCount(0)
  } finally {
    await accueil(jp, { titre: '', texte: '', actif: false })
  }
})

test('B2 : message à tous de 1000 caractères à 320×568 : même popup, OK atteignable, « vue » envoyée une fois', async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 568 })
  const jp = await jetonPour(PROPRIETAIRE)
  const ja = await jetonPour(email()) // compte créé avant le message : il le verra
  const titre = `Info ${unique()}`
  const texte = ('Ligne de message à tous assez longue pour déborder. \n').repeat(30).slice(0, 1000)
  expect((await appel('post', '/admin/annonces', jp, { titre, texte })).status()).toBe(201)
  const vues: string[] = []
  page.on('request', (r) => {
    if (r.method() === 'POST' && /\/annonce\/\d+\/vue$/.test(r.url())) vues.push(r.url())
  })
  await page.goto('/')
  await page.evaluate((j) => localStorage.setItem('canstack-jeton', j), ja)
  await page.goto('/')
  const popup = page.getByRole('dialog', { name: titre })
  await expect(popup).toBeVisible()
  await popupDansLEcran(page, popup)
  await sansDebordement(page)
  await capture(page, 'b2-message-a-tous-320x568')
  await popup.getByRole('button', { name: 'OK' }).dblclick()
  await expect(popup).toHaveCount(0)
  await page.waitForTimeout(800)
  expect(vues.length, 'annonce/vue envoyée une seule fois').toBe(1)
})

test('N3 × N7 : accueil jamais montré sur l’écran de suppression, montré après annulation s’il n’a pas été vu', async ({ page }) => {
  const jp = await jetonPour(PROPRIETAIRE)
  const adresse = email()
  try {
    await accueil(jp, { titre: 'Bienvenue recette', texte: 'Scanne ta première canette.', actif: true })
    const ja = await jetonPour(adresse) // compte créé, accueil jamais vu
    expect((await api.delete('/auth/compte', { headers: h(ja), data: { confirmation: adresse } })).status()).toBe(200)
    await saisirCodeDeConnexion(page, adresse)
    await expect(page.getByRole('heading', { name: /Ton compte sera supprimé le/ })).toBeVisible()
    await page.waitForTimeout(1500)
    await expect(page.getByRole('dialog', { name: 'Bienvenue recette' })).toHaveCount(0)
    await sansDebordement(page)
    await capture(page, 'n3-ecran-suppression-programmee')
    await page.getByRole('button', { name: 'Annuler la suppression' }).click()
    await expect(page.getByRole('dialog', { name: 'Bienvenue recette' })).toBeVisible()
    await expect(nav(page, 'Réglages')).toBeVisible()
  } finally {
    await accueil(jp, { titre: '', texte: '', actif: false })
  }
})

// ------------------------------------------------------------------------------------------------ N3

test('N3 × échanges : la suppression fait disparaître la conversation chez l’autre ; l’annulation ne la rouvre pas', async ({
  browser,
}) => {
  const nom = `Grâce ${unique()}`
  const { a, ja, jb, eid } = await conversationOuverte(nom)
  await appel('post', `/echanges/${eid}/messages`, jb, { texte: 'On se voit samedi ?' })
  const pageB = await ouvrir(browser, jb)
  await fermerInvitation(pageB)
  await pageB.getByRole('button', { name: /^Échanges/ }).click()
  await pageB.getByRole('tab', { name: /Messagerie/ }).click()
  await expect(pageB.getByRole('button', { name: new RegExp(nom) })).toBeVisible()

  // A supprime son compte depuis l'interface (Réglages).
  const pageA = await ouvrir(browser, ja)
  await fermerInvitation(pageA)
  await nav(pageA, 'Réglages').click()
  await pageA.getByRole('button', { name: 'Supprimer mon compte' }).click()
  await sansDebordement(pageA)
  await capture(pageA, 'n3-panneau-suppression')
  await pageA.getByLabel(/Pour confirmer/).fill(a)
  await pageA.getByRole('button', { name: 'Supprimer dans 30 jours' }).click()
  await expect(pageA.getByRole('button', { name: 'C’est parti' })).toBeVisible()

  await pageB.reload()
  await fermerInvitation(pageB)
  await pageB.getByRole('button', { name: /^Échanges/ }).click()
  await pageB.getByRole('tab', { name: /Messagerie/ }).click()
  await expect(pageB.getByRole('button', { name: new RegExp(nom) })).toHaveCount(0)
  await capture(pageB, 'n3-conversation-disparue-chez-b')

  // A revient et annule : la conversation reste annulée (comportement documenté), rien n'est transféré.
  const ja2 = await jetonPour(a)
  expect((await appel('post', '/auth/annuler-suppression', ja2)).status()).toBe(200)
  await pageB.reload()
  await fermerInvitation(pageB)
  await pageB.getByRole('button', { name: /^Échanges/ }).click()
  await pageB.getByRole('tab', { name: /Messagerie/ }).click()
  await expect(pageB.getByRole('button', { name: new RegExp(nom) })).toHaveCount(0)
  const listeA = await (await appel('get', '/cans', ja2)).json()
  expect(listeA.find((x: { nom: string }) => x.nom === nom)?.nb).toBe(2)
})

test('N3 × N1 : après la demande de suppression, rien de la collection hors ligne (appli PWA)', async ({ browser }) => {
  const adresse = email()
  const nom = `Hors ligne ${unique()}`
  const ja = await jetonPour(adresse)
  await appel('put', '/cans', ja, canette(ean13(), nom))
  const page = await ouvrir(browser, ja, PWA)
  const consentement = page.getByRole('complementary', { name: /Consentement/ })
  if (await consentement.isVisible().catch(() => false)) await consentement.getByRole('button', { name: 'Refuser' }).click()
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined))
  if (!(await page.evaluate(() => !!navigator.serviceWorker.controller))) await page.reload()
  await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true)
  const liste = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/cans' && r.ok())
  await page.reload()
  await liste
  await fermerInvitation(page)
  await nav(page, 'Réglages').click()
  await page.getByRole('button', { name: 'Supprimer mon compte' }).click()
  await page.getByLabel(/Pour confirmer/).fill(adresse)
  await page.getByRole('button', { name: 'Supprimer dans 30 jours' }).click()
  await expect(page.getByRole('button', { name: 'C’est parti' })).toBeVisible()
  await page.context().setOffline(true)
  await page.reload()
  await expect(nav(page, 'Collection')).toHaveCount(0)
  await expect(page.getByText(nom)).toHaveCount(0)
  expect(await page.evaluate(async () => (await caches.has('sm-prive')) ? (await (await caches.open('sm-prive')).keys()).length : 0)).toBe(0)
  await capture(page, 'n3-n1-hors-ligne-apres-suppression')
  await page.context().setOffline(false)
})

// ------------------------------------------------------------------------------------------------ N2

test('N2 : même membre sur deux appareils, deux validations simultanées : un seul transfert, aucun message d’erreur', async ({
  browser,
}) => {
  const nom = `Simultané ${unique()}`
  const { ean, b, ja, jb, eid } = await conversationOuverte(nom)
  expect((await appel('post', `/echanges/${eid}/valider`, ja)).status()).toBe(200)
  const jb2 = await jetonPour(b) // second appareil de B
  const pages = [await ouvrir(browser, jb), await ouvrir(browser, jb2)]
  for (const p of pages) {
    await fermerInvitation(p)
    const popup = p.getByRole('dialog', { name: 'Échanges' })
    if (await popup.isVisible().catch(() => false)) await popup.getByRole('button', { name: /OK|Voir/ }).first().click()
    await p.getByRole('button', { name: /^Échanges/ }).click()
    await p.getByRole('tab', { name: /Messagerie/ }).click()
    await p.getByRole('button', { name: new RegExp(nom) }).click()
    p.once('dialog', (d) => d.accept())
  }
  const erreurs: string[] = []
  for (const p of pages) p.on('response', (r) => { if (r.url().includes('/valider') && r.status() >= 400) erreurs.push(`${r.status()}`) })
  await Promise.all(pages.map((p) => p.getByRole('button', { name: 'Valider l’échange' }).click()))
  for (const p of pages) await expect(p.getByText('Échange validé : collections mises à jour.')).toBeVisible({ timeout: 10_000 })
  await capture(pages[1], 'n2-double-validation')
  expect(erreurs).toEqual([])
  const nbB = (await (await appel('get', `/cans/${ean}`, jb)).json()).nb
  const nbA = (await (await appel('get', `/cans/${ean}`, ja)).json()).nb
  expect([nbA, nbB]).toEqual([1, 1])
})

// ------------------------------------------------------------------------------------------------ N4 / N5

test('N4 × N5 : fiche refusée, conversation ouverte et collection : vignette par défaut, jamais d’image cassée', async ({
  browser,
}) => {
  const nom = `Refusée ${unique()}`
  const { ean, ja, jb, eid } = await conversationOuverte(nom)
  const jp = await jetonPour(PROPRIETAIRE)
  expect((await appel('put', `/wiki/${ean}/photo`, jp, { photo: PNG_1PX })).status()).toBe(200)
  expect((await appel('post', `/wiki/${ean}/moderation`, jp, { decision: 'refusee', motif: 'Photo' })).status()).toBe(200)
  await appel('post', `/echanges/${eid}/valider`, ja)
  expect((await (await appel('post', `/echanges/${eid}/valider`, jb)).json()).statut).toBe('terminee')

  const pageB = await ouvrir(browser, jb)
  const photos: number[] = []
  pageB.on('response', (r) => { if (/\/photo(\?|$)/.test(new URL(r.url()).pathname + '?')) photos.push(r.status()) })
  await fermerInvitation(pageB)
  await nav(pageB, 'Collection').click()
  const carte = pageB.getByRole('button', { name: nom })
  await expect(carte).toBeVisible()
  await pageB.waitForTimeout(800)
  const cassees = await pageB.evaluate(() => [...document.images].filter((i) => i.complete && i.naturalWidth === 0).length)
  expect(cassees).toBe(0)
  await capture(pageB, 'n5-collection-fiche-refusee')
  await nav(pageB, 'Accueil').click()
  await pageB.getByRole('button', { name: /^Échanges/ }).click()
  await pageB.getByRole('tab', { name: /Messagerie/ }).click()
  await expect(pageB.getByRole('button', { name: new RegExp(nom) })).toBeVisible()
  await pageB.getByRole('button', { name: new RegExp(nom) }).click()
  await pageB.waitForTimeout(500)
  expect(await pageB.evaluate(() => [...document.images].filter((i) => i.complete && i.naturalWidth === 0).length)).toBe(0)
  await capture(pageB, 'n5-conversation-fiche-refusee')
  expect(photos.filter((s) => s >= 400)).toEqual([])
  // Le Wiki du membre ne montre plus la fiche.
  await pageB.getByRole('button', { name: 'Retour aux échanges' }).click()
  await nav(pageB, 'Wiki').click()
  await pageB.getByLabel('Chercher dans le Wiki').fill(nom)
  await expect(pageB.locator('.wiki-carte').filter({ hasText: nom })).toHaveCount(0)
})

test('N4 : mention « En cours de vérification » lisible et sans débordement', async ({ browser }) => {
  const nom = `Vérif ${unique()} avec un nom de canette particulièrement long pour tester l’affichage`
  const ja = await jetonPour(email())
  expect((await appel('post', '/wiki/propositions', ja, { nom, ean: ean13(), confirmer_doublon: true })).status()).toBe(201)
  const page = await ouvrir(browser, await jetonPour(email()))
  await fermerInvitation(page)
  await nav(page, 'Wiki').click()
  await page.getByLabel('Chercher dans le Wiki').fill(nom.slice(0, 20))
  // Attendre la liste filtrée : un clic pendant le remplacement de la liste (recherche différée) se perd.
  await expect(page.getByText('1 résultat')).toBeVisible()
  const carte = page.locator('.wiki-carte').filter({ hasText: nom.slice(0, 20) })
  await expect(carte.getByText('En cours de vérification')).toBeVisible()
  await sansDebordement(page)
  // c6 : à 320 px de large, pastille en 9 px au moins, contenue dans la vignette de la carte.
  await page.setViewportSize({ width: 320, height: 568 })
  const pastille = carte.locator('.badge-moderation.verification')
  expect(await pastille.evaluate((e) => parseFloat(getComputedStyle(e).fontSize))).toBeGreaterThanOrEqual(9)
  const [bp, bc] = [(await pastille.boundingBox())!, (await carte.boundingBox())!]
  expect(bp.x).toBeGreaterThanOrEqual(bc.x)
  expect(bp.x + bp.width).toBeLessThanOrEqual(bc.x + bc.width + 0.5)
  expect(await pastille.evaluate((e) => e.scrollWidth <= e.clientWidth + 1), 'texte de la pastille rogné').toBe(true)
  await sansDebordement(page)
  await capture(page, 'c6-pastille-320')
  await carte.click()
  await expect(page.getByRole('status').filter({ hasText: 'En cours de vérification' })).toBeInViewport()
  await sansDebordement(page)
  await capture(page, 'n4-fiche-en-verification')
})

// ------------------------------------------------------------------------------------------------ N6 / N7 (Administration)

test('N6 × N7 : onglet Message et bouton de notification de test, Administration sans débordement', async ({ browser }) => {
  const page = await ouvrir(browser, await jetonPour(PROPRIETAIRE))
  await fermerInvitation(page)
  await nav(page, 'Réglages').click()
  await page.getByRole('button', { name: 'Administration' }).click()
  await page.getByRole('tab', { name: 'Message' }).click()
  await expect(page.getByRole('switch')).toBeVisible()
  await sansDebordement(page)
  await capture(page, 'n7-admin-onglet-message')
  await expect(page.getByRole('button', { name: /notification de test/i })).toBeVisible()
  // Un membre : aucune Administration.
  const membre = await ouvrir(browser, await jetonPour(email()))
  await fermerInvitation(membre)
  await nav(membre, 'Réglages').click()
  await expect(membre.getByRole('button', { name: 'Administration' })).toHaveCount(0)
})
