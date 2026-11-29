import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Animation de validation du scan (#51, Badge) : DOM minimal simulé (les tests tournent sous Node).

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
  classList: { add: (c: string) => void }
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
      classList: { add: (c: string) => void (e.className += ` ${c}`) },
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

let badge: typeof import('./badge')
let res: typeof import('./animationResultat')

beforeEach(async () => {
  vi.resetModules()
  badge = await import('./badge')
  res = await import('./animationResultat')
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const classes = (e: Element) => e.className.split(' ')
const textes = (e: Element, classe: string) => parClasse(e, classe).map((x) => x.textContent)
const racines = (corps: Element[]) => corps.map((e) => classes(e)[0])
const CADRE = { x: 50, y: 300, largeur: 300, hauteur: 150 }

describe('badge : joueurs', () => {
  it('résultat : une seule superposition sur <body>, décorative (aria-hidden), de 0,6 à 0,9 s', () => {
    const { corps } = dom()
    const el = badge.jouerBadge({ cas: 'nouvelle', cadre: CADRE }) as unknown as Element
    expect(corps).toEqual([el])
    expect(classes(el)[0]).toBe('anim-badge')
    expect(el.attributs['aria-hidden']).toBe('true')
    expect(badge.DUREE_BADGE).toBeGreaterThanOrEqual(600)
    expect(badge.DUREE_BADGE).toBeLessThanOrEqual(900)
  })

  it('déclenchement unique : un nouveau résultat remplace le précédent, sans retrait anticipé ensuite', () => {
    vi.useFakeTimers()
    const { corps } = dom()
    const premier = badge.jouerBadge({ cas: 'nouvelle', cadre: CADRE })
    vi.advanceTimersByTime(badge.DUREE_BADGE - 100)
    const second = badge.jouerBadge({ cas: 'doublon', cadre: CADRE })
    expect(corps).toEqual([second])
    expect(corps).not.toContain(premier)
    vi.advanceTimersByTime(200) // le minuteur du premier serait échu ici
    expect(corps).toEqual([second])
  })

  it('nettoyage du DOM : retiré une fois joué ; plus tôt en mouvement réduit', () => {
    vi.useFakeTimers()
    const { corps } = dom()
    badge.jouerBadge({ cas: 'nouvelle', cadre: CADRE })
    vi.advanceTimersByTime(badge.DUREE_BADGE)
    expect(corps).toHaveLength(1)
    vi.advanceTimersByTime(100)
    expect(corps).toHaveLength(0)
    const reduit = dom({ reduit: true })
    badge.jouerBadge({ cas: 'nouvelle', cadre: CADRE })
    expect(badge.DUREE_BADGE_REDUIT).toBeLessThan(badge.DUREE_BADGE)
    vi.advanceTimersByTime(badge.DUREE_BADGE_REDUIT + 100)
    expect(reduit.corps).toHaveLength(0)
  })

  it('sans DOM, sans options, ou si matchMedia lève une erreur : aucune erreur', () => {
    expect(badge.jouerBadge({ cas: 'nouvelle', cadre: CADRE })).toBeNull()
    const { corps } = dom()
    expect(badge.jouerBadge()).toBeNull()
    expect(corps).toHaveLength(0)
    vi.stubGlobal('window', {
      matchMedia: () => {
        throw new Error('non pris en charge')
      },
    })
    expect(classes(badge.jouerBadge({ cas: 'nouvelle', cadre: CADRE }) as unknown as Element)[0]).toBe('anim-badge')
  })

  it('amorce : les quatre coins partent du cadre de visée et se resserrent ; anneau au centre ; rien d’annoncé', () => {
    dom()
    const el = badge.jouerAmorceBadge({ cadre: CADRE }) as unknown as Element
    expect(classes(el)[0]).toBe('anim-amorce')
    const cadre = parClasse(el, 'badge-cadre')[0]
    expect(cadre.style).toMatchObject({ left: '50px', top: '300px', width: '300px', height: '150px' })
    expect(cadre.style['--rx']).toBe(`${(300 - badge.TAILLE_BADGE) / 2}px`)
    expect(cadre.style['--ry']).toBe(`${(150 - badge.TAILLE_BADGE) / 2}px`)
    expect(parClasse(el, 'badge-coin')).toHaveLength(4)
    expect(parClasse(el, 'amorce-anneau')[0].style).toMatchObject({ left: '200px', top: '375px' })
    for (const c of ['badge-coche', 'badge-question', 'badge-compte', 'badge-reflet']) expect(parClasse(el, c)).toHaveLength(0)
  })

  it('A nouvelle : pastille au centre du cadre, coche tracée et reflet', () => {
    dom()
    const el = badge.jouerBadge({ cas: 'nouvelle', cadre: CADRE }) as unknown as Element
    expect(classes(el)).toContain('badge-nouvelle')
    expect(parClasse(el, 'badge-pastille')[0].style).toMatchObject({ left: '200px', top: '375px' })
    expect(parClasse(el, 'badge-coin')).toHaveLength(0) // déjà resserrés par l'amorce
    expect(parClasse(el, 'badge-coche')[0].attributs.pathLength).toBe('1')
    expect(parClasse(el, 'badge-compte')).toHaveLength(0)
    expect(parClasse(el, 'badge-reflet')).toHaveLength(1)
  })

  it('B doublon : coche, puce « ×N » et reflet ; « Double » sans total, jamais un nombre inventé', () => {
    dom()
    const el = badge.jouerBadge({ cas: 'doublon', total: 2, cadre: CADRE }) as unknown as Element
    expect(classes(el)).toContain('badge-doublon')
    expect(parClasse(el, 'badge-coche')).toHaveLength(1)
    expect(textes(el, 'badge-compte')).toEqual(['×2'])
    expect(parClasse(el, 'badge-reflet')).toHaveLength(1)
    const sansTotal = badge.jouerBadge({ cas: 'doublon', total: null, cadre: CADRE }) as unknown as Element
    expect(textes(sansTotal, 'badge-compte')).toEqual(['Double'])
  })

  it('C inconnue : « ? », ni coche ni reflet', () => {
    dom()
    const el = badge.jouerBadge({ cas: 'inconnue', cadre: CADRE }) as unknown as Element
    expect(classes(el)).toContain('badge-inconnue')
    expect(textes(el, 'badge-question')).toEqual(['?'])
    expect(parClasse(el, 'badge-coche')).toHaveLength(0)
    expect(parClasse(el, 'badge-reflet')).toHaveLength(0)
  })

  it.each(['nouvelle', 'doublon', 'inconnue'] as const)('mouvement réduit (%s) : signe seul, sans coins ni reflet', (cas) => {
    dom({ reduit: true })
    const el = badge.jouerBadge({ cas, total: 2, cadre: CADRE }) as unknown as Element
    expect(classes(el).slice(0, 2)).toEqual(['anim-badge', 'anim-badge-reduit'])
    expect(parClasse(el, 'badge-reflet')).toHaveLength(0)
    expect(parClasse(el, cas === 'inconnue' ? 'badge-question' : 'badge-coche')).toHaveLength(1)
    const amorce = badge.jouerAmorceBadge({ cadre: CADRE }) as unknown as Element
    expect(classes(amorce)).toContain('anim-amorce-reduit')
    expect(parClasse(amorce, 'badge-coin')).toHaveLength(0)
    expect(parClasse(amorce, 'amorce-anneau')).toHaveLength(1)
  })
})

describe('enchaînement lecture → résultat (animationResultat)', () => {
  it('amorce de 1,2 s (décision d’Eleazar), animation complète d’environ 2 s, bien sous le plafond', () => {
    expect(res.AMORCE_MIN).toBe(1200)
    expect(res.AMORCE_MIN + badge.DUREE_BADGE).toBeLessThanOrEqual(2100)
    expect(res.AMORCE_MIN).toBeLessThan(res.PLAFOND_AMORCE)
    expect(res.PLAFOND_AMORCE).toBeLessThan(badge.DUREE_AMORCE_MAX)
  })

  it('lecture → amorce neutre aussitôt, cadre relevé sur l’écran caméra', () => {
    vi.useFakeTimers()
    const { corps } = dom({ rects: { '.camera .fenetre': { left: 50, top: 300, width: 300, height: 150 } } })
    res.amorcer()
    expect(racines(corps)).toEqual(['anim-amorce'])
    expect(corps[0].attributs['aria-hidden']).toBe('true')
    expect(parClasse(corps[0], 'badge-cadre')[0].style).toMatchObject({ left: '50px', top: '300px' })
  })

  it.each(['nouvelle', 'doublon', 'inconnue'] as const)(
    'réponse rapide (%s) : l’amorce reste AMORCE_MIN, puis le cas, au même endroit même caméra fermée',
    (cas) => {
      vi.useFakeTimers()
      const rects = { '.camera .fenetre': { left: 50, top: 300, width: 300, height: 150 } } as Record<string, Rect>
      const { corps } = dom({ rects })
      res.amorcer()
      delete rects['.camera .fenetre'] // l'écran caméra se ferme aussitôt le code lu
      vi.advanceTimersByTime(50)
      expect(res.conclure(cas, { total: 3 })).toBe(true)
      expect(racines(corps)).toEqual(['anim-amorce']) // rien d'annoncé avant AMORCE_MIN
      vi.advanceTimersByTime(res.AMORCE_MIN - 51)
      expect(racines(corps)).toEqual(['anim-amorce'])
      vi.advanceTimersByTime(1)
      const el = corps[1]
      expect(classes(corps[0])).toContain('anim-sortie') // fondu de l'amorce
      expect(classes(el)).toEqual(['anim-badge', `badge-${cas}`])
      expect(parClasse(el, 'badge-pastille')[0].style).toMatchObject({ left: '200px', top: '375px' })
      vi.advanceTimersByTime(200)
      expect(corps).toEqual([el])
      vi.advanceTimersByTime(1000)
      expect(corps).toHaveLength(0)
    },
  )

  it('réponse lente : l’amorce tourne jusqu’au résultat, puis le cas aussitôt', () => {
    vi.useFakeTimers()
    const { corps } = dom()
    res.amorcer()
    vi.advanceTimersByTime(2500)
    expect(racines(corps)).toEqual(['anim-amorce'])
    res.conclure('doublon', { total: 4 })
    expect(racines(corps)).toEqual(['anim-amorce', 'anim-badge'])
    expect(textes(corps[1], 'badge-compte')).toEqual(['×4'])
    vi.advanceTimersByTime(200)
    expect(racines(corps)).toEqual(['anim-badge'])
  })

  it('déclenchement unique : un seul résultat par lecture, rien sans lecture (saisie manuelle)', () => {
    vi.useFakeTimers()
    const { corps } = dom()
    expect(res.conclure('nouvelle')).toBe(false)
    expect(corps).toHaveLength(0)
    res.amorcer()
    expect(res.conclure('inconnue')).toBe(true)
    expect(res.conclure('nouvelle')).toBe(false) // ajout fait ensuite depuis le formulaire
    vi.advanceTimersByTime(res.AMORCE_MIN)
    expect(res.conclure('nouvelle')).toBe(false)
    vi.advanceTimersByTime(200)
    expect(racines(corps)).toEqual(['anim-badge'])
    expect(classes(corps[0])).toContain('badge-inconnue')
  })

  it('échec (hors ligne, Wiki injoignable, +1 refusé) : l’amorce s’efface, aucun cas annoncé', () => {
    vi.useFakeTimers()
    const { corps } = dom()
    res.amorcer()
    vi.advanceTimersByTime(1000)
    res.abandonner()
    vi.advanceTimersByTime(200)
    expect(corps).toHaveLength(0)
    expect(res.conclure('nouvelle')).toBe(false)
  })

  it.each([0, 1100])(
    'fermeture %i ms après la lecture, résultat déjà connu, avant la fin de l’amorce : rien n’est annoncé',
    (ms) => {
      vi.useFakeTimers()
      const { corps } = dom()
      res.amorcer()
      vi.advanceTimersByTime(50)
      res.conclure('nouvelle')
      vi.advanceTimersByTime(Math.max(0, ms - 50))
      res.abandonner()
      vi.advanceTimersByTime(res.PLAFOND_AMORCE)
      expect(corps).toHaveLength(0)
    },
  )

  it('réponse juste avant le plafond : le cas est joué aussitôt, l’amorce ne dépasse pas 6 s', () => {
    vi.useFakeTimers()
    const { corps } = dom()
    res.amorcer()
    vi.advanceTimersByTime(res.PLAFOND_AMORCE - 10)
    expect(res.conclure('doublon', { total: 2 })).toBe(true)
    expect(racines(corps)).toEqual(['anim-amorce', 'anim-badge'])
    vi.advanceTimersByTime(200)
    expect(racines(corps)).toEqual(['anim-badge'])
  })

  it('résultat qui n’arrive jamais : l’amorce s’efface au plafond', () => {
    vi.useFakeTimers()
    const { corps } = dom()
    res.amorcer()
    vi.advanceTimersByTime(res.PLAFOND_AMORCE - 1)
    expect(corps).toHaveLength(1)
    vi.advanceTimersByTime(200)
    expect(corps).toHaveLength(0)
    expect(res.conclure('nouvelle')).toBe(false)
  })

  it('nouvelle lecture pendant une attente : une seule amorce, l’ancien résultat prévu n’est pas joué', () => {
    vi.useFakeTimers()
    const { corps } = dom()
    res.amorcer()
    res.conclure('doublon')
    res.amorcer()
    vi.advanceTimersByTime(1000)
    expect(racines(corps)).toEqual(['anim-amorce'])
  })

  it('mouvement réduit : amorce et cas en fondu', () => {
    vi.useFakeTimers()
    const { corps } = dom({ reduit: true })
    res.amorcer()
    expect(classes(corps[0])).toContain('anim-amorce-reduit')
    res.conclure('nouvelle')
    vi.advanceTimersByTime(res.AMORCE_MIN)
    expect(classes(corps[1])).toContain('anim-badge-reduit')
  })
})
