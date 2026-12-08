import { expect, test } from '@playwright/test'

test.describe('site vitrine public', () => {
  test('accueil : présentation, accès application et emplacements photo', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 })
    await page.goto('/')
    await expect(page.getByRole('heading', { name: /Ta passion mérite/ })).toBeVisible()
    await expect(page.locator('.sv-photo-placeholder-hero')).toBeVisible()
    await expect(page.locator('.sv-screen-placeholder')).toHaveCount(2)
    await expect(page.getByRole('link', { name: /Accéder à l’application/ }).first()).toHaveAttribute('href', '/app')
    await expect(page.locator('meta[name="description"]')).toHaveAttribute('content', /collectionneurs de canettes/)
  })

  test('les pages publiques directes possèdent un titre et une URL canonique adaptés', async ({ page }) => {
    await page.goto('/top-des-canettes')
    await expect(page.getByRole('heading', { name: /Top des canettes/ })).toBeVisible()
    await expect(page).toHaveTitle(/Sélection de canettes/)
    await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href', /\/top-des-canettes$/)

    await page.goto('/a-propos')
    await expect(page.getByRole('heading', { name: /Une passion/ })).toBeVisible()
    await expect(page).toHaveTitle(/À propos de StackMonsters/)
  })

  test('la Tier List permet de classer une canette par toucher', async ({ page }) => {
    await page.goto('/tier-list')
    await expect(page.getByRole('heading', { name: /Crée ta Tier List/ })).toBeVisible()
    await page.getByRole('button', { name: /Monster Original/ }).click()
    await expect(page.locator('.sv-tier-board')).toContainText('Original')
  })
})
