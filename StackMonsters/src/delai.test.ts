import { afterEach, describe, expect, it, vi } from 'vitest'
import { avecDelai, reessayer } from './delai'

afterEach(() => vi.useRealTimers())

describe('avecDelai', () => {
  it('rend la réponse arrivée à temps', async () => {
    await expect(avecDelai(Promise.resolve('accueil'), 3000, null)).resolves.toBe('accueil')
  })

  it('continue sans réponse au-delà du délai, et ignore la réponse tardive', async () => {
    vi.useFakeTimers()
    let repondre: (v: string) => void = () => {}
    const lente = new Promise<string>((r) => (repondre = r))
    const resultat = avecDelai(lente, 3000, null)
    await vi.advanceTimersByTimeAsync(3000)
    await expect(resultat).resolves.toBeNull()
    repondre('trop tard')
    await expect(resultat).resolves.toBeNull()
  })

  it('rend le secours en cas d’erreur', async () => {
    await expect(avecDelai(Promise.reject(new Error('réseau')), 3000, null)).resolves.toBeNull()
  })
})

describe('reessayer (D-10)', () => {
  it('réessaie après un échec, avec une pause qui double, puis rend le résultat', async () => {
    vi.useFakeTimers()
    try {
      let appels = 0
      const appel = () => (++appels < 3 ? Promise.reject(new Error('réseau')) : Promise.resolve('ok'))
      const resultat = reessayer(appel, { pause: 100 })
      await vi.advanceTimersByTimeAsync(99)
      expect(appels).toBe(1)
      await vi.advanceTimersByTimeAsync(1)
      expect(appels).toBe(2)
      await vi.advanceTimersByTimeAsync(200) // 2e pause : 200 ms
      await expect(resultat).resolves.toBe('ok')
      expect(appels).toBe(3)
    } finally {
      vi.useRealTimers()
    }
  })

  it('rejette avec la dernière erreur après le dernier essai', async () => {
    let appels = 0
    const appel = () => Promise.reject(new Error(`échec ${++appels}`))
    await expect(reessayer(appel, { essais: 2, pause: 0 })).rejects.toThrow('échec 2')
    expect(appels).toBe(2)
  })

  it('abandonne tout de suite si l’erreur le demande (session refusée)', async () => {
    let appels = 0
    const appel = () => (appels++, Promise.reject(new Error('401')))
    await expect(reessayer(appel, { pause: 0, abandonner: () => true })).rejects.toThrow('401')
    expect(appels).toBe(1)
  })
})
