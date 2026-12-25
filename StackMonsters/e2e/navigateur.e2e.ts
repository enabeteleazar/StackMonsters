import { expect, test } from '@playwright/test'

// Garde « navigateur trop ancien » (public/navigateur.js), sur l'appli construite comme en production (port 5274).
const PWA = 'http://127.0.0.1:5274'
const MESSAGE = 'Ton navigateur est trop ancien pour StackMonsters. Mets à jour iOS (16.4 ou plus) ou ton navigateur.'

test.describe('Navigateur trop ancien (SM-028)', () => {
  test('navigateur récent : l’appli s’affiche, aucun message', async ({ page }) => {
    const erreurs: string[] = []
    page.on('pageerror', (e) => erreurs.push(e.message))
    await page.goto(PWA)
    await expect(page.locator('#racine')).not.toBeEmpty()
    await expect(page.getByText(MESSAGE)).toHaveCount(0)
    expect(erreurs).toEqual([])
  })

  test('navigateur sans une API de la cible (Object.hasOwn) : message au lieu d’une page blanche', async ({ page }) => {
    // Simule un moteur antérieur à la cible du build : la garde s'exécute avant le script de l'appli.
    await page.addInitScript(() => {
      // @ts-expect-error retrait volontaire pour la simulation
      delete Object.hasOwn
    })
    await page.goto(PWA)
    await expect(page.getByRole('alert')).toHaveText(MESSAGE)
    await expect(page.locator('#racine')).toHaveCount(0)
  })
})
