import { expect, test } from '@playwright/test'

test.describe('site vitrine public', () => {
  test('accueil desktop : vitrine visible, hero en deux colonnes et aucun débordement', async ({ page }) => {
    await page.setViewportSize({ width: 1366, height: 900 })
    await page.goto('/')
    await expect(page.locator('.sv-site')).toBeVisible()
    await expect(page.getByRole('heading', { name: /Ta passion mérite/ })).toBeVisible()
    await expect(page.locator('.sv-photo-placeholder-hero')).toBeVisible()
    await expect(page.locator('.sv-screen-placeholder')).toHaveCount(2)
    await expect(page.locator('.seulement-mobile')).toBeHidden()
    const layout = await page.locator('.sv-hero').evaluate((element) => {
      const style = getComputedStyle(element)
      return { display: style.display, columns: style.gridTemplateColumns, width: element.scrollWidth, client: element.clientWidth }
    })
    expect(layout.display).toBe('grid')
    expect(layout.columns.split(' ').length).toBe(2)
    expect(layout.width).toBeLessThanOrEqual(layout.client)
    await expect(page.getByRole('link', { name: /Accéder à l’application/ }).first()).toHaveAttribute('href', '/app')
    await expect(page.locator('meta[name="description"]')).toHaveAttribute('content', /collectionneurs de canettes/)
    await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href', 'https://stackmonsters.fr/')
  })

  test('navigation mobile : menu ouvrable, Tier List accessible et interaction fonctionnelle', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto('/')
    const toggle = page.getByRole('button', { name: 'Ouvrir le menu' })
    await expect(toggle).toBeVisible()
    await toggle.click()
    await expect(toggle).toHaveAttribute('aria-expanded', 'true')
    await page.getByRole('button', { name: 'Tier List' }).click()
    await expect(page).toHaveURL(/\/tier-list$/)
    await expect(page.getByRole('heading', { name: /Crée ta Tier List/ })).toBeVisible()
    await page.getByRole('button', { name: /Monster Original/ }).click()
    await expect(page.locator('.sv-tier-board')).toContainText('Original')
  })

  test('pages publiques directes : titres, canonical et confidentialité lisible', async ({ page }) => {
    await page.goto('/top-des-canettes')
    await expect(page.getByRole('heading', { name: /Top des canettes/ })).toBeVisible()
    await expect(page).toHaveTitle(/Sélection de canettes/)
    await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href', 'https://stackmonsters.fr/top-des-canettes')

    await page.goto('/a-propos')
    await expect(page.getByRole('heading', { name: /Une passion/ })).toBeVisible()
    await expect(page).toHaveTitle(/À propos de StackMonsters/)

    await page.goto('/confidentialite')
    await expect(page.getByRole('heading', { name: /Confidentialité.*mentions légales/ })).toBeVisible()
    await expect(page.getByText('contact@stackmonsters.fr').first()).toBeVisible()
    await expect(page).toHaveTitle(/Confidentialité & mentions légales/)
  })

  test('Tier List : classer, retirer et réinitialiser une canette', async ({ page }) => {
    await page.goto('/tier-list')
    await expect(page.getByRole('heading', { name: /Crée ta Tier List/ })).toBeVisible()
    await page.getByRole('button', { name: /Monster Original/ }).click()
    await expect(page.locator('.sv-tier-board')).toContainText('Original')
    await page.getByRole('button', { name: 'Retirer de la catégorie' }).click()
    await expect(page.locator('.sv-tier-board')).not.toContainText('Original')
    await page.getByRole('button', { name: 'Réinitialiser' }).click()
    await expect(page.locator('.sv-pool-grid')).toContainText('Original')
  })
})
