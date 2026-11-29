import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Néon de validation (#51) : un DOM minimal simulé (les tests tournent sous Node, sans navigateur).

type Element = {
  className: string
  attributs: Record<string, string>
  enfants: Element[]
  setAttribute: (n: string, v: string) => void
  appendChild: (e: Element) => void
  remove: () => void
}

function dom({ reduit = false } = {}) {
  const corps: Element[] = []
  const media = vi.fn((requete: string) => ({ matches: reduit && requete.includes('reduce') }))
  vi.stubGlobal('window', { innerWidth: 400, innerHeight: 800, matchMedia: media })
  vi.stubGlobal('document', {
    body: { appendChild: (e: Element) => corps.push(e) },
    createElement: () => {
      const e: Element = {
        className: '',
        attributs: {},
        enfants: [],
        setAttribute: (n, v) => (e.attributs[n] = v),
        appendChild: (x) => e.enfants.push(x),
        remove: () => {
          const i = corps.indexOf(e)
          if (i >= 0) corps.splice(i, 1)
        },
      }
      return e
    },
  })
  return { corps, media }
}

let neon: typeof import('./neon')

beforeEach(async () => {
  vi.resetModules()
  neon = await import('./neon')
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('néon de validation', () => {
  it('encadre tout l’écran : les quatre bords (le bas en deux moitiés), les quatre coins et le halo', () => {
    const { corps } = dom()
    const el = neon.jouerNeon() as unknown as Element
    expect(corps).toEqual([el])
    expect(el.className).toBe('neon-validation')
    expect(el.enfants.map((e) => e.className)).toEqual([
      'neon-haut',
      'neon-coin-hg',
      'neon-coin-hd',
      'neon-cote-g',
      'neon-cote-d',
      'neon-coin-bg',
      'neon-coin-bd',
      'neon-bas-g',
      'neon-bas-d',
      'neon-halo',
    ])
  })

  it('décoratif : masqué aux lecteurs d’écran (l’annonce existante reste seule lue)', () => {
    dom()
    expect((neon.jouerNeon() as unknown as Element).attributs['aria-hidden']).toBe('true')
  })

  it('court (0,6 à 0,8 s) et retiré une fois joué, sans rester dans la page', () => {
    vi.useFakeTimers()
    const { corps } = dom()
    expect(neon.DUREE_NEON).toBeGreaterThanOrEqual(600)
    expect(neon.DUREE_NEON).toBeLessThanOrEqual(800)
    neon.jouerNeon()
    vi.advanceTimersByTime(neon.DUREE_NEON)
    expect(corps).toHaveLength(1)
    vi.advanceTimersByTime(100)
    expect(corps).toHaveLength(0)
  })

  it('jamais deux à la fois : un nouveau néon remplace le précédent, sans être retiré en avance ensuite', () => {
    vi.useFakeTimers()
    const { corps } = dom()
    const premier = neon.jouerNeon()
    vi.advanceTimersByTime(500)
    const second = neon.jouerNeon()
    expect(corps).toEqual([second])
    expect(corps).not.toContain(premier)
    // Le minuteur du premier ne retire pas le second.
    vi.advanceTimersByTime(400)
    expect(corps).toEqual([second])
  })

  it('mouvement réduit : liseré allumé puis éteint en fondu (classe dédiée), retiré plus tôt', () => {
    vi.useFakeTimers()
    const { corps, media } = dom({ reduit: true })
    const el = neon.jouerNeon() as unknown as Element
    expect(media).toHaveBeenCalledWith('(prefers-reduced-motion: reduce)')
    expect(el.className).toBe('neon-validation neon-reduit')
    expect(el.enfants).toHaveLength(neon.PIECES.length)
    expect(neon.DUREE_NEON_REDUIT).toBeLessThan(neon.DUREE_NEON)
    vi.advanceTimersByTime(neon.DUREE_NEON_REDUIT + 100)
    expect(corps).toHaveLength(0)
  })

  it('sans DOM, ou si matchMedia lève une erreur : aucune erreur, lecture non perturbée', () => {
    expect(neon.jouerNeon()).toBeNull()
    dom()
    vi.stubGlobal('window', {
      matchMedia: () => {
        throw new Error('non pris en charge')
      },
    })
    expect(neon.mouvementReduit()).toBe(false)
    expect(neon.jouerNeon()?.className).toBe('neon-validation')
  })
})
