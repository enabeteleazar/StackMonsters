import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Onde de validation (#51) : un DOM minimal simulé (les tests tournent sous Node, sans navigateur).

type Element = {
  className: string
  style: Record<string, string>
  attributs: Record<string, string>
  setAttribute: (n: string, v: string) => void
  remove: () => void
}

function dom({ reduit = false, largeur = 400, hauteur = 800 } = {}) {
  const enfants: Element[] = []
  const media = vi.fn((requete: string) => ({ matches: reduit && requete.includes('reduce') }))
  vi.stubGlobal('window', { innerWidth: largeur, innerHeight: hauteur, matchMedia: media })
  vi.stubGlobal('document', {
    body: { appendChild: (e: Element) => enfants.push(e) },
    createElement: () => {
      const e: Element = {
        className: '',
        style: {},
        attributs: {},
        setAttribute: (n, v) => (e.attributs[n] = v),
        remove: () => {
          const i = enfants.indexOf(e)
          if (i >= 0) enfants.splice(i, 1)
        },
      }
      return e
    },
  })
  return { enfants, media }
}

const cadre = (left: number, top: number, width: number, height: number) =>
  ({ getBoundingClientRect: () => ({ left, top, width, height }) }) as unknown as globalThis.Element

let onde: typeof import('./onde')

beforeEach(async () => {
  vi.resetModules()
  onde = await import('./onde')
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('onde de validation', () => {
  it('part du centre de l’image caméra et couvre tout l’écran', () => {
    const { enfants } = dom({ largeur: 400, hauteur: 800 })
    const el = onde.jouerOnde(cadre(0, 0, 400, 800))
    expect(enfants).toHaveLength(1)
    expect(el?.className).toBe('onde-validation')
    // Centre (200, 400) ; rayon jusqu'au coin : √(200² + 400²) ≈ 447,2 → 448.
    expect(el?.style).toMatchObject({ left: '-248px', top: '-48px', width: '896px', height: '896px' })
  })

  it('suit le centre de l’image même décalée ; sans image mesurable, le centre de l’écran', () => {
    const { enfants } = dom({ largeur: 400, hauteur: 800 })
    const decalee = onde.jouerOnde(cadre(0, 100, 400, 200))
    // Centre (200, 200) : coin le plus loin (0, 800) → √(200² + 600²) ≈ 632,5 → 633.
    expect(decalee?.style).toMatchObject({ left: '-433px', top: '-433px', width: '1266px' })
    const ecran = onde.jouerOnde(null)
    expect(ecran?.style).toMatchObject({ left: '-248px', top: '-48px' })
    expect(enfants).toHaveLength(1)
  })

  it('décorative : masquée aux lecteurs d’écran (l’annonce existante reste seule lue)', () => {
    dom()
    expect((onde.jouerOnde() as unknown as Element).attributs['aria-hidden']).toBe('true')
  })

  it('retirée une fois jouée (~0,45 s), sans rester dans la page', () => {
    vi.useFakeTimers()
    const { enfants } = dom()
    onde.jouerOnde()
    vi.advanceTimersByTime(onde.DUREE_ONDE)
    expect(enfants).toHaveLength(1)
    vi.advanceTimersByTime(100)
    expect(enfants).toHaveLength(0)
  })

  it('jamais deux à la fois : une nouvelle onde remplace la précédente, sans la retirer en avance ensuite', () => {
    vi.useFakeTimers()
    const { enfants } = dom()
    const premiere = onde.jouerOnde()
    vi.advanceTimersByTime(300)
    const seconde = onde.jouerOnde()
    expect(enfants).toEqual([seconde])
    expect(enfants).not.toContain(premiere)
    // Le minuteur de la première ne retire pas la seconde.
    vi.advanceTimersByTime(300)
    expect(enfants).toEqual([seconde])
  })

  it('mouvement réduit : simple fondu vert plein écran, sans géométrie ni agrandissement, retiré plus tôt', () => {
    vi.useFakeTimers()
    const { enfants, media } = dom({ reduit: true })
    const el = onde.jouerOnde(cadre(0, 0, 400, 800))
    expect(media).toHaveBeenCalledWith('(prefers-reduced-motion: reduce)')
    expect(el?.className).toBe('onde-validation onde-reduite')
    expect(el?.style).toEqual({})
    expect(onde.DUREE_FLASH).toBeLessThan(onde.DUREE_ONDE)
    vi.advanceTimersByTime(onde.DUREE_FLASH + 100)
    expect(enfants).toHaveLength(0)
  })

  it('sans DOM, ou si matchMedia lève une erreur : aucune erreur, lecture non perturbée', () => {
    expect(onde.jouerOnde()).toBeNull()
    dom()
    vi.stubGlobal('window', {
      innerWidth: 400,
      innerHeight: 800,
      matchMedia: () => {
        throw new Error('non pris en charge')
      },
    })
    expect(onde.mouvementReduit()).toBe(false)
    expect(onde.jouerOnde()?.className).toBe('onde-validation')
  })
})
