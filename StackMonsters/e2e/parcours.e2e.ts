import { devices, expect, test, type Browser, type Page } from '@playwright/test'
import {
  administration, avecCle, capture, codes, DASHBOARD, ean13, fermerInvitation, nav, onglet, PROPRIETAIRE, PWA,
  saisirCodeDeConnexion, unique,
} from './aides'

const email = () => `e2e-${unique()}@example.com`
const codeReel = () => avecCle(`3${unique().slice(-11).padStart(11, '0')}`) // hors préfixe interne 20
const upcA = () => avecCle(`2${unique().slice(-10).padStart(10, '0')}`)

async function connecter(page: Page, adresse: string) {
  await saisirCodeDeConnexion(page, adresse)
  await expect(nav(page, 'Réglages')).toBeVisible()
  await fermerInvitation(page)
}

async function saisirCode(page: Page, code: string) {
  await nav(page, 'Accueil').click()
  await page.getByRole('button', { name: 'Scan canette' }).click()
  await page.getByLabel('Code saisi à la main').fill(code)
  await page.getByRole('button', { name: 'OK', exact: true }).click()
}

/** Code inconnu : écran « pionnier », création rapide, puis choix de l'état. */
async function ajouterParCode(page: Page, code: string, nom: string) {
  await saisirCode(page, code)
  await page.getByRole('button', { name: 'Ajouter au Wiki' }).click()
  await page.fill('#s-nom', nom)
  await page.getByRole('button', { name: 'Ajouter', exact: true }).click()
  await page.getByRole('button', { name: 'Pleine', exact: true }).click()
  await expect(page.getByText('Ajoutée à ta collection · Pleine')).toBeVisible()
}

/** Carte de décision du scan (SM-035) : rien n'est écrit tant qu'aucun « Ajouter… » n'est appuyé. */
const carteScan = (page: Page) => page.getByRole('dialog', { name: 'Résultat du scan' }).locator('.carte-scan-verticale')

/** Fiche du Wiki proposée sous le champ du nom (SM-041 : liste d'autocomplétion, sans titre). */
const suggestion = (page: Page, nom: string) =>
  page.getByRole('listbox', { name: 'Fiches du Wiki correspondantes' }).getByRole('option', { name: nom })

/** Canette déjà possédée : la carte l'indique sans rien ajouter, « Ajouter quand même » compte un exemplaire. */
async function ajouterUnExemplaire(page: Page, code: string, nom: string | RegExp, total: number) {
  await saisirCode(page, code)
  const avant = total - 1
  await expect(carteScan(page).getByText('Déjà dans ta collection')).toBeVisible()
  await expect(carteScan(page).getByText(`${avant} exemplaire${avant > 1 ? 's' : ''}`, { exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Ajouter quand même' }).click()
  await expect(
    page.getByText(typeof nom === 'string' ? `Exemplaire ajouté · ${nom} × ${total}` : new RegExp(`^Exemplaire ajouté · .* × ${total}$`)),
  ).toBeVisible()
  await expect(page.getByRole('dialog', { name: 'Résultat du scan' })).toHaveCount(0)
}

/** Quantité enregistrée côté serveur pour le compte de cette page (0 : absente de sa collection). */
async function nbEnBase(page: Page, ean: string) {
  const jeton = await page.evaluate(() => localStorage.getItem('canstack-jeton') ?? '')
  const r = await page.request.get(`/api/cans/${ean}`, { headers: { Authorization: `Bearer ${jeton}` } })
  if (r.status() === 404) return 0
  expect(r.ok()).toBe(true)
  return ((await r.json()) as { nb: number }).nb
}

/** Requêtes d'écriture de la page sur la collection (méthode, chemin et paramètres). */
function ecritures(page: Page) {
  const liste: string[] = []
  page.on('request', (r) => {
    const u = new URL(r.url())
    if (u.pathname.startsWith('/api/cans') && r.method() !== 'GET') liste.push(`${r.method()} ${u.pathname}${u.search}`)
  })
  return liste
}

async function nouvellePage(browser: Browser) {
  return (await browser.newContext()).newPage()
}

/** Saisit une recherche dans le Wiki et attend la réponse du serveur pour cette saisie. */
async function rechercherDansLeWiki(page: Page, texte: string) {
  const reponse = page.waitForResponse(
    (r) => new URL(r.url()).pathname.endsWith('/wiki/recherche') && new URL(r.url()).searchParams.get('q') === texte,
  )
  await page.getByLabel('Chercher dans le Wiki').fill(texte)
  await reponse
}

test('wiki : une réponse de recherche en retard n’efface pas « Je la cherche » (K-04)', async ({ page, browser }) => {
  const marque = unique()
  const nom = `Retard ${marque}`
  await connecter(page, email()) // la canette existe dans le Wiki, chez un autre membre
  await ajouterParCode(page, ean13(), nom)

  const autre = await nouvellePage(browser)
  await connecter(autre, email())
  await nav(autre, 'Wiki').click()
  await rechercherDansLeWiki(autre, nom)

  // Recherche suivante (qui trouve toujours la canette) : sa réponse est calculée maintenant par le serveur, donc
  // avant « Je la cherche », mais rendue au navigateur seulement après. C'est le cas d'un réseau lent.
  let calculee!: () => void
  const reponseCalculee = new Promise<void>((r) => (calculee = r))
  let relacher!: () => void
  const relache = new Promise<void>((r) => (relacher = r))
  await autre.route(
    (u) => u.pathname.endsWith('/wiki/recherche') && u.searchParams.get('q') === marque,
    async (route) => {
      const reponse = await route.fetch()
      calculee()
      await relache
      await route.fulfill({ response: reponse })
    },
  )
  const tardive = autre.waitForResponse((r) => new URL(r.url()).searchParams.get('q') === marque)
  await autre.getByLabel('Chercher dans le Wiki').fill(marque)
  await reponseCalculee

  await autre.locator('.wiki-grille').getByText(nom).click()
  await autre.getByRole('button', { name: 'Je la cherche' }).click()
  await expect(autre.getByRole('button', { name: 'Je ne la cherche plus' })).toBeVisible()

  relacher()
  await tardive
  // Le navigateur a reçu la réponse ; on laisse à l'appli le temps de la lire et de l'afficher.
  await autre.waitForTimeout(500)
  await expect(autre.getByRole('button', { name: 'Je ne la cherche plus' })).toBeVisible()
  await expect(autre.getByRole('button', { name: 'Je la cherche', exact: true })).toHaveCount(0)
})

test('un code UPC-A est enregistré sur 13 chiffres et survit au rechargement', async ({ page }) => {
  const code = upcA()
  const nom = `Canette ${unique()}`
  await connecter(page, email())
  await ajouterParCode(page, code, nom)
  await page.reload()
  await nav(page, 'Collection').click()
  await page.getByText(nom).click()
  await expect(page.locator('.ean')).toHaveText(`0${code}`)
})

test('une collection reste privée, ses champs descriptifs alimentent le Wiki', async ({ page, browser }) => {
  const nom = `Partagée ${unique()}`
  await connecter(page, email())
  await ajouterParCode(page, ean13(), nom)

  const autre = await nouvellePage(browser)
  await connecter(autre, email())
  await nav(autre, 'Collection').click()
  await expect(autre.getByText(nom)).toHaveCount(0)
  await nav(autre, 'Wiki').click()
  await expect(autre.getByText(nom)).toBeVisible()
})

test('une canette sans code-barres reçoit un code tiré de son nom et rejoint le Wiki', async ({ page }) => {
  const nom = `Perso ${unique()}`
  await connecter(page, email())
  await page.getByRole('button', { name: 'Ajouter sans code-barres' }).click()
  await page.waitForSelector('#f-nom')
  await expect(page.locator('#f-categorie')).toHaveCount(1)
  await page.fill('#f-nom', nom)
  await page.getByRole('button', { name: 'Ajouter à la collection' }).click()
  await expect(page.getByText('Fiche enregistrée')).toBeVisible()

  await nav(page, 'Wiki').click()
  await expect(page.locator('.wiki-tete .collec-compte')).toContainText('canettes')
  await expect(page.getByText(nom).first()).toBeVisible()

  await nav(page, 'Collection').click()
  await page.getByText(nom).click()
  await page.getByRole('button', { name: 'Modifier la fiche' }).click()
  // Le nom vient désormais du Wiki : il ne se modifie plus depuis la collection.
  await expect(page.locator('#f-nom')).toBeDisabled()
  await page.selectOption('#f-volume', '500') // volume pris dans la liste des formats (en ml)
  await page.getByRole('button', { name: 'Enregistrer', exact: true }).click()
  await expect(page.getByText('Fiche enregistrée')).toBeVisible()
  await page.getByRole('button', { name: nom }).click()
  await expect(page.locator('.fiche-infos div', { hasText: 'Volume' })).toContainText('500 ml')
  await expect(page.locator('.verdict.fiche-wiki .fiche-saveur')).toBeVisible() // même design que le Wiki
})

test('le propriétaire ajoute puis retire la photo d’une fiche du Wiki', async ({ page }) => {
  const nom = `Photo ${unique()}`
  page.on('dialog', (d) => d.accept())
  await connecter(page, PROPRIETAIRE)
  await ajouterParCode(page, ean13(), nom)
  await nav(page, 'Wiki').click()
  await page.getByText(nom).click()
  await expect(page.locator('.bandeau-info .ean')).toBeVisible() // le propriétaire voit les codes-barres
  // Fiche du Wiki : la saveur seule, puis un bloc unique pour les autres informations ; photo étirable.
  await expect(page.locator('.fiche-wiki .fiche-saveur')).toBeVisible()
  await expect(page.locator('.fiche-wiki .fiche-infos dt')).toHaveText(['Catégorie', 'Pays', 'Volume', 'Variante', 'Status'])
  await expect(page.locator('.fiche-wiki .photo-etirable')).toBeVisible()
  await page.setInputFiles('input[aria-label="Choisir la photo de la fiche"]', 'public/icon-192.png')
  await expect(page.locator('.photo-hero img')).toBeVisible()
  await page.getByRole('button', { name: 'Retirer la photo' }).click()
  await expect(page.getByRole('button', { name: 'Ajouter une photo' })).toBeVisible()
  await expect(page.locator('.photo-hero img')).toHaveCount(0)
})

test('une fiche encore dans une collection se masque du Wiki au lieu d’être supprimée', async ({ page, browser }) => {
  const nom = `Masquee ${unique()}`
  const membre = await nouvellePage(browser)
  await connecter(membre, email())
  await ajouterParCode(membre, ean13(), nom)
  await nav(membre, 'Wiki').click()
  await membre.getByRole('button', { name: 'Filtres' }).click()
  await expect(membre.getByRole('radio', { name: 'Toutes' }).first()).toBeVisible()
  await expect(membre.getByRole('radio', { name: 'Sans catégorie' })).toHaveCount(0) // filtre du propriétaire
  await membre.keyboard.press('Escape')
  // « Proposer une canette » : bouton rond flottant.
  await membre.getByRole('button', { name: 'Proposer une canette' }).click()
  await expect(membre.locator('#p-nom')).toBeVisible()
  await membre.getByRole('button', { name: 'Fermer' }).first().click()

  page.on('dialog', (d) => d.accept())
  await connecter(page, PROPRIETAIRE)
  await nav(page, 'Wiki').click()
  // Filtres dans un panneau : « Sans catégorie » devient une pastille retirable sous la recherche.
  await page.getByRole('button', { name: 'Filtres' }).click()
  await page.getByRole('radio', { name: 'Sans catégorie' }).click()
  await page.getByRole('button', { name: /^Voir/ }).click()
  await page.getByRole('button', { name: 'Retirer le filtre Sans catégorie' }).click()
  await expect(page.getByRole('button', { name: 'Filtres' })).toBeVisible()
  await page.getByLabel('Chercher dans le Wiki').fill(nom)
  await page.getByText(nom).click()
  await page.getByRole('button', { name: 'Supprimer la fiche du Wiki' }).click()
  await expect(page.getByText('Suppression impossible')).toBeVisible()
  await page.getByRole('button', { name: 'Masquer du Wiki' }).click()
  await expect(page.getByText('Fiche refusée ou masquée')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Masquer du Wiki' })).toHaveCount(0)

  await membre.reload()
  await nav(membre, 'Wiki').click()
  await membre.getByLabel('Chercher dans le Wiki').fill(nom)
  await expect(membre.locator('.wiki-grille').getByText(nom)).toHaveCount(0)
  await nav(membre, 'Collection').click()
  await expect(membre.getByText(nom)).toBeVisible() // gardée dans sa collection
})

test('vider sa collection : réservé au propriétaire, garde le compte et le Wiki', async ({ page, browser }) => {
  const membre = await nouvellePage(browser)
  await connecter(membre, email())
  await nav(membre, 'Réglages').click()
  await expect(membre.getByRole('switch', { name: /Partage des doubles/ })).toBeVisible()
  await expect(membre.getByRole('button', { name: /Vider ma collection|Collection déjà vide/ })).toHaveCount(0)

  const nom = `A vider ${unique()}`
  await connecter(page, PROPRIETAIRE)
  await ajouterParCode(page, ean13(), nom)
  await nav(page, 'Réglages').click()
  await page.getByRole('button', { name: 'Vider ma collection' }).click()
  await expect(page.getByText(/(La canette|Les \d+ canettes) de ta collection (sera|seront) retirée/)).toBeVisible()
  await page.getByRole('button', { name: 'Annuler' }).click()
  await nav(page, 'Collection').click()
  await expect(page.getByText(nom)).toBeVisible() // annulé : rien n'a bougé

  await nav(page, 'Réglages').click()
  await page.getByRole('button', { name: 'Vider ma collection' }).click()
  await page.getByRole('button', { name: 'Vider', exact: true }).click()
  await expect(page.getByText('Collection vidée')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Collection déjà vide' })).toBeDisabled()
  await nav(page, 'Collection').click()
  await expect(page.getByText(nom)).toHaveCount(0)
  await nav(page, 'Wiki').click()
  await page.getByLabel('Chercher dans le Wiki').fill(nom)
  await expect(page.locator('.wiki-grille').getByText(nom)).toBeVisible() // la fiche du Wiki reste
})

test('la suppression du compte exige l’adresse, se programme à 30 jours et s’annule en se reconnectant', async ({
  page,
  browser,
}) => {
  const adresse = email()
  const nom = `À garder ${unique()}`
  await connecter(page, adresse)
  await ajouterParCode(page, ean13(), nom)
  await nav(page, 'Réglages').click()

  const autre = await nouvellePage(browser)
  await connecter(autre, adresse)

  // Une clé locale liée au compte (popups déjà vues) et une copie hors ligne : elles doivent disparaître avec lui.
  await page.evaluate((a) => localStorage.setItem(`sm-notifs-vues:${a}`, '["n-1-signalee"]'), adresse)
  await page.evaluate(async () => (await caches.open('sm-prive')).put('/api/cans?sm-session=x', new Response('[]')))

  // Annuler ne supprime rien.
  await page.getByRole('button', { name: 'Supprimer mon compte' }).click()
  await expect(page.getByText('ta collection : canettes, quantités, états, notes et photos')).toBeVisible()
  await page.getByRole('button', { name: 'Annuler' }).click()
  await expect(page.getByRole('button', { name: 'Supprimer dans 30 jours' })).toHaveCount(0)

  // Le panneau annonce l'effacement définitif dans 30 jours, avec la date, et l'annulation possible.
  await page.getByRole('button', { name: 'Supprimer mon compte' }).click()
  await expect(page.getByText(/Effacé définitivement le \d{2}\/\d{2}\/\d{4}, dans 30 jours/)).toBeVisible()
  await expect(page.getByText(/Si tu changes d’avis, reconnecte-toi avec ton adresse avant cette date/)).toBeVisible()
  // Le bouton reste inactif tant que l'adresse saisie n'est pas celle du compte.
  const confirmer = page.getByRole('button', { name: 'Supprimer dans 30 jours' })
  await page.getByLabel(/Pour confirmer/).fill('mauvaise@example.com')
  await expect(confirmer).toBeDisabled()
  await page.getByLabel(/Pour confirmer/).fill(adresse.toUpperCase())
  await confirmer.click()
  await expect(page.getByRole('button', { name: 'C’est parti' })).toBeVisible()
  // m2 : confirmation de la demande, avec la date d'effacement, sur l'accueil public.
  await expect(page.getByRole('status')).toHaveText(
    /^Demande enregistrée : ton compte sera supprimé le \d{2}\/\d{2}\/\d{4}\. Reconnecte-toi d’ici là pour annuler\.$/,
  )
  // Rien ne reste du compte sur cet appareil : ni clé locale, ni copie hors ligne.
  expect(await page.evaluate((a) => Object.keys(localStorage).filter((k) => k.toLowerCase().includes(a)), adresse)).toEqual([])
  expect(await page.evaluate(() => caches.has('sm-prive'))).toBe(false)

  await autre.reload() // l'autre appareil perd aussi l'accès
  await expect(autre.getByRole('button', { name: 'C’est parti' })).toBeVisible()
  await expect(autre.getByText(/Demande enregistrée/)).toHaveCount(0)

  // Reconnexion pendant le délai : seul l'écran de la suppression programmée, avec la date.
  await saisirCodeDeConnexion(page, adresse)
  await expect(page.getByRole('heading', { name: /Ton compte sera supprimé le \d{2}\/\d{2}\/\d{4}/ })).toBeVisible()
  await expect(nav(page, 'Réglages')).toHaveCount(0)
  await page.reload() // la session reste sur cet écran
  await expect(page.getByRole('heading', { name: /Ton compte sera supprimé le/ })).toBeVisible()
  expect((await page.getByRole('button', { name: 'Me déconnecter' }).boundingBox())!.height).toBeGreaterThanOrEqual(44) // m7
  await page.getByRole('button', { name: 'Me déconnecter' }).click()
  await expect(page.getByRole('button', { name: 'C’est parti' })).toBeVisible()

  // Nouvelle reconnexion, puis annulation : le compte et sa collection reviennent tels quels.
  await saisirCodeDeConnexion(page, adresse)
  await page.getByRole('button', { name: 'Annuler la suppression' }).click()
  await expect(nav(page, 'Réglages')).toBeVisible()
  await expect(page.getByText('Suppression annulée : ton compte est de nouveau actif')).toBeVisible()
  await fermerInvitation(page)
  await nav(page, 'Collection').click()
  await expect(page.getByText(nom)).toBeVisible()
  await page.reload()
  await expect(nav(page, 'Réglages')).toBeVisible() // plus d'écran de suppression
})

test('déconnexion : cet appareil seulement', async ({ page, browser }) => {
  const adresse = email()
  const autre = await nouvellePage(browser)
  await connecter(page, adresse)
  await connecter(autre, adresse)

  await nav(page, 'Réglages').click()
  await page.getByRole('button', { name: 'Se déconnecter', exact: true }).click()
  await expect(page.getByRole('button', { name: 'C’est parti' })).toBeVisible()
  await autre.reload()
  await expect(nav(autre, 'Réglages')).toBeVisible() // les autres appareils restent connectés
})

test('réglages : le partage des doubles se coupe et se rallume', async ({ page }) => {
  const nom = `Partage ${unique()}`
  await connecter(page, email())
  await ajouterParCode(page, ean13(), nom)
  await nav(page, 'Réglages').click()
  await expect(page.getByRole('button', { name: 'Déconnecter tous les appareils' })).toHaveCount(0)
  const bascule = page.getByRole('switch', { name: /Partage des doubles/ })
  await expect(bascule).toHaveAttribute('aria-checked', 'true')
  await bascule.click()
  await expect(bascule).toHaveAttribute('aria-checked', 'false')
  // Partage coupé : le bloc Échanges disparaît des fiches du Wiki.
  await nav(page, 'Wiki').click()
  await page.getByLabel('Chercher dans le Wiki').fill(nom)
  await page.locator('.wiki-grille').getByText(nom).click()
  await expect(page.locator('.fiche-wiki')).toBeVisible()
  await expect(page.getByRole('region', { name: 'Échanges' })).toHaveCount(0)
  await page.getByRole('button', { name: 'Fermer' }).first().click()
  await page.reload()
  await nav(page, 'Réglages').click()
  await expect(page.getByRole('switch', { name: /Partage des doubles/ })).toHaveAttribute('aria-checked', 'false')
  await page.getByRole('switch', { name: /Partage des doubles/ }).click()
  await expect(page.getByRole('switch', { name: /Partage des doubles/ })).toHaveAttribute('aria-checked', 'true')
})

test('l’invitation à installer l’appli s’affiche une seule fois, après la première connexion', async ({ page, browser }) => {
  const adresse = email()
  const avant = codes(adresse).length
  await page.goto('/')
  await page.getByRole('button', { name: 'C’est parti' }).click()
  await page.fill('#f-email', adresse)
  await page.getByRole('button', { name: 'Recevoir le code' }).click()
  await expect.poll(() => codes(adresse).length).toBeGreaterThan(avant)
  await page.fill('#f-code', codes(adresse).at(-1)!)
  await page.getByRole('button', { name: 'Se connecter' }).click()
  const invitation = page.getByRole('dialog', { name: /Installe StackMonsters/ })
  await expect(invitation).toBeVisible()
  await expect(invitation.getByText('Installer l’application')).toBeVisible() // Android : menu du navigateur
  await invitation.getByRole('button', { name: 'Compris' }).click()
  await expect(invitation).toHaveCount(0)

  await nav(page, 'Réglages').click()
  await page.getByRole('button', { name: 'Se déconnecter', exact: true }).click()
  await connecter(page, adresse) // même appareil : plus d'invitation
  await expect(invitation).toHaveCount(0)

  // iPhone : les gestes de Safari (Partager → Sur l'écran d'accueil).
  const iphone = await (await browser.newContext({ ...devices['iPhone 13'], baseURL: test.info().project.use.baseURL })).newPage()
  const avantIphone = codes(adresse).length
  await iphone.goto('/')
  await iphone.getByRole('button', { name: 'C’est parti' }).click()
  await iphone.fill('#f-email', adresse)
  await iphone.getByRole('button', { name: 'Recevoir le code' }).click()
  await expect.poll(() => codes(adresse).length).toBeGreaterThan(avantIphone)
  await iphone.fill('#f-code', codes(adresse).at(-1)!)
  await iphone.getByRole('button', { name: 'Se connecter' }).click()
  const surIphone = iphone.getByRole('dialog', { name: /Installe StackMonsters/ })
  await expect(surIphone.getByText('Sur l’écran d’accueil')).toBeVisible()
})

test('échanges : les doubles d’un membre sont partagés d’office, un autre cherche la canette', async ({ page, browser }) => {
  const nom = `Echange ${unique()}`
  const code = ean13()
  await connecter(page, email())
  await ajouterParCode(page, code, nom)
  await ajouterUnExemplaire(page, code, nom, 2) // déjà possédée : 2e exemplaire ajouté volontairement
  await nav(page, 'Collection').click()
  await page.getByRole('button', { name: nom }).click()
  // Aucun bouton par canette : le double est partagé d'office (Réglages, activé par défaut).
  await expect(page.getByText('1 double partagé (sans ton nom)')).toBeVisible()
  await expect(page.getByRole('button', { name: /Proposer mes doubles/ })).toHaveCount(0)

  const autre = await nouvellePage(browser)
  await connecter(autre, email())
  await nav(autre, 'Wiki').click()
  await autre.getByLabel('Chercher dans le Wiki').fill(nom)
  await autre.locator('.wiki-grille').getByText(nom).click()
  // Bloc Échanges de la fiche du Wiki : uniquement « Je la cherche », aucun compteur.
  const blocEchanges = autre.getByRole('region', { name: 'Échanges' })
  await expect(blocEchanges.getByRole('button')).toHaveText(['Je la cherche'])
  // m7 : cible tactile d'au moins 44 px de haut.
  expect((await blocEchanges.getByRole('button').boundingBox())!.height).toBeGreaterThanOrEqual(44)
  await expect(blocEchanges.getByText(/collectionneur|Personne/)).toHaveCount(0)
  await expect(autre.locator('.fiche-wiki').getByText('Possédée', { exact: true })).toHaveCount(0) // l'autre membre ne l'a pas
  await autre.getByRole('button', { name: 'Je la cherche' }).click()
  await expect(blocEchanges.getByRole('button')).toHaveText(['Je ne la cherche plus'])
  await autre.getByRole('button', { name: 'Fermer' }).first().click()
  await autre.getByLabel('Chercher dans le Wiki').fill('')
  // « Je cherche » est dans le panneau Filtres, puis devient une pastille sous la recherche.
  await autre.getByRole('button', { name: 'Filtres' }).click()
  await autre.getByRole('button', { name: /Je cherche · 1/ }).click()
  await autre.getByRole('button', { name: /^Voir/ }).click()
  await expect(autre.getByRole('button', { name: 'Retirer le filtre Je cherche' })).toBeVisible()
  await expect(autre.locator('.wiki-grille').getByText(nom)).toBeVisible()


  // Le premier membre la possède : la fiche du Wiki porte le badge « Possédée ».
  await page.getByRole('button', { name: 'Fermer' }).first().click()
  await nav(page, 'Wiki').click()
  await page.getByLabel('Chercher dans le Wiki').fill(nom)
  await page.locator('.wiki-grille').getByText(nom).click()
  await expect(page.locator('.fiche-wiki').getByText('Possédée', { exact: true })).toBeVisible()
  await expect(page.getByRole('region', { name: 'Échanges' })).toHaveCount(0) // déjà possédée : rien à chercher
  await page.getByRole('button', { name: 'Fermer' }).first().click()

  await page.reload() // le premier membre voit qu'on la cherche, sans savoir qui
  await nav(page, 'Collection').click()
  await page.getByRole('button', { name: nom }).click()
  await expect(page.getByText('1 collectionneur la cherche')).toBeVisible()

  // La page Collection a un onglet « Recherchées » ; décocher depuis la fiche la retire de la liste.
  await nav(autre, 'Collection').click()
  await autre.getByRole('tab', { name: /Recherchées · 1/ }).click()
  await autre.getByRole('button', { name: nom }).click()
  await autre.getByRole('button', { name: 'Je ne la cherche plus' }).click()
  await autre.getByRole('button', { name: 'Fermer' }).first().click()
  await expect(autre.getByRole('tab', { name: /Recherchées · 0/ })).toBeVisible()
  await expect(autre.getByText('Aucune canette recherchée.', { exact: false })).toBeVisible()
})

test('la politique de confidentialité est accessible sans compte', async ({ page }) => {
  await page.goto('/')
  await page.getByRole('link', { name: 'Confidentialité' }).click()
  // Le nom figure deux fois (responsable du traitement, mentions légales) : on vérifie le premier.
  await expect(page.getByText('NABET Eleazar').first()).toBeVisible()
  await page.getByRole('button', { name: 'Retour' }).click()
  await expect(page.getByRole('button', { name: 'C’est parti' })).toBeVisible()
})

test('scan (SM-035) : carte sans écriture, Ignorer, ajout, déjà possédée, 2e exemplaire volontaire', async ({ page, browser }) => {
  const code = ean13()
  const variante = ean13()
  const nom = `Scannée ${unique()}`
  await connecter(page, email())
  await saisirCode(page, code)
  await expect(page.getByText('Canette inconnue')).toBeVisible()
  await page.getByRole('button', { name: 'Fermer' }).click()
  // Fiche avec photo, pour les captures (la photo est publiée dans le Wiki).
  await saisirCode(page, code)
  await page.getByRole('button', { name: 'Ajouter au Wiki' }).click()
  await page.fill('#s-nom', `${nom} Ultra`)
  await page.getByLabel('Prendre une photo de la canette').setInputFiles('public/images/monster-mega-detouree.webp')
  await expect(page.locator('.photo-zone img')).toBeVisible()
  await page.getByRole('button', { name: 'Ajouter', exact: true }).click()
  await expect(page.getByText('Facultatif : ta canette est déjà enregistrée.')).toBeVisible()
  await page.getByRole('button', { name: 'Terminé' }).click()
  await expect(page.getByText(`Ajoutée à ta collection · ${nom} Ultra`)).toBeVisible()
  await ajouterParCode(page, variante, `${nom} Zero`) // cas 10 : autre variante, autre code
  expect(await nbEnBase(page, code)).toBe(1)

  // Un autre compte scanne le même code (cas 9 : même produit, deux collections).
  const autre = await nouvellePage(browser)
  const ecrites = ecritures(autre)
  await connecter(autre, email())

  // Cas A : carte de la fiche, rien n'est enregistré à la lecture.
  await saisirCode(autre, code)
  const carte = carteScan(autre)
  await expect(carte.getByText(`${nom} Ultra`)).toBeVisible()
  await expect(carte.getByText('Monster · Ultra')).toBeVisible()
  await expect(carte.locator('img')).toBeVisible()
  await expect(carte.getByText('Déjà dans ta collection')).toHaveCount(0)
  await expect(autre.getByRole('button', { name: 'Ajouter', exact: true })).toBeVisible()
  await expect(autre.locator('.anim-badge, .anim-amorce')).toHaveCount(0)
  await expect(autre.locator('.toast')).toHaveCount(0, { timeout: 10_000 }) // capture sans notification
  await capture(autre, 'sm035-cas-A-nouvelle')
  expect(ecrites).toEqual([])
  expect(await nbEnBase(autre, code)).toBe(0)

  // Cas 4 : « Ignorer » ferme sans aucune écriture.
  await autre.getByRole('button', { name: 'Ignorer' }).click()
  await expect(autre.getByRole('dialog', { name: 'Résultat du scan' })).toHaveCount(0)
  expect(ecrites).toEqual([])
  expect(await nbEnBase(autre, code)).toBe(0)

  // Cas 1 : « Ajouter », puis l'état est facultatif (« Terminé »).
  await saisirCode(autre, code)
  await autre.getByRole('button', { name: 'Ajouter', exact: true }).click()
  await expect(autre.locator('.carte-scan.succes')).toBeVisible()
  await autre.getByRole('button', { name: 'Terminé' }).click()
  await expect(autre.getByText(`Ajoutée à ta collection · ${nom} Ultra`)).toBeVisible()
  await expect(nav(autre, 'Accueil')).toBeVisible() // retour à l'accueil, le scanner reste à portée
  await expect(autre.getByRole('button', { name: 'Scan canette' })).toBeVisible()
  expect(ecrites).toEqual(['PUT /api/cans?nouvelle=1'])
  expect(await nbEnBase(autre, code)).toBe(1)

  // Cas 2 : déjà possédée : badge, nombre d'exemplaires, aucune écriture au scan.
  await saisirCode(autre, code)
  await expect(carte.getByText('Déjà dans ta collection')).toBeVisible()
  await expect(carte.getByText('1 exemplaire', { exact: true })).toBeVisible()
  await expect(autre.getByRole('button', { name: 'Ajouter quand même' })).toBeVisible()
  await expect(autre.locator('.toast')).toHaveCount(0, { timeout: 10_000 }) // capture sans notification
  await capture(autre, 'sm035-cas-B-possedee')
  await autre.getByRole('button', { name: 'Ignorer' }).click()
  expect(ecrites).toEqual(['PUT /api/cans?nouvelle=1'])
  expect(await nbEnBase(autre, code)).toBe(1)

  // Cas 3 : deuxième exemplaire volontaire.
  await ajouterUnExemplaire(autre, code, `${nom} Ultra`, 2)
  expect(ecrites).toEqual(['PUT /api/cans?nouvelle=1', `PATCH /api/cans/${code}/nb`])
  expect(await nbEnBase(autre, code)).toBe(2)
  await nav(autre, 'Collection').click()
  await autre.getByRole('button', { name: `${nom} Ultra` }).click()
  await expect(autre.locator('.fiche-infos div').filter({ hasText: 'Quantité' })).toContainText('2')
  await autre.getByRole('button', { name: 'Fermer' }).first().click()

  // Cas 10 : l'autre variante (autre code) n'est pas prise pour la canette possédée.
  await saisirCode(autre, variante)
  await expect(carte.getByText(`${nom} Zero`)).toBeVisible()
  await expect(carte.getByText('Déjà dans ta collection')).toHaveCount(0)
  await autre.getByRole('button', { name: 'Ignorer' }).click()

  // Cas 8 : code inexploitable (refusé à la saisie) ou absent du Wiki : rien n'est ajouté.
  await nav(autre, 'Accueil').click()
  await autre.getByRole('button', { name: 'Scan canette' }).click()
  await autre.getByLabel('Code saisi à la main').fill('12345')
  await expect(autre.getByRole('button', { name: 'OK', exact: true })).toBeDisabled()
  await autre.getByLabel('Code saisi à la main').fill(ean13())
  await autre.getByRole('button', { name: 'OK', exact: true }).click()
  await expect(autre.getByText('Canette inconnue')).toBeVisible()
  await autre.getByRole('button', { name: 'Fermer' }).click()

  // Cas 9 : la collection du premier compte n'a pas bougé.
  expect(ecrites).toEqual(['PUT /api/cans?nouvelle=1', `PATCH /api/cans/${code}/nb`])
  expect(await nbEnBase(page, code)).toBe(1)
  expect(await nbEnBase(autre, variante)).toBe(0)
})

test('scan (SM-035) : appuis multiples sur « Ajouter » ou « Ajouter quand même » : un seul ajout', async ({ page, browser }) => {
  const code = ean13()
  const nom = `Rafale ${unique()}`
  await connecter(page, email())
  await ajouterParCode(page, code, nom)

  const autre = await nouvellePage(browser)
  const ecrites = ecritures(autre)
  await connecter(autre, email())
  // Réponse lente : les appuis suivants arrivent pendant la requête.
  await autre.route(/\/api\/cans/, async (route) => {
    if (route.request().method() !== 'GET') await new Promise((r) => setTimeout(r, 600))
    await route.continue()
  })

  // Trois appuis dans la même tâche, avant tout rendu : seul le verrou synchrone peut les écarter.
  await saisirCode(autre, code)
  await autre.getByRole('button', { name: 'Ajouter', exact: true }).evaluate((b: HTMLButtonElement) => {
    b.click()
    b.click()
    b.click()
  })
  await autre.getByRole('button', { name: 'Terminé' }).click()
  await expect(autre.getByText(`Ajoutée à ta collection · ${nom}`)).toBeVisible()
  expect(ecrites).toEqual(['PUT /api/cans?nouvelle=1'])
  expect(await nbEnBase(autre, code)).toBe(1)

  await saisirCode(autre, code)
  const bouton = autre.getByRole('button', { name: 'Ajouter quand même' })
  await bouton.evaluate((b: HTMLButtonElement) => {
    b.click()
    b.click()
  })
  await bouton.dblclick({ force: true }).catch(() => undefined) // l'écran peut déjà être fermé
  await expect(autre.getByText(`Exemplaire ajouté · ${nom} × 2`)).toBeVisible()
  expect(ecrites).toEqual(['PUT /api/cans?nouvelle=1', `PATCH /api/cans/${code}/nb`])
  expect(await nbEnBase(autre, code)).toBe(2)
})

test('scan (SM-035) : quantité changée ailleurs, la carte est relue sans rien ajouter', async ({ page, browser }) => {
  const code = ean13()
  const nom = `Ailleurs ${unique()}`
  await connecter(page, email())
  await ajouterParCode(page, code, nom)

  const autre = await nouvellePage(browser)
  await connecter(autre, email())
  await saisirCode(autre, code)
  await autre.getByRole('button', { name: 'Ajouter', exact: true }).click()
  await autre.getByRole('button', { name: 'Terminé' }).click()
  // La carte affiche 1 exemplaire ; pendant ce temps, un autre appareil du même compte en ajoute un.
  await saisirCode(autre, code)
  await expect(carteScan(autre).getByText('1 exemplaire', { exact: true })).toBeVisible()
  const jeton = await autre.evaluate(() => localStorage.getItem('canstack-jeton') ?? '')
  const r = await autre.request.patch(`/api/cans/${code}/nb`, {
    headers: { Authorization: `Bearer ${jeton}` }, data: { delta: 1 },
  })
  expect(r.ok()).toBe(true)

  // « Ajouter quand même » sur une quantité périmée : 409, rien n'est ajouté, la carte montre 2 exemplaires.
  await autre.getByRole('button', { name: 'Ajouter quand même' }).click()
  await expect(autre.getByText('Le nombre d’exemplaires a changé entre-temps : rien n’a été ajouté.', { exact: false })).toBeVisible()
  await expect(carteScan(autre).getByText('2 exemplaires', { exact: true })).toBeVisible()
  expect(await nbEnBase(autre, code)).toBe(2)
  // Nouvelle décision, sur la quantité à jour : un exemplaire de plus, exactement.
  await autre.getByRole('button', { name: 'Ajouter quand même' }).click()
  await expect(autre.getByText(`Exemplaire ajouté · ${nom} × 3`)).toBeVisible()
  expect(await nbEnBase(autre, code)).toBe(3)
  expect(await nbEnBase(page, code)).toBe(1)
})

test('formulaire complet (SM-036) : canette arrivée entre-temps, rien n’est écrasé, la fiche existante s’ouvre', async ({ page }) => {
  const code = ean13()
  const nom = `Formulaire ${unique()}`
  await connecter(page, email())
  const ecrites = ecritures(page)
  // Code inconnu : formulaire complet ouvert, la liste locale ne contient pas encore la canette.
  await saisirCode(page, code)
  await page.getByRole('button', { name: 'Formulaire complet' }).click()
  await page.fill('#f-nom', nom)
  await page.fill('#f-notes', 'saisie dans le formulaire')

  // Pendant ce temps, un autre appareil du même compte l'ajoute avec sa quantité, son état et ses notes.
  const jeton = await page.evaluate(() => localStorage.getItem('canstack-jeton') ?? '')
  const r = await page.request.put('/api/cans', {
    headers: { Authorization: `Bearer ${jeton}` },
    data: { ean: code, nom, nb: 3, etat: 'Pleine', notes: 'ajoutée ailleurs', ajout: new Date().toISOString() },
  })
  expect(r.ok()).toBe(true)

  // Création refusée (409) : une phrase, rien d'écrasé, proposition d'ouvrir la canette existante.
  await page.getByRole('button', { name: 'Ajouter à la collection' }).click()
  const alerte = page.getByRole('alert').filter({ hasText: 'Tu as déjà cette canette dans ta collection' })
  await expect(alerte).toBeVisible()
  await expect(page.getByText('Fiche enregistrée')).toHaveCount(0)
  expect(ecrites).toEqual(['PUT /api/cans?nouvelle=1'])
  expect(await nbEnBase(page, code)).toBe(3)
  await capture(page, 'sm036-formulaire-deja-possedee')

  await alerte.getByRole('button', { name: 'Ouvrir ma canette' }).click()
  await expect(page.locator('.fiche-infos div', { hasText: 'Quantité' })).toContainText('3')
  await expect(page.locator('.fiche-infos div', { hasText: 'État' })).toContainText('Pleine')
  await expect(page.getByText('ajoutée ailleurs')).toBeVisible()
  await capture(page, 'sm036-fiche-existante')

  // Modification volontaire depuis la fiche : inchangée (PUT sans « nouvelle », mise à jour complète).
  await page.getByRole('button', { name: 'Modifier la fiche' }).click()
  await page.fill('#f-nb', '2')
  await page.getByRole('button', { name: 'Enregistrer', exact: true }).click()
  await expect(page.getByText('Fiche enregistrée')).toBeVisible()
  expect(ecrites).toEqual(['PUT /api/cans?nouvelle=1', 'PUT /api/cans'])
  expect(await nbEnBase(page, code)).toBe(2)
})

/**
 * Caméra et lecteur simulés (#51) : flux vidéo d'un canvas, et BarcodeDetector qui lit `window.__codeScan` tant qu'il
 * est défini. Chaque animation posée sur <body> (amorce, badge) et l'écran de résultat sont horodatés.
 */
async function cameraSimulee(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as Record<string, unknown>
    w.__codeScan = null
    w.__poses = [] as { classe: string; t: number }[]
    navigator.mediaDevices.getUserMedia = async () => {
      const canvas = document.createElement('canvas')
      canvas.width = 64
      canvas.height = 32
      canvas.getContext('2d')!.fillRect(0, 0, 64, 32)
      return canvas.captureStream(5)
    }
    w.BarcodeDetector = class {
      async detect() {
        const code = w.__codeScan as string | null
        return code ? [{ rawValue: code, format: 'ean_13' }] : []
      }
    }
    new MutationObserver((mutations) => {
      for (const m of mutations)
        for (const n of m.addedNodes)
          if (n instanceof HTMLElement && /^(anim-|verdict)/.test(n.className))
            (w.__poses as { classe: string; t: number }[]).push({ classe: n.className, t: performance.now() })
    }).observe(document, { childList: true, subtree: true })
  })
}

/** Scanne un code avec la caméra simulée ; le lecteur est coupé dès le code confirmé. */
async function scannerCode(page: Page, code: string) {
  await page.evaluate(() => ((window as unknown as Record<string, unknown>).__poses = []))
  await page.getByRole('button', { name: 'Scanner une canette' }).click()
  await page.evaluate((c) => ((window as unknown as Record<string, unknown>).__codeScan = c), code)
  await expect(page.locator('.camera')).toHaveCount(0)
  await page.evaluate(() => ((window as unknown as Record<string, unknown>).__codeScan = null))
}

const poses = (page: Page) =>
  page.evaluate(() => (window as unknown as { __poses: { classe: string; t: number }[] }).__poses)

/** Amorce neutre puis badge du cas, au moins 1,2 s après (AMORCE_MIN), sans retarder l'écran de résultat ; DOM nettoyé ensuite. */
async function verifierBadge(page: Page, cas: 'nouvelle' | 'doublon' | 'inconnue', avecEcran = true) {
  await expect(page.locator(`.anim-badge.badge-${cas}`)).toHaveCount(1)
  await expect(page.locator('.anim-badge, .anim-amorce')).toHaveCount(0)
  const p = await poses(page)
  const amorce = p.find((x) => x.classe.startsWith('anim-amorce'))
  const badge = p.filter((x) => x.classe.startsWith('anim-badge'))
  expect(amorce, JSON.stringify(p)).toBeTruthy()
  expect(amorce!.classe).toContain('anim-amorce-reduit') // profil e2e : mouvement réduit → fondus
  expect(badge.map((x) => x.classe)).toEqual([`anim-badge anim-badge-reduit badge-${cas}`])
  expect(badge[0].t - amorce!.t).toBeGreaterThanOrEqual(1180)
  if (avecEcran) {
    const ecran = p.find((x) => x.classe.startsWith('verdict'))
    expect(ecran, JSON.stringify(p)).toBeTruthy()
    expect(ecran!.t).toBeLessThan(badge[0].t)
  }
}

test('animation de scan (#51) : badge du bon cas après l’amorce, rien pour une saisie manuelle', async ({ page, browser }) => {
  const code = ean13()
  const nom = `Badge ${unique()}`
  await cameraSimulee(page)
  await connecter(page, email())

  // C inconnue : code absent du Wiki.
  await scannerCode(page, code)
  await expect(page.getByText('Canette inconnue')).toBeVisible()
  await verifierBadge(page, 'inconnue')
  // Ajout au Wiki depuis le formulaire : pas d'animation de scan rejouée.
  await page.getByRole('button', { name: 'Ajouter au Wiki' }).click()
  await page.fill('#s-nom', nom)
  await page.getByRole('button', { name: 'Ajouter', exact: true }).click()
  await page.getByRole('button', { name: 'Pleine', exact: true }).click()
  await expect(page.getByText('Ajoutée à ta collection · Pleine')).toBeVisible()
  await expect(page.locator('.anim-badge')).toHaveCount(0)

  // A nouvelle, puis B doublon, pour un autre compte.
  const autre = await nouvellePage(browser)
  await cameraSimulee(autre)
  await connecter(autre, email())
  const ecrites = ecritures(autre)
  await scannerCode(autre, code)
  await expect(carteScan(autre).getByText(nom)).toBeVisible()
  // SM-035 : le badge est joué à l'affichage de la carte ; il annonce la lecture, rien n'est encore ajouté.
  await verifierBadge(autre, 'nouvelle')
  expect(ecrites).toEqual([])
  await autre.getByRole('button', { name: 'Ajouter', exact: true }).click()
  await autre.getByRole('button', { name: 'Vide', exact: true }).click()
  await expect(autre.getByText('Ajoutée à ta collection · Vide')).toBeVisible()

  // Cas 5 : lecture répétée (le lecteur simulé renvoie le code en boucle) : un seul écran, aucune écriture.
  ecrites.length = 0
  await scannerCode(autre, code)
  await expect(carteScan(autre).getByText('Déjà dans ta collection')).toBeVisible()
  await verifierBadge(autre, 'doublon')
  await expect(autre.getByRole('dialog', { name: 'Résultat du scan' })).toHaveCount(1)
  expect((await poses(autre)).filter((x) => x.classe.startsWith('verdict'))).toHaveLength(1)
  expect(ecrites).toEqual([])
  expect(await nbEnBase(autre, code)).toBe(1)
  await autre.getByRole('button', { name: 'Ignorer' }).click()

  // Saisie manuelle : ni amorce ni badge.
  await autre.evaluate(() => ((window as unknown as Record<string, unknown>).__poses = []))
  await saisirCode(autre, ean13())
  await expect(autre.getByText('Canette inconnue')).toBeVisible()
  await autre.waitForTimeout(1200)
  expect((await poses(autre)).filter((x) => x.classe.startsWith('anim-'))).toEqual([])
})

test('une Nouveauté validée par le propriétaire affiche sa bannière dans le Wiki', async ({ page }) => {
  const nom = `Nouveauté ${unique()}`
  await connecter(page, PROPRIETAIRE)
  await ajouterParCode(page, ean13(), nom)
  await nav(page, 'Wiki').click()
  await page.getByText(nom).click()
  await expect(page.locator('.photo-hero .bandeau-nouveaute')).toHaveCount(0)

  await page.getByRole('button', { name: 'Modifier la fiche' }).click()
  await page.selectOption('#w-status', 'Nouveauté')
  await page.getByRole('button', { name: 'Enregistrer', exact: true }).click()
  await expect(page.locator('.photo-hero .bandeau-nouveaute')).toHaveText('Nouveauté')

  await page.getByRole('button', { name: 'Fermer' }).click()
  const carte = page.locator('.carte-wiki').filter({ hasText: nom })
  await expect(carte.locator('.bandeau-nouveaute')).toBeVisible()
})

test('un scan donne son vrai code-barres à une fiche du Wiki qui n’en avait pas', async ({ page, browser }) => {
  const nom = `Sans code ${unique()}`
  const interne = ean13() // préfixe 20 : comme les fiches générées par convert.py
  const reel = codeReel()
  await connecter(page, email())
  await ajouterParCode(page, interne, nom)

  const autre = await nouvellePage(browser)
  autre.on('dialog', (d) => d.accept())
  await connecter(autre, email())
  await saisirCode(autre, reel)
  await autre.getByRole('button', { name: 'Ajouter au Wiki' }).click()
  await autre.fill('#s-nom', nom.slice(0, 12))
  await suggestion(autre, nom).click()
  await expect(autre.getByText('Code-barres associé')).toBeVisible()
  // L'association n'ajoute rien : la carte est proposée, l'ajout reste une décision.
  await expect(carteScan(autre).getByText(nom)).toBeVisible()
  expect(await nbEnBase(autre, reel)).toBe(0)
  await autre.getByRole('button', { name: 'Ajouter', exact: true }).click()
  await autre.getByRole('button', { name: 'Pleine', exact: true }).click()

  await nav(autre, 'Wiki').click()
  await autre.getByText(nom).click()
  await expect(autre.locator('.bandeau-info .ean')).toHaveCount(0) // codes réservés au propriétaire
  await autre.getByRole('button', { name: 'Fermer' }).click()
  await ajouterUnExemplaire(autre, reel, /./, 2)
  // Le premier collectionneur a suivi : sa canette porte maintenant le vrai code.
  await nav(page, 'Collection').click()
  await page.reload()
  await nav(page, 'Collection').click()
  await page.getByText(nom).click()
  await expect(page.locator('.ean')).toHaveText(reel)
})

test('un second code-barres rejoint une fiche qui a déjà un vrai code', async ({ page, browser }) => {
  const nom = `Deux codes ${unique()}`
  const principal = codeReel()
  const second = codeReel()
  await connecter(page, email())
  await ajouterParCode(page, principal, nom)

  const autre = await nouvellePage(browser)
  autre.on('dialog', (d) => d.accept())
  await connecter(autre, email())
  await saisirCode(autre, second)
  await autre.getByRole('button', { name: 'Ajouter au Wiki' }).click()
  await autre.fill('#s-nom', `Monster ${nom} 500ml`) // la marque et le volume ne gênent pas la correspondance
  await suggestion(autre, nom).click()
  await autre.getByRole('button', { name: 'Ajouter', exact: true }).click()
  await autre.getByRole('button', { name: 'Vide', exact: true }).click()

  await nav(autre, 'Wiki').click()
  await autre.getByText(nom).click()
  await expect(autre.locator('.bandeau-info .ean')).toHaveCount(0) // codes réservés au propriétaire
  await expect(autre.locator('.autre-code')).toHaveCount(0)
  // Un nouveau scan du second code retrouve la canette déjà possédée (sous son code principal).
  await autre.getByRole('button', { name: 'Fermer' }).click()
  await ajouterUnExemplaire(autre, second, /./, 2)
})

test('SM-039 : un code en 20… inconnu propose quand même les fiches du Wiki de même nom', async ({ page, browser }) => {
  // Étiquette de magasin (préfixe 20, comme un code interne) : elle ne s'associe pas à une fiche, mais la fiche
  // existante doit être proposée pour éviter un doublon (0.7.3 : aucune proposition, une fiche en double créée).
  const nom = `Magasin ${unique()}`
  const reel = codeReel()
  const etiquette = ean13()
  await connecter(page, email())
  await ajouterParCode(page, reel, nom)

  const autre = await nouvellePage(browser)
  await connecter(autre, email())
  const ecrites = ecritures(autre)
  let associations = 0
  autre.on('request', (r) => r.url().includes('/code-barres') && associations++)
  await saisirCode(autre, etiquette)
  await autre.getByRole('button', { name: 'Ajouter au Wiki' }).click()
  await autre.fill('#s-nom', nom)
  await suggestion(autre, nom).click()
  // La carte de la fiche existante est proposée : rien n'est écrit, aucun code n'est associé.
  await expect(carteScan(autre).getByText(nom)).toBeVisible()
  await expect(autre.getByText(`le code ${etiquette} ne lui est pas associé`)).toBeVisible()
  expect(ecrites).toEqual([])
  expect(associations).toBe(0)
  await autre.getByRole('button', { name: 'Ajouter', exact: true }).click()
  await autre.getByRole('button', { name: 'Pleine', exact: true }).click()
  await expect(autre.getByText('Ajoutée à ta collection · Pleine')).toBeVisible()
  // La canette rejoint la collection sous le code de la fiche existante : pas de doublon dans le Wiki.
  expect(await nbEnBase(autre, reel)).toBe(1)
  expect(await nbEnBase(autre, etiquette)).toBe(0)
  await nav(autre, 'Wiki').click()
  await rechercherDansLeWiki(autre, nom)
  await expect(autre.locator('.carte-wiki').filter({ hasText: nom })).toHaveCount(1)
})

// SM-039 (P0) : régression vue par Eleazar en passant par « Code illisible ? Saisis-le » (saisie à la main), pas par
// la caméra. Chaque forme de code qu'on peut taper est rejouée par ce chemin : les fiches du Wiki de même nom doivent
// être proposées pendant la saisie du nom de la nouvelle fiche, quel que soit le code tapé.
const ean8 = () => avecCle(`9${unique().slice(-6).padStart(6, '0')}`)
for (const [forme, code] of [
  ['EAN-13', codeReel],
  ['UPC-A à 12 chiffres', upcA],
  ['EAN-8', ean8],
  ['étiquette en 20…', ean13],
] as const) {
  test(`SM-039 : saisie à la main d'un code inconnu (${forme}), les fiches du Wiki de même nom sont proposées`, async ({ page, browser }) => {
    const nom = `Saisie ${unique()}`
    await connecter(page, email())
    await ajouterParCode(page, codeReel(), nom)
    const autre = await nouvellePage(browser)
    await connecter(autre, email())
    await nav(autre, 'Accueil').click()
    await autre.getByRole('button', { name: 'Scan canette' }).click()
    // Encart « Code illisible ? Saisis-le » (« Caméra indisponible : saisis le code » sans caméra, comme ici).
    await expect(autre.locator('.camera-manuel-titre')).toHaveText(/saisis/i)
    await autre.getByLabel('Code saisi à la main').fill(code())
    await autre.getByRole('button', { name: 'OK', exact: true }).click()
    await autre.getByRole('button', { name: 'Ajouter au Wiki' }).click()
    await autre.fill('#s-nom', nom.slice(0, 12))
    await expect(suggestion(autre, nom)).toBeVisible()
  })
}

test('SM-040 : un code inconnu au préfixe absent du Wiki est signalé, sans rien bloquer', async ({ page, browser }) => {
  // Préfixe d'entreprise d'une Monster (5060337) : connu du Wiki dès qu'une fiche le porte. Les préfixes 7612345 et
  // 8123456 ne sont portés par aucun autre code des parcours.
  const monster = () => avecCle(`5060337${unique().slice(-5)}`)
  const etranger = () => avecCle(`7612345${unique().slice(-5)}`)
  const avertissement = (p: Page) => p.getByText('Ce code ne ressemble pas à une Monster.')
  await connecter(page, email())
  await ajouterParCode(page, monster(), `Préfixe ${unique()}`)

  const autre = await nouvellePage(browser)
  await connecter(autre, email())
  // Même fabricant qu'une fiche du Wiki : aucun avertissement.
  await saisirCode(autre, monster())
  await expect(autre.getByRole('button', { name: 'Ajouter au Wiki' })).toBeVisible()
  await expect(avertissement(autre)).toHaveCount(0)
  await autre.getByRole('button', { name: 'Fermer', exact: true }).click()

  // Fabricant inconnu du Wiki : avertissement à l'écran « Canette inconnue », puis dans le formulaire court ; l'ajout
  // reste possible et la fiche est créée normalement.
  const code = etranger()
  const nom = `Etranger ${unique()}`
  await saisirCode(autre, code)
  await expect(avertissement(autre)).toBeVisible()
  await autre.getByRole('button', { name: 'Ajouter au Wiki' }).click()
  await expect(avertissement(autre)).toBeVisible()
  await autre.fill('#s-nom', nom)
  await autre.getByRole('button', { name: 'Ajouter', exact: true }).click()
  await autre.getByRole('button', { name: 'Pleine', exact: true }).click()
  await expect(autre.getByText('Ajoutée à ta collection · Pleine')).toBeVisible()
  expect(await nbEnBase(autre, code)).toBe(1)

  // Formulaire complet : même avertissement sous le code-barres (autre fabricant : 7612345 est maintenant connu).
  await saisirCode(autre, avecCle(`8123456${unique().slice(-5)}`))
  await autre.getByRole('button', { name: 'Formulaire complet' }).click()
  await expect(avertissement(autre)).toBeVisible()
})

test('SM-041 : fiches du Wiki proposées sous le champ du nom, sans titre, formulaire court et complet', async ({ page, browser }) => {
  const nom = `Collee ${unique()}`
  await connecter(page, email())
  await ajouterParCode(page, codeReel(), nom)
  const autre = await nouvellePage(browser)
  autre.on('dialog', (d) => d.dismiss())
  await connecter(autre, email())

  /** La liste suit immédiatement le champ, bord à bord, et le champ l'annonce (combobox). */
  async function collee(champ: string, liste: string) {
    await expect(autre.locator(`#${champ}`)).toHaveAttribute('aria-expanded', 'true')
    await expect(autre.locator(`#${champ}`)).toHaveAttribute('aria-controls', liste)
    expect(await autre.locator(`#${champ}`).evaluate((e) => e.nextElementSibling?.id)).toBe(liste)
    const bas = await autre.locator(`#${champ}`).boundingBox()
    const haut = await autre.locator(`#${liste}`).boundingBox()
    expect(Math.abs(haut!.y - (bas!.y + bas!.height))).toBeLessThanOrEqual(2)
  }

  // Formulaire court : aucune rubrique « Déjà dans le Wiki ? » ni phrase d'explication.
  await saisirCode(autre, codeReel())
  await autre.getByRole('button', { name: 'Ajouter au Wiki' }).click()
  await autre.fill('#s-nom', nom)
  await expect(suggestion(autre, nom)).toBeVisible()
  await collee('s-nom', 's-nom-suggestions')
  await expect(autre.getByText(/Déjà dans le Wiki|Associe-lui le code|Choisis sa fiche/)).toHaveCount(0)
  // Clavier : flèche bas active la proposition, Échap referme la liste jusqu'à la prochaine frappe.
  await autre.locator('#s-nom').press('ArrowDown')
  await expect(autre.locator('#s-nom')).toHaveAttribute('aria-activedescendant', 's-nom-suggestions-0')
  await autre.locator('#s-nom').press('Escape')
  await expect(suggestion(autre, nom)).toHaveCount(0)
  await autre.locator('#s-nom').press('End')
  await autre.locator('#s-nom').pressSequentially(' ')
  await expect(suggestion(autre, nom)).toBeVisible()
  // Toucher la proposition : même action qu'avant (association du code, confirmation refusée ici : rien n'est fait).
  await suggestion(autre, nom).click()
  await expect(autre.locator('#s-nom')).toBeVisible()
  await autre.getByRole('button', { name: 'Fermer', exact: true }).click()

  // Formulaire complet : la liste remplace le bloc « Fiches existantes dans le Wiki ».
  await saisirCode(autre, codeReel())
  await autre.getByRole('button', { name: 'Formulaire complet' }).click()
  await autre.fill('#f-nom', nom.slice(0, 10))
  await expect(suggestion(autre, nom)).toBeVisible()
  await collee('f-nom', 'f-nom-suggestions')
  await expect(autre.getByText(/Fiches existantes dans le Wiki|Aucune fiche correspondante/)).toHaveCount(0)
  // Toucher la proposition reprend la fiche (comme « Utiliser cette fiche ») et referme la liste.
  await suggestion(autre, nom).click()
  await expect(autre.locator('#f-nom')).toHaveValue(nom)
  await expect(suggestion(autre, nom)).toHaveCount(0)
})

test('SM-041 : « Proposer une canette » propose les fiches du Wiki sous le champ du nom, sans titre', async ({ page, browser }) => {
  const nom = `Proposee ${unique()}`
  await connecter(page, email())
  await ajouterParCode(page, codeReel(), nom)
  const autre = await nouvellePage(browser)
  await connecter(autre, email())
  await nav(autre, 'Wiki').click()
  await autre.getByRole('button', { name: 'Proposer une canette' }).click()
  await autre.fill('#p-nom', nom)
  await expect(suggestion(autre, nom)).toBeVisible()
  // Liste collée au champ (combobox), sans rubrique « Déjà dans le Wiki ? » ni phrase d'explication.
  await expect(autre.locator('#p-nom')).toHaveAttribute('aria-expanded', 'true')
  expect(await autre.locator('#p-nom').evaluate((e) => e.nextElementSibling?.id)).toBe('p-nom-suggestions')
  const bas = await autre.locator('#p-nom').boundingBox()
  const haut = await autre.locator('#p-nom-suggestions').boundingBox()
  expect(Math.abs(haut!.y - (bas!.y + bas!.height))).toBeLessThanOrEqual(2)
  await expect(autre.getByText(/Déjà dans le Wiki|Vérifie qu’il ne s’agit pas/)).toHaveCount(0)
  // Toucher une proposition ne fait rien, comme avant : le formulaire reste ouvert et le nom inchangé.
  await suggestion(autre, nom).click()
  await expect(autre.locator('#p-nom')).toHaveValue(nom)
  // Échap referme la liste, pas le formulaire ; un second Échap ferme le formulaire.
  await autre.locator('#p-nom').press('Escape')
  await expect(suggestion(autre, nom)).toHaveCount(0)
  await expect(autre.locator('#p-nom')).toBeVisible()
  await autre.locator('#p-nom').press('Escape')
  await expect(autre.locator('#p-nom')).toHaveCount(0)
})

test('SM-039 : formulaire complet ouvert sur un code en 20…, les fiches de même nom sont proposées', async ({ page, browser }) => {
  const nom = `Complet ${unique()}`
  await connecter(page, email())
  await ajouterParCode(page, codeReel(), nom)
  const autre = await nouvellePage(browser)
  await connecter(autre, email())
  await saisirCode(autre, ean13())
  await autre.getByRole('button', { name: 'Formulaire complet' }).click()
  await autre.fill('#f-nom', nom)
  await expect(suggestion(autre, nom)).toBeVisible()
})

test('collection : recherche, panneau Filtres et pastilles, comme le Wiki', async ({ page }) => {
  const u = unique()
  await connecter(page, email())
  await ajouterParCode(page, ean13(), `Alpha ${u}`)
  await ajouterParCode(page, ean13(), `Beta ${u}`)
  await nav(page, 'Collection').click()
  await expect(page.getByRole('tab', { name: 'Possédées · 2' })).toBeVisible()

  await page.getByLabel('Chercher un nom').fill(`beta ${u}`)
  await expect(page.getByText('1 résultat')).toBeVisible()
  await expect(page.getByRole('button', { name: `Alpha ${u}` })).toHaveCount(0)
  await page.getByLabel('Chercher un nom').fill('')

  await page.getByRole('button', { name: 'Filtres' }).click()
  await expect(page.getByRole('dialog').getByText('Échanges')).toHaveCount(0) // propre au Wiki
  await page.getByRole('dialog').getByRole('radio', { name: 'A → Z' }).click()
  await page.getByRole('dialog').getByRole('radio', { name: 'Ultra' }).click()
  await page.getByRole('button', { name: /^Voir 0 résultat/ }).click()
  await expect(page.getByText('Aucune canette ne correspond à ces critères.')).toBeVisible()
  await page.getByRole('button', { name: 'Retirer le filtre Ultra' }).click()
  await expect(page.getByRole('button', { name: 'Retirer le filtre A → Z' })).toBeVisible()
  const noms = await page.locator('.collec-nom').allTextContents()
  expect(noms).toEqual([`Alpha ${u}`, `Beta ${u}`])
})

test('échanges : mise en relation, double accord, puis messagerie', async ({ page, browser }) => {
  const nom = `Rencontre ${unique()}`
  const code = ean13()
  await connecter(page, email()) // possesseur
  await ajouterParCode(page, code, nom)
  await ajouterUnExemplaire(page, code, nom, 2) // 2 exemplaires

  const autre = await nouvellePage(browser) // chercheur
  await connecter(autre, email())
  await nav(autre, 'Wiki').click()
  await rechercherDansLeWiki(autre, nom) // liste filtrée reçue avant le clic (K-04)
  await autre.locator('.wiki-grille').getByText(nom).click()
  await autre.getByRole('button', { name: 'Je la cherche' }).click()
  await expect(autre.getByRole('button', { name: 'Je ne la cherche plus' })).toBeVisible()
  await autre.getByRole('button', { name: 'Fermer' }).first().click()
  await nav(autre, 'Collection').click()
  await expect(autre.getByRole('tab', { name: /Recherchées · 1/ })).toBeVisible() // elle rejoint « Recherchées »

  // Le chercheur est prévenu qu'un collectionneur l'a en double : popup dans l'appli, une seule fois.
  await autre.reload()
  const popupChercheur = autre.getByRole('dialog', { name: 'Échanges' })
  await expect(popupChercheur).toContainText(`Un collectionneur a ${nom} en double.`)
  await popupChercheur.getByRole('button', { name: 'OK' }).click()
  await autre.reload()
  await expect(nav(autre, 'Accueil')).toBeVisible()
  await expect(autre.getByRole('dialog', { name: 'Échanges' })).toHaveCount(0)
  await autre.getByRole('button', { name: /^Échanges/ }).click()
  await expect(autre.getByText(`Un collectionneur a ${nom} en double.`)).toBeVisible()
  await autre.getByRole('button', { name: 'Échange', exact: true }).click()
  await expect(autre.getByText(`Demande envoyée pour ${nom}. En attente de sa réponse.`)).toBeVisible()

  // Le possesseur reçoit la demande (pastille), et accepte : la messagerie s'ouvre.
  await page.reload()
  await expect(page.getByRole('button', { name: 'Échanges, 1 nouveau' })).toBeVisible()
  // La nouvelle notification s'ouvre en popup dans l'appli ; « Voir » mène à l'onglet Notifications.
  const popup = page.getByRole('dialog', { name: 'Échanges' })
  await expect(popup).toContainText(`Un collectionneur est intéressé par ton double de ${nom}.`)
  await popup.getByRole('button', { name: 'Voir' }).click()
  await expect(page.getByText(`Un collectionneur est intéressé par ton double de ${nom}.`)).toBeVisible()
  await page.getByRole('button', { name: 'Échange', exact: true }).click()
  await expect(page.getByRole('dialog', { name: `Conversation : ${nom}` })).toBeVisible()
  await expect(page.getByRole('dialog', { name: 'Échanges' })).toHaveCount(0)
  await page.getByLabel('Ton message').fill('Salut ! Je te l’échange contre une Ultra ?')
  await page.getByRole('button', { name: 'Envoyer' }).click()
  await expect(page.locator('.bulle.moi')).toContainText('Salut ! Je te l’échange contre une Ultra ?')

  // Le chercheur retrouve la conversation dans la Messagerie, sans adresse ni nom.
  await autre.reload()
  await autre.getByRole('button', { name: /^Échanges/ }).click()
  await autre.getByRole('tab', { name: /Messagerie · 1/ }).click()
  await autre.getByRole('button', { name: new RegExp(nom) }).click()
  await expect(autre.locator('.bulle:not(.moi)')).toContainText('Je te l’échange contre une Ultra ?')
  await autre.getByLabel('Ton message').fill('Ça marche !')
  await autre.keyboard.press('Enter')
  await expect(page.locator('.bulle:not(.moi)')).toContainText('Ça marche !', { timeout: 10_000 }) // relu en direct

  // Valider l'échange : le possesseur valide, puis le chercheur ; -1 chez l'un, +1 chez l'autre.
  page.once('dialog', (d) => d.accept())
  await page.getByRole('button', { name: 'Valider l’échange' }).click()
  await expect(page.getByRole('button', { name: 'Validé, en attente de l’autre' })).toBeDisabled()
  await expect(autre.getByText('L’autre a validé l’échange : valide à ton tour', { exact: false })).toBeVisible({ timeout: 10_000 })
  autre.once('dialog', (d) => d.accept())
  await autre.getByRole('button', { name: 'Valider l’échange' }).click()
  await expect(autre.getByText('Échange validé : collections mises à jour.')).toBeVisible()
  await autre.getByRole('button', { name: 'Retour aux échanges' }).click()
  await nav(autre, 'Collection').click()
  await expect(autre.getByRole('button', { name: nom })).toBeVisible() // +1 : elle est dans sa collection
  await expect(autre.getByRole('tab', { name: /Recherchées · 0/ })).toBeVisible()
  await page.getByRole('button', { name: 'Retour aux échanges' }).click()
  await nav(page, 'Collection').click()
  await page.getByRole('button', { name: nom }).click()
  await expect(page.locator('.fiche-infos div').filter({ hasText: 'Quantité' })).toContainText('1') // -1
})

test('fiche en cours de vérification : mention pour les membres, refus qui masque la mise en relation', async ({ page, browser }) => {
  const nom = `Verif ${unique()}`
  const code = ean13()
  const possesseur = await nouvellePage(browser) // un membre : sa fiche reste en attente
  await connecter(possesseur, email())
  await ajouterParCode(possesseur, code, nom)
  await ajouterUnExemplaire(possesseur, code, nom, 2) // 2 exemplaires

  // Un autre membre voit la mention sur la carte et sur la fiche, et peut quand même la chercher.
  const chercheur = await nouvellePage(browser)
  await connecter(chercheur, email())
  await nav(chercheur, 'Wiki').click()
  await chercheur.getByLabel('Chercher dans le Wiki').fill(nom)
  const carte = chercheur.locator('.wiki-carte').filter({ hasText: nom })
  await expect(carte.getByText('En cours de vérification')).toBeVisible()
  await expect(carte.getByText('À vérifier')).toHaveCount(0)
  await carte.click()
  await expect(chercheur.getByRole('status').filter({ hasText: 'En cours de vérification' })).toBeVisible()
  await chercheur.getByRole('button', { name: 'Je la cherche' }).click()
  await expect(chercheur.getByRole('button', { name: 'Je ne la cherche plus' })).toBeVisible()
  await chercheur.reload()
  await expect(chercheur.getByRole('dialog', { name: 'Échanges' })).toContainText(`Un collectionneur a ${nom} en double.`)
  await chercheur.getByRole('dialog', { name: 'Échanges' }).getByRole('button', { name: 'OK' }).click()

  // Le propriétaire garde son badge « À vérifier », sans la mention des membres, et refuse la fiche.
  await connecter(page, PROPRIETAIRE)
  await nav(page, 'Wiki').click()
  await page.getByLabel('Chercher dans le Wiki').fill(nom)
  const carteProprio = page.locator('.wiki-carte').filter({ hasText: nom })
  await expect(carteProprio.getByText('À vérifier')).toBeVisible()
  await expect(carteProprio.getByText('En cours de vérification')).toHaveCount(0)
  await carteProprio.click()
  await page.getByRole('button', { name: 'Refuser la fiche' }).click()
  await page.getByRole('button', { name: 'Confirmer le refus' }).click()
  await expect(page.getByText('Fiche refusée ou masquée', { exact: false })).toBeVisible()

  // Chez le chercheur : la mise en relation pas encore acceptée disparaît, et sa recherche n'est plus visible.
  await chercheur.reload()
  await expect(nav(chercheur, 'Accueil')).toBeVisible()
  await chercheur.getByRole('button', { name: /^Échanges/ }).click()
  await expect(chercheur.getByText('Aucune notification.')).toBeVisible()
  await expect(chercheur.getByText(`Un collectionneur a ${nom} en double.`)).toHaveCount(0)
  await chercheur.reload()
  await nav(chercheur, 'Collection').click()
  await expect(chercheur.getByRole('tab', { name: /Recherchées · 0/ })).toBeVisible()
})

test('échanges : signaler un membre ferme la conversation, le propriétaire l’examine', async ({ page, browser }) => {
  const nom = `Signal ${unique()}`
  const code = ean13()
  await connecter(page, email())
  await ajouterParCode(page, code, nom)
  await ajouterUnExemplaire(page, code, nom, 2)

  const autre = await nouvellePage(browser)
  await connecter(autre, email())
  await nav(autre, 'Wiki').click()
  await rechercherDansLeWiki(autre, nom) // liste filtrée reçue avant le clic (K-04)
  await autre.locator('.wiki-grille').getByText(nom).click()
  await autre.getByRole('button', { name: 'Je la cherche' }).click()
  await expect(autre.getByRole('button', { name: 'Je ne la cherche plus' })).toBeVisible()
  await autre.getByRole('button', { name: 'Fermer' }).first().click()
  await autre.getByRole('button', { name: /^Échanges/ }).click()
  await autre.getByRole('button', { name: 'Échange', exact: true }).click()
  await page.reload()
  await page.getByRole('dialog', { name: 'Échanges' }).getByRole('button', { name: 'Voir' }).click()
  await page.getByRole('button', { name: 'Échange', exact: true }).click()
  await page.getByLabel('Ton message').fill('Je te la vends 20 €')
  await page.getByRole('button', { name: 'Envoyer' }).click()

  await autre.reload()
  await autre.getByRole('button', { name: /^Échanges/ }).click()
  await autre.getByRole('tab', { name: /Messagerie/ }).click()
  await autre.getByRole('button', { name: new RegExp(nom) }).click()
  await autre.getByRole('button', { name: 'Signaler' }).click()
  await autre.getByLabel('Arnaque ou tentative de vente').check()
  await autre.getByLabel('Précisions').fill('veut vendre')
  await autre.getByRole('button', { name: 'Envoyer le signalement' }).click()
  await expect(autre.getByText('Conversation fermée après un signalement.')).toBeVisible()
  await expect(autre.getByLabel('Ton message')).toHaveCount(0)
  await expect(page.getByText('Conversation fermée après un signalement.')).toBeVisible({ timeout: 10_000 })

  // Le propriétaire voit le signalement et la conversation dans l'administration du Dashboard, puis le marque traité.
  if (!DASHBOARD) return
  const proprio = await nouvellePage(browser)
  await administration(proprio)
  await onglet(proprio, 'Membres')
  const carte = proprio.locator('.adm-signalement-membre').filter({ hasText: nom })
  await expect(carte).toContainText('Arnaque ou tentative de vente')
  await expect(carte).toContainText('« veut vendre »')
  await expect(carte.locator('.adm-bulle')).toContainText('Je te la vends 20 €')
  await carte.getByRole('button', { name: 'Marquer comme traité' }).click()
  await expect(carte).toHaveCount(0)
})

test('un membre visé par un signalement en cours ne peut pas supprimer son compte', async ({ page, browser }) => {
  const nom = `Bloque ${unique()}`
  const code = ean13()
  const adresse = email()
  await connecter(page, adresse) // le membre qui sera signalé
  await ajouterParCode(page, code, nom)
  await ajouterUnExemplaire(page, code, nom, 2)

  const autre = await nouvellePage(browser)
  await connecter(autre, email())
  await nav(autre, 'Wiki').click()
  await rechercherDansLeWiki(autre, nom) // liste filtrée reçue avant le clic (K-04)
  await autre.locator('.wiki-grille').getByText(nom).click()
  await autre.getByRole('button', { name: 'Je la cherche' }).click()
  await expect(autre.getByRole('button', { name: 'Je ne la cherche plus' })).toBeVisible()
  await autre.getByRole('button', { name: 'Fermer' }).first().click()
  await autre.getByRole('button', { name: /^Échanges/ }).click()
  await autre.getByRole('button', { name: 'Échange', exact: true }).click()
  await page.reload()
  await page.getByRole('dialog', { name: 'Échanges' }).getByRole('button', { name: 'Voir' }).click()
  await page.getByRole('button', { name: 'Échange', exact: true }).click()
  await expect(page.getByLabel('Ton message')).toBeVisible()
  await autre.reload()
  await autre.getByRole('button', { name: /^Échanges/ }).click()
  await autre.getByRole('tab', { name: /Messagerie/ }).click()
  await autre.getByRole('button', { name: new RegExp(nom) }).click()
  await autre.getByRole('button', { name: 'Signaler' }).click()
  await autre.getByLabel('Arnaque ou tentative de vente').check()
  await autre.getByRole('button', { name: 'Envoyer le signalement' }).click()
  await expect(autre.getByText('Conversation fermée après un signalement.')).toBeVisible()

  // Le membre signalé tente de supprimer son compte : refusé, avec l'adresse à qui écrire ; il reste connecté.
  await page.reload()
  await nav(page, 'Réglages').click()
  await page.getByRole('button', { name: 'Supprimer mon compte' }).click()
  await page.getByLabel(/Pour confirmer/).fill(adresse)
  await page.getByRole('button', { name: 'Supprimer dans 30 jours' }).click()
  await expect(page.getByRole('alert')).toContainText('Un signalement te concernant est en cours d’examen'.replace('’', "'"))
  await expect(page.getByRole('alert')).toContainText('contact@stackmonsters.fr')
  await page.reload()
  await expect(nav(page, 'Réglages')).toBeVisible() // toujours connecté : rien n'a été supprimé
})

test('le bouton Administration du propriétaire ouvre l’administration du Dashboard', async ({ page, browser }) => {
  // Un compte ordinaire n'a pas le bouton (ni lien) Administration.
  const autre = await nouvellePage(browser)
  await connecter(autre, email())
  await nav(autre, 'Réglages').click()
  await expect(autre.getByRole('button', { name: 'Nouveautés', exact: true })).toBeVisible()
  await expect(autre.getByRole('link', { name: 'Administration' })).toHaveCount(0)
  await expect(autre.getByRole('button', { name: 'Administration' })).toHaveCount(0)

  await connecter(page, PROPRIETAIRE)
  await nav(page, 'Réglages').click()
  const lien = page.getByRole('link', { name: 'Administration' })
  await expect(lien).toHaveAttribute('href', 'http://127.0.0.1:5291/administration')
  await expect(lien).toHaveAttribute('target', '_blank')
  await expect(lien).toHaveAttribute('rel', /noopener/)
  await capture(page, 'sm038-reglages-lien-administration')
  // Plus aucune administration dans l'appli : ni page, ni onglets.
  await expect(page.getByRole('tab', { name: 'Comptes' })).toHaveCount(0)
  if (!DASHBOARD) return
  const [dashboard] = await Promise.all([page.context().waitForEvent('page'), lien.click()])
  await expect(dashboard).toHaveURL('http://127.0.0.1:5291/administration')
  await expect(dashboard.getByRole('heading', { name: 'Connexion du propriétaire' })).toBeVisible()
})

test('administration : bloquer un compte, puis message à tous en popup', async ({ page, browser }) => {
  test.skip(!DASHBOARD, 'Dashboard absent (SM_DASHBOARD_DIR)')
  const membre = email()
  const autre = await nouvellePage(browser)
  await connecter(autre, membre)

  await administration(page)
  await page.getByLabel('Chercher une adresse').fill(membre)
  const carte = page.locator('.adm-carte').filter({ hasText: membre })
  page.once('dialog', (d) => d.accept())
  await carte.getByRole('button', { name: 'Bloquer' }).click()
  await expect(carte.getByText('Bloqué', { exact: true })).toBeVisible()
  await autre.reload()
  await expect(autre.getByRole('button', { name: 'C’est parti' })).toBeVisible() // déconnecté
  page.once('dialog', (d) => d.accept())
  await carte.getByRole('button', { name: 'Débloquer' }).click()
  await expect(carte.getByText('Bloqué', { exact: true })).toHaveCount(0)

  // Fiches signalées et proposées : listées dans l'onglet Fiches.
  await onglet(page, 'Fiches')
  await expect(page.getByRole('heading', { name: /Fiches signalées/ })).toBeVisible()
  await expect(page.getByRole('heading', { name: /Fiches proposées, à vérifier/ })).toBeVisible()

  // Message à tous : popup une seule fois à l'ouverture de l'appli (pas pour l'auteur).
  const texte = `Nouvelle saison ${unique()} !`
  await onglet(page, 'Message')
  await page.getByLabel('Message à tous les membres').fill(texte)
  page.once('dialog', (d) => d.accept())
  await page.getByRole('button', { name: 'Envoyer à tous' }).click()
  await expect(page.locator('.adm-annonce .adm-texte').first()).toHaveText(texte)
  // L'auteur (le propriétaire) ne voit pas la popup dans l'appli.
  await connecter(page, PROPRIETAIRE)
  await page.waitForTimeout(800)
  await expect(page.getByRole('dialog', { name: 'Message de StackMonsters' })).toHaveCount(0)

  await connecter(autre, membre)
  const popup = autre.getByRole('dialog', { name: 'Message de StackMonsters' })
  await expect(popup).toContainText(texte)
  await popup.getByRole('button', { name: 'OK' }).click()
  await expect(popup).toHaveCount(0)
  await autre.reload()
  await expect(nav(autre, 'Réglages')).toBeVisible()
  await expect(autre.getByRole('dialog', { name: 'Message de StackMonsters' })).toHaveCount(0) // une seule fois
  // Il reste dans l'onglet Notifications de la page Échanges.
  await autre.getByRole('button', { name: /^Échanges/ }).click()
  await expect(autre.locator('.annonce-notif')).toContainText(texte)
})

test('message à tous : la popup s’affiche aussi à la réception, appli déjà ouverte', async ({ page, browser }) => {
  test.skip(!DASHBOARD, 'Dashboard absent (SM_DASHBOARD_DIR)')
  const autre = await nouvellePage(browser)
  await connecter(autre, email()) // appli ouverte, aucun message
  await expect(autre.getByRole('dialog', { name: 'Message de StackMonsters' })).toHaveCount(0)

  const texte = `En direct ${unique()}`
  await administration(page)
  await onglet(page, 'Message')
  await page.getByLabel('Titre du message', { exact: true }).fill('Info du jour')
  await page.getByLabel('Message à tous les membres').fill(texte)
  page.once('dialog', (d) => d.accept())
  await page.getByRole('button', { name: 'Envoyer à tous' }).click()
  await expect(page.locator('.adm-annonce .adm-texte').first()).toHaveText(texte)
  await expect(page.locator('.adm-annonce b').first()).toHaveText('Info du jour')

  // Sans recharger : l'appli relit les messages (retour au premier plan ici ; chaque minute, ou dès la
  // réception d'une notification système, sur un vrai appareil).
  await autre.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
  const popup = autre.getByRole('dialog', { name: 'Info du jour' }) // le titre du message
  await expect(popup).toContainText(texte)
  await popup.getByRole('button', { name: 'OK' }).click()
  await expect(popup).toHaveCount(0)
})

test('administration : notification de test vers ses propres appareils, rien chez les membres', async ({ page, browser }) => {
  test.skip(!DASHBOARD, 'Dashboard absent (SM_DASHBOARD_DIR)')
  // Le membre existe et a l'appli ouverte AVANT le clic : un message créé à ce moment-là lui serait montré
  // (même mécanisme que le parcours « la popup s'affiche aussi à la réception »).
  const membre = await nouvellePage(browser)
  await connecter(membre, email())
  await expect(nav(membre, 'Accueil')).toBeVisible()

  await administration(page)
  await onglet(page, 'Message')
  await page.getByRole('button', { name: 'M’envoyer une notification de test' }).click()
  // Le serveur de test n'a pas de clés VAPID : le résultat le dit, sans rien envoyer. (Le cas « aucun appareil
  // abonné sur ce compte » et les envois réels sont couverts par les tests de l'API.)
  await expect(page.getByRole('status').filter({ hasText: /Notifications non configurées sur le serveur|Aucun appareil abonné sur ce compte/ })).toBeVisible()

  // Chez le membre : ni popup à la relecture (appli ouverte), ni après rechargement, ni dans Notifications.
  await membre.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
  await membre.waitForTimeout(1500)
  await expect(membre.getByRole('dialog')).toHaveCount(0)
  await membre.reload()
  await expect(nav(membre, 'Accueil')).toBeVisible()
  await membre.waitForTimeout(1500)
  await expect(membre.getByRole('dialog')).toHaveCount(0)
  await membre.getByRole('button', { name: /^Échanges/ }).click()
  await expect(membre.locator('.annonce-notif')).toHaveCount(0)
})

/** Page Nouveautés, ouverte depuis les réglages (contenu de CHANGELOG.md). */
async function ouvrirNouveautes(page: Page) {
  await nav(page, 'Réglages').click()
  // Statut d'administrateur connu des réglages (réponse de /api/auth/moi) avant d'ouvrir la page.
  await expect(page.getByRole('button', { name: 'Se déconnecter', exact: true })).toBeVisible()
  await page.waitForLoadState('networkidle')
  await page.getByRole('button', { name: 'Nouveautés', exact: true }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Nouveautés' })).toBeVisible()
}

test('nouveautés : visibles par un membre sans la rubrique Coulisses, que l’admin voit', async ({ page, browser }) => {
  const membre = await nouvellePage(browser)
  await connecter(membre, email())
  await ouvrirNouveautes(membre)
  // Dernière version publiée (0.7.4, 05/12/2026) dépliée en tête ; la 0.7.3 et la 0.7.2 sont dans les versions précédentes.
  await expect(membre.getByRole('heading', { level: 2, name: 'Version 0.7.4' })).toBeVisible()
  await expect(membre.getByRole('heading', { level: 4, name: 'Fiches existantes proposées pour tous les codes' })).toBeVisible()
  const v073 = membre.locator('details').filter({ hasText: 'Version 0.7.3' })
  await expect(v073.getByRole('heading', { level: 4, name: "Plus d'ajout automatique au scan" })).toBeHidden()
  await v073.locator('summary').click()
  await expect(v073.getByRole('heading', { level: 4, name: "Plus d'ajout automatique au scan" })).toBeVisible()
  await expect(membre.getByText(/Administration déplacée|Fusion de fiches/)).toHaveCount(0)
  const v072 = membre.locator('details').filter({ hasText: 'Version 0.7.2' })
  await expect(v072.getByRole('heading', { level: 4, name: 'Lampe' })).toBeHidden()
  await v072.locator('summary').click()
  await expect(v072.getByRole('heading', { level: 4, name: 'Lampe' })).toBeVisible()
  // Compatibilité iOS : « à savoir », visible par tous.
  const ios = membre.locator('.nv-carte').filter({ hasText: 'iOS 16.4' })
  await expect(ios).toBeVisible()
  await expect(ios.locator('.nv-type')).toHaveText('À savoir')
  await expect(membre.getByText(/Coulisses/)).toHaveCount(0)
  await expect(membre.getByText(/Outils de construction|Notification de test/)).toHaveCount(0)
  // Anciennes versions repliées, dépliables.
  const v070 = membre.locator('details').filter({ hasText: 'Version 0.7.0' })
  await expect(v070.getByText('Messagerie')).toBeHidden()
  await v070.locator('summary').click()
  await expect(v070.getByText('Messagerie')).toBeVisible()
  await expect(membre.getByText('Version 0.7.1')).toBeVisible()
  // Retour aux réglages.
  await membre.getByRole('button', { name: 'Réglages', exact: true }).first().click()
  await expect(membre.getByRole('button', { name: 'Nouveautés', exact: true })).toBeVisible()

  await connecter(page, PROPRIETAIRE)
  await ouvrirNouveautes(page)
  // 0.7.4 sans Coulisses ; celles de la 0.7.3 sont dans sa version repliée.
  await page.locator('details').filter({ hasText: 'Version 0.7.3' }).locator('summary').click()
  const coulisses = page.getByRole('region', { name: '0.7.3 — Coulisses (sans effet visible)' })
  await expect(coulisses).toBeVisible()
  await expect(coulisses.getByText('Admin seulement')).toBeVisible()
  await expect(coulisses.locator('.nv-carte')).toHaveCount(3)
  await expect(coulisses.getByRole('heading', { level: 4, name: 'Administration déplacée' })).toBeVisible()
  await expect(coulisses.getByRole('heading', { level: 4, name: 'Fusion de fiches du Wiki' })).toBeVisible()
  // Coulisses de la 0.7.2 : présentes dans sa version repliée.
  await page.locator('details').filter({ hasText: 'Version 0.7.2' }).locator('summary').click()
  const coulisses072 = page.getByRole('region', { name: '0.7.2 — Coulisses (sans effet visible)' })
  await expect(coulisses072.locator('.nv-carte')).toHaveCount(3)
  await expect(coulisses072.getByText(/Notification de test réservée/)).toBeVisible()
})

// Dernier du fichier : tant qu'il est actif, le message d'accueil s'affiche à chaque nouveau compte.
test('message d’accueil : désactivé par défaut, puis une seule fois pour un nouveau compte', async ({ page, browser }) => {
  test.setTimeout(60_000)
  test.skip(!DASHBOARD, 'Dashboard absent (SM_DASHBOARD_DIR)')
  await administration(page)
  await onglet(page, 'Message')
  const interrupteur = page.getByRole('switch')
  await expect(interrupteur).not.toBeChecked() // désactivé par défaut, texte provisoire
  await expect(page.getByText('Texte provisoire, jamais enregistré.', { exact: false })).toBeVisible()

  // Désactivé : un nouveau compte ne voit rien.
  const avant = await nouvellePage(browser)
  await connecter(avant, email())
  await avant.waitForTimeout(800)
  await expect(avant.getByRole('dialog', { name: 'Bienvenue sur StackMonsters' })).toHaveCount(0)

  try {
    await page.getByLabel('Titre du message d’accueil').fill('Bienvenue parmi nous')
    await page.getByLabel('Texte du message d’accueil').fill('Scanne ta première canette pour commencer.')
    await interrupteur.check()
    await page.getByRole('button', { name: 'Enregistrer le message d’accueil' }).click()
    await expect(page.getByText('Message d’accueil enregistré et actif')).toBeVisible()

    // Nouveau compte : la popup d'accueil, une seule fois (même après rechargement).
    const membre = await nouvellePage(browser)
    await connecter(membre, email())
    const popup = membre.getByRole('dialog', { name: 'Bienvenue parmi nous' })
    await expect(popup).toContainText('Scanne ta première canette pour commencer.')
    // « Vu » est enregistré par le serveur : attendre sa réponse avant de recharger (sinon le rechargement peut
    // annuler la requête, et la popup revient, à juste titre).
    await Promise.all([
      membre.waitForResponse((r) => r.url().endsWith('/api/accueil/vu') && r.status() === 204),
      popup.getByRole('button', { name: 'OK' }).click(),
    ])
    await expect(popup).toHaveCount(0)
    const invitation = membre.getByRole('dialog', { name: /Installe StackMonsters/ })
    if (await invitation.isVisible()) await invitation.getByRole('button', { name: /Compris|Plus tard/ }).click()
    await membre.reload()
    await expect(nav(membre, 'Accueil')).toBeVisible()
    await membre.waitForTimeout(800)
    await expect(membre.getByRole('dialog', { name: 'Bienvenue parmi nous' })).toHaveCount(0)
  } finally {
    // Remis à l'état initial pour les autres parcours : désactivé.
    await page.getByRole('switch').uncheck()
    await page.getByRole('button', { name: 'Enregistrer le message d’accueil' }).click()
    await expect(page.getByText('Message d’accueil enregistré, désactivé')).toBeVisible()
  }
})

// PWA hors ligne (#38) : appli construite comme en production, service worker actif (playwright.config.ts, port 5274).

/** Attend que le service worker contrôle la page : sans lui, rien n'est gardé hors ligne. */
async function activerServiceWorker(page: Page) {
  await page.goto('/')
  // Build de production : bandeau de consentement à la mesure d'audience (absent en développement).
  await page.getByRole('complementary', { name: /Consentement/ }).getByRole('button', { name: 'Refuser' }).click()
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined))
  if (!(await page.evaluate(() => !!navigator.serviceWorker.controller))) await page.reload()
  await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true)
}

/** Recharge en ligne et attend que la liste soit passée par le service worker (donc gardée hors ligne). */
async function rechargerEnLigne(page: Page) {
  const liste = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/cans' && r.ok())
  await page.reload()
  await liste
}

async function rechargerHorsLigne(page: Page) {
  await page.context().setOffline(true)
  await page.reload()
}

async function deconnecter(page: Page) {
  await nav(page, 'Réglages').click()
  await page.getByRole('button', { name: 'Se déconnecter', exact: true }).click()
  await expect(page.getByRole('button', { name: 'C’est parti' })).toBeVisible()
}

/** Empreintes de session des entrées du cache privé (paramètre ajouté par public/sw.js). */
const sessionsEnCache = (page: Page) =>
  page.evaluate(async () =>
    (await (await caches.open('sm-prive')).keys()).map((r) => new URL(r.url).searchParams.get('sm-session')),
  )

const empreinteDuJeton = (page: Page) =>
  page.evaluate(async () => {
    const j = localStorage.getItem('canstack-jeton') ?? ''
    const o = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(j)))
    return Array.from(o, (x) => x.toString(16).padStart(2, '0')).join('')
  })

test.describe('PWA hors ligne : cache privé isolé par compte (#38)', () => {
  test.use({ baseURL: PWA })

  test('ouvrir /robots.txt ou /sitemap.xml ne remplace pas l’appli hors ligne (K-01)', async ({ page }) => {
    await activerServiceWorker(page)
    // Rechargement en ligne sous le service worker (comme rechargerEnLigne) : les fichiers du build sont gardés tels
    // que la page les demande ; ceux du préchargement ne suffisent pas sous vite preview (en-tête Vary: Origin).
    await page.reload()
    await expect(page.getByRole('button', { name: 'C’est parti' })).toBeVisible()
    // Dernières pages ouvertes en ligne : deux fichiers qui ne sont pas l'appli (navigation, comme un lien).
    await page.goto('/robots.txt')
    await page.goto('/sitemap.xml')
    // La coquille gardée hors ligne est toujours la page de l'appli.
    const coquille = await page.evaluate(async () => {
      const r = await caches.match('/')
      return r ? { type: r.headers.get('content-type') ?? '', debut: (await r.text()).slice(0, 200) } : null
    })
    expect(coquille?.type).toMatch(/^text\/html/)
    expect(coquille?.debut).toMatch(/<!doctype html>/i)
    await page.context().setOffline(true)
    await page.goto('/')
    await expect(page.getByRole('button', { name: 'C’est parti' })).toBeVisible()
    await page.context().setOffline(false)
  })

  test('compte A puis déconnexion puis compte B : hors ligne, aucune donnée de A', async ({ page }) => {
    const nomA = `Privée A ${unique()}`
    const nomB = `Privée B ${unique()}`
    await activerServiceWorker(page)
    await connecter(page, email())
    await ajouterParCode(page, ean13(), nomA)
    await rechargerEnLigne(page)

    // Le hors ligne fonctionne pour le compte connecté.
    await rechargerHorsLigne(page)
    await nav(page, 'Collection').click()
    await expect(page.getByText(nomA)).toBeVisible()
    await page.context().setOffline(false)

    await deconnecter(page)
    await expect.poll(() => sessionsEnCache(page)).toEqual([])

    await connecter(page, email())
    await ajouterParCode(page, ean13(), nomB)
    await rechargerEnLigne(page)
    await rechargerHorsLigne(page)
    await nav(page, 'Collection').click()
    await expect(page.getByText(nomB)).toBeVisible()
    await expect(page.getByText(nomA)).toHaveCount(0)
    // Seule la session de B a des données en cache.
    expect(new Set(await sessionsEnCache(page))).toEqual(new Set([await empreinteDuJeton(page)]))
    await page.context().setOffline(false)
  })

  test('la page Nouveautés s’ouvre hors ligne (contenu dans le bundle)', async ({ page }) => {
    await activerServiceWorker(page)
    await connecter(page, email())
    await rechargerEnLigne(page)
    await rechargerHorsLigne(page)
    await nav(page, 'Réglages').click()
    await page.getByRole('button', { name: 'Nouveautés', exact: true }).click()
    await expect(page.getByRole('heading', { level: 2, name: 'Version 0.7.4' })).toBeVisible()
    await expect(page.getByRole('heading', { level: 4, name: 'Fiches existantes proposées pour tous les codes' })).toBeVisible()
    await expect(page.getByText(/Coulisses/)).toHaveCount(0)
    await page.context().setOffline(false)
  })

  test('session expirée puis reconnexion ; un autre jeton ne lit jamais le cache', async ({ page }) => {
    const adresse = email()
    const nom = `Expirée ${unique()}`
    await activerServiceWorker(page)
    await connecter(page, adresse)
    await ajouterParCode(page, ean13(), nom)
    await rechargerEnLigne(page)
    expect(await sessionsEnCache(page)).not.toEqual([])

    // Session révoquée côté serveur (comme une expiration) : au retour en ligne, 401, puis cache privé vidé.
    const jetonA = await page.evaluate(() => localStorage.getItem('canstack-jeton') ?? '')
    const revocation = await page.request.post('/api/auth/deconnexion', { headers: { Authorization: `Bearer ${jetonA}` } })
    expect(revocation.status()).toBe(204)
    await page.reload()
    await expect(page.getByRole('button', { name: 'C’est parti' })).toBeVisible()
    await expect.poll(() => sessionsEnCache(page)).toEqual([])
    await rechargerHorsLigne(page)
    await expect(nav(page, 'Collection')).toHaveCount(0)
    await expect(page.getByText(nom)).toHaveCount(0)
    await page.context().setOffline(false)

    // Reconnexion : la collection revient, et reste disponible hors ligne.
    await connecter(page, adresse)
    await rechargerEnLigne(page)
    await rechargerHorsLigne(page)
    await nav(page, 'Collection').click()
    await expect(page.getByText(nom)).toBeVisible()
    await page.context().setOffline(false)

    // Isolation par la clé, indépendamment de toute purge : un autre jeton dans ce navigateur ne retrouve rien.
    await page.evaluate(() => localStorage.setItem('canstack-jeton', 'jeton-d-une-autre-session'))
    await rechargerHorsLigne(page)
    await expect(nav(page, 'Collection')).toHaveCount(0)
    await expect(page.getByText(nom)).toHaveCount(0)
    await page.context().setOffline(false)
  })
})
