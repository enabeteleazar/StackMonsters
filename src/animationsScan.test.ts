import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Prototypes d'animation de validation du scan (#51) : DOM minimal simulé (les tests tournent sous Node).

type Element = {
  balise: string
  className: string
  textContent: string
  src?: string
  attributs: Record<string, string>
  style: { [n: string]: unknown; setProperty: (n: string, v: string) => void }
  enfants: Element[]
  setAttribute: (n: string, v: string) => void
  appendChild: (e: Element) => void
  remove: () => void
}

type Rect = { left: number; top: number; width: number; height: number }

function dom({ reduit = false, rects = {} as Record<string, Rect> } = {}) {
  const corps: Element[] = []
  const media = vi.fn((requete: string) => ({ matches: reduit && requete.includes('reduce') }))
  vi.stubGlobal('window', { innerWidth: 400, innerHeight: 800, matchMedia: media })
  const creer = (balise: string) => {
    const style = {} as Element['style']
    style.setProperty = (n: string, v: string) => {
      style[n] = v
    }
    const e: Element = {
      balise,
      className: '',
      textContent: '',
      attributs: {},
      style,
      enfants: [],
      setAttribute: (n, v) => {
        e.attributs[n] = v
        if (n === 'class') e.className = v // comme un élément SVG
      },
      appendChild: (x) => e.enfants.push(x),
      remove: () => {
        const i = corps.indexOf(e)
        if (i >= 0) corps.splice(i, 1)
      },
    }
    return e
  }
  vi.stubGlobal('document', {
    body: { appendChild: (e: Element) => corps.push(e) },
    createElement: creer,
    createElementNS: (_ns: string, balise: string) => creer(balise),
    querySelector: (selecteur: string) => {
      const r = rects[selecteur]
      return r ? { getBoundingClientRect: () => r } : null
    },
  })
  return { corps, media }
}

/** Tous les descendants d'un élément. */
const tous = (e: Element): Element[] => e.enfants.flatMap((x) => [x, ...tous(x)])
const parClasse = (e: Element, classe: string) => tous(e).filter((x) => x.className.split(' ').includes(classe))

let pop: typeof import('./pop')
let eclab: typeof import('./eclaboussure')
let badge: typeof import('./badge')

beforeEach(async () => {
  vi.resetModules()
  pop = await import('./pop')
  eclab = await import('./eclaboussure')
  badge = await import('./badge')
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const modules = () => [
  { nom: 'pop', classe: 'anim-pop', jouer: () => pop.jouerPop(), duree: pop.DUREE_POP, reduite: pop.DUREE_POP_REDUIT },
  {
    nom: 'éclaboussure',
    classe: 'anim-eclab',
    jouer: () => eclab.jouerEclaboussure(),
    duree: eclab.DUREE_ECLABOUSSURE,
    reduite: eclab.DUREE_ECLABOUSSURE_REDUIT,
  },
  { nom: 'badge', classe: 'anim-badge', jouer: () => badge.jouerBadge(), duree: badge.DUREE_BADGE, reduite: badge.DUREE_BADGE_REDUIT },
]

describe.each([0, 1, 2])('socle commun des animations (module %i)', (i) => {
  const m = () => modules()[i]

  it('une seule superposition sur <body>, décorative (aria-hidden), de 0,6 à 0,9 s', () => {
    const { corps } = dom()
    const el = m().jouer() as unknown as Element
    expect(corps).toEqual([el])
    expect(el.className).toBe(m().classe)
    expect(el.attributs['aria-hidden']).toBe('true')
    expect(m().duree).toBeGreaterThanOrEqual(600)
    expect(m().duree).toBeLessThanOrEqual(900)
  })

  it('déclenchement unique : une nouvelle lecture remplace la précédente, sans retrait anticipé ensuite', () => {
    vi.useFakeTimers()
    const { corps } = dom()
    const premier = m().jouer()
    vi.advanceTimersByTime(m().duree - 100)
    const second = m().jouer()
    expect(corps).toEqual([second])
    expect(corps).not.toContain(premier)
    vi.advanceTimersByTime(200) // le minuteur du premier serait échu ici
    expect(corps).toEqual([second])
  })

  it('nettoyage du DOM : l’élément est retiré une fois l’animation jouée', () => {
    vi.useFakeTimers()
    const { corps } = dom()
    m().jouer()
    vi.advanceTimersByTime(m().duree)
    expect(corps).toHaveLength(1)
    vi.advanceTimersByTime(100)
    expect(corps).toHaveLength(0)
  })

  it('mouvement réduit : classe dédiée, fondu plus court, retiré plus tôt', () => {
    vi.useFakeTimers()
    const { corps, media } = dom({ reduit: true })
    const el = m().jouer() as unknown as Element
    expect(media).toHaveBeenCalledWith('(prefers-reduced-motion: reduce)')
    expect(el.className).toBe(`${m().classe} ${m().classe}-reduit`)
    expect(m().reduite).toBeLessThan(m().duree)
    vi.advanceTimersByTime(m().reduite + 100)
    expect(corps).toHaveLength(0)
  })

  it('sans DOM, ou si matchMedia lève une erreur : aucune erreur, lecture non perturbée', () => {
    expect(m().jouer()).toBeNull()
    dom()
    vi.stubGlobal('window', {
      matchMedia: () => {
        throw new Error('non pris en charge')
      },
    })
    expect(m().jouer()?.className).toBe(m().classe)
  })
})

describe('canette qui pop', () => {
  it('photo connue : l’image est posée sur la silhouette (qui reste visible tant qu’elle n’est pas décodée)', () => {
    dom()
    const el = pop.jouerPop({ photo: 'blob:photo' }) as unknown as Element
    const canette = parClasse(el, 'pop-canette')[0]
    expect(canette.enfants.map((e) => e.balise)).toEqual(['svg', 'img'])
    expect(canette.enfants[1].src).toBe('blob:photo')
  })

  it('sans photo : silhouette générique seule ; « +1 » affiché sur l’onglet', () => {
    dom()
    const el = pop.jouerPop() as unknown as Element
    expect(parClasse(el, 'pop-canette')[0].enfants.map((e) => e.balise)).toEqual(['svg'])
    expect(parClasse(el, 'pop-plus')[0].textContent).toBe('+1')
  })

  it('part du cadre de visée et vise l’onglet Collection de la barre du bas', () => {
    dom({
      rects: {
        '.camera .fenetre': { left: 50, top: 300, width: 300, height: 150 },
        '.nav-bas [data-onglet="collection"]': { left: 80, top: 740, width: 80, height: 60 },
      },
    })
    const el = pop.jouerPop() as unknown as Element
    // Départ (200, 375), arrivée (120, 770).
    expect(el.style['--dx']).toBe('-80px')
    expect(el.style['--dy']).toBe('395px')
    expect(parClasse(el, 'pop-plus')[0].style.left).toBe('120px')
  })

  it('sans barre du bas : vise la place habituelle de l’onglet (2e sur 5)', () => {
    dom()
    const el = pop.jouerPop() as unknown as Element
    expect(parClasse(el, 'pop-plus')[0].style.left).toBe('120px')
    expect(parClasse(el, 'pop-plus')[0].style.top).toBe('766px')
  })
})

describe('éclaboussure énergie', () => {
  it('nombre de particules borné : 16 gouttes, 10 bulles, un jet', () => {
    dom()
    const el = eclab.jouerEclaboussure() as unknown as Element
    expect(parClasse(el, 'ecl-goutte')).toHaveLength(eclab.NB_GOUTTES)
    expect(parClasse(el, 'ecl-bulle')).toHaveLength(eclab.NB_BULLES)
    expect(parClasse(el, 'ecl-jet')).toHaveLength(1)
    expect(tous(el).length).toBeLessThanOrEqual(50)
  })

  const ms = (v: string) => Math.round(parseFloat(v) * 1000)

  it('trajectoires : gouttes vers le haut puis retombée, toutes finies dans la durée annoncée', () => {
    for (const hasard of [() => 0, () => 0.999, Math.random]) {
      for (let i = 0; i < eclab.NB_GOUTTES; i++) {
        const g = eclab.tirerGoutte(i, hasard)
        expect(parseFloat(g['--h'])).toBeLessThan(0)
        expect(ms(g['--t']) + ms(g['--d'])).toBeLessThanOrEqual(eclab.DUREE_ECLABOUSSURE)
      }
      for (let i = 0; i < eclab.NB_BULLES; i++) {
        const b = eclab.tirerBulle(i, hasard)
        expect(parseFloat(b['--dy'])).toBeLessThan(0)
        expect(ms(b['--t']) + ms(b['--d'])).toBeLessThanOrEqual(eclab.DUREE_ECLABOUSSURE)
      }
    }
  })

  it('mouvement réduit : un halo seul, aucune particule', () => {
    dom({ reduit: true })
    const el = eclab.jouerEclaboussure() as unknown as Element
    expect(tous(el).map((e) => e.className)).toEqual(['ecl-origine', 'ecl-halo'])
  })
})

describe('badge de validation', () => {
  it('les quatre coins partent du cadre de visée et se resserrent sur le carré central', () => {
    dom({ rects: { '.camera .fenetre': { left: 50, top: 300, width: 300, height: 150 } } })
    const el = badge.jouerBadge() as unknown as Element
    const cadre = parClasse(el, 'badge-cadre')[0]
    expect(cadre.style).toMatchObject({ left: '50px', top: '300px', width: '300px', height: '150px' })
    expect(cadre.style['--rx']).toBe(`${(300 - badge.TAILLE_BADGE) / 2}px`)
    expect(cadre.style['--ry']).toBe(`${(150 - badge.TAILLE_BADGE) / 2}px`)
    expect(parClasse(el, 'badge-coin')).toHaveLength(4)
    expect(parClasse(el, 'badge-coche')[0].attributs.pathLength).toBe('1')
    expect(parClasse(el, 'badge-reflet')).toHaveLength(1)
  })

  it('mouvement réduit : pastille et coche seules, sans coins ni reflet', () => {
    dom({ reduit: true })
    const el = badge.jouerBadge() as unknown as Element
    expect(parClasse(el, 'badge-coin')).toHaveLength(0)
    expect(parClasse(el, 'badge-reflet')).toHaveLength(0)
    expect(parClasse(el, 'badge-coche')).toHaveLength(1)
  })
})
