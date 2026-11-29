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
    expect(el.className.split(' ')[0]).toBe(m().classe)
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
    expect(el.className.split(' ').slice(0, 2)).toEqual([m().classe, `${m().classe}-reduit`])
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
    expect(m().jouer()?.className.split(' ')[0]).toBe(m().classe)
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

  it('sans photo : silhouette générique seule ; « +1 · Nouvelle ! » affiché sur l’onglet', () => {
    dom()
    const el = pop.jouerPop() as unknown as Element
    expect(parClasse(el, 'pop-canette')[0].enfants.map((e) => e.balise)).toEqual(['svg'])
    expect(parClasse(el, 'pop-pastille')[0].enfants.map((e) => e.textContent)).toEqual(['+1', 'Nouvelle !'])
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
    expect(parClasse(el, 'pop-pastille')[0].style.left).toBe('120px')
  })

  it('sans barre du bas : vise la place habituelle de l’onglet (2e sur 5)', () => {
    dom()
    const el = pop.jouerPop() as unknown as Element
    expect(parClasse(el, 'pop-pastille')[0].style.left).toBe('120px')
    expect(parClasse(el, 'pop-pastille')[0].style.top).toBe('766px')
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

// ---------- Animations selon le RÉSULTAT du scan (#51) : A nouvelle, B doublon, C inconnue ----------

const classes = (e: Element) => e.className.split(' ')
const textes = (e: Element, classe: string) => parClasse(e, classe).map((x) => x.textContent)
const bouton = (r: Rect) => ({ getBoundingClientRect: () => r }) as unknown as globalThis.Element

describe('pop selon le résultat', () => {
  it('A nouvelle : photo, vol vers l’onglet Collection, pastille verte « +1 · Nouvelle ! »', () => {
    dom()
    const el = pop.jouerPop({ cas: 'nouvelle', photo: '/images/demo.webp' }) as unknown as Element
    expect(classes(el)).toContain('pop-nouvelle')
    expect(parClasse(el, 'pop-photo')[0].src).toBe('/images/demo.webp')
    expect(parClasse(el, 'pop-double')).toHaveLength(0)
    expect(el.style['--dx']).toBeDefined()
    expect(parClasse(el, 'pop-pastille')[0].enfants.map((e) => e.textContent)).toEqual(['+1', 'Nouvelle !'])
  })

  it('B doublon : deux canettes (dédoublement) avec la photo, pastille « ×N · Double » au total donné', () => {
    dom()
    const el = pop.jouerPop({ cas: 'doublon', photo: 'blob:p', total: 3 }) as unknown as Element
    expect(classes(el)).toContain('pop-doublon')
    expect(parClasse(el, 'pop-double')).toHaveLength(1)
    expect(parClasse(el, 'pop-photo').map((e) => e.src)).toEqual(['blob:p', 'blob:p'])
    expect(parClasse(el, 'pop-pastille')[0].enfants.map((e) => e.textContent)).toEqual(['×3', 'Double'])
    expect(el.style['--dy']).toBeDefined()
  })

  it('B doublon sans total connu : « Double », jamais un nombre inventé', () => {
    dom()
    const el = pop.jouerPop({ cas: 'doublon' }) as unknown as Element
    expect(parClasse(el, 'pop-pastille')[0].enfants[0].textContent).toBe('Double')
  })

  it('C inconnue : silhouette « ? », sans photo, sans pastille ni vol vers la collection ; anneau sur le bouton', () => {
    dom()
    const el = pop.jouerPop({
      cas: 'inconnue',
      photo: 'blob:ignoree',
      invitation: bouton({ left: 16, top: 600, width: 368, height: 50 }),
    }) as unknown as Element
    expect(classes(el)).toContain('pop-inconnue')
    expect(textes(el, 'pop-question')).toEqual(['?'])
    expect(parClasse(el, 'pop-photo')).toHaveLength(0)
    expect(parClasse(el, 'pop-pastille')).toHaveLength(0)
    expect(parClasse(el, 'pop-onglet')).toHaveLength(0)
    expect(el.style['--dx']).toBeUndefined()
    const invite = parClasse(el, 'pop-invite')[0]
    expect(invite.style).toMatchObject({ left: '200px', top: '625px', width: '384px', height: '66px' })
  })

  it('C inconnue sans bouton « Ajouter au Wiki » à l’écran : aucun anneau', () => {
    dom()
    const el = pop.jouerPop({ cas: 'inconnue' }) as unknown as Element
    expect(parClasse(el, 'pop-invite')).toHaveLength(0)
  })

  it('nettoyage selon le cas : C dure un peu plus (balancement), retiré ensuite', () => {
    vi.useFakeTimers()
    const { corps } = dom()
    pop.jouerPop({ cas: 'inconnue' })
    vi.advanceTimersByTime(pop.DUREE_POP_INCONNUE)
    expect(corps).toHaveLength(1)
    vi.advanceTimersByTime(100)
    expect(corps).toHaveLength(0)
    expect(pop.DUREE_POP_INCONNUE).toBeLessThanOrEqual(1000)
  })

  it.each(['nouvelle', 'doublon', 'inconnue'] as const)('mouvement réduit (%s) : fondu court, même contenu', (cas) => {
    vi.useFakeTimers()
    const { corps } = dom({ reduit: true })
    const el = pop.jouerPop({ cas, total: 2 }) as unknown as Element
    expect(classes(el)).toEqual(['anim-pop', 'anim-pop-reduit', `pop-${cas}`])
    vi.advanceTimersByTime(pop.DUREE_POP_REDUIT + 100)
    expect(corps).toHaveLength(0)
  })
})

describe('badge selon le résultat', () => {
  it('A nouvelle : coins, coche tracée et reflet', () => {
    dom()
    const el = badge.jouerBadge({ cas: 'nouvelle' }) as unknown as Element
    expect(classes(el)).toContain('badge-nouvelle')
    expect(parClasse(el, 'badge-coin')).toHaveLength(4)
    expect(parClasse(el, 'badge-coche')).toHaveLength(1)
    expect(parClasse(el, 'badge-compte')).toHaveLength(0)
    expect(parClasse(el, 'badge-reflet')).toHaveLength(1)
  })

  it('B doublon : même mouvement, coche, puce « ×N » et reflet', () => {
    dom()
    const el = badge.jouerBadge({ cas: 'doublon', total: 2 }) as unknown as Element
    expect(classes(el)).toContain('badge-doublon')
    expect(parClasse(el, 'badge-coin')).toHaveLength(4)
    expect(parClasse(el, 'badge-coche')).toHaveLength(1)
    expect(textes(el, 'badge-compte')).toEqual(['×2'])
    expect(parClasse(el, 'badge-reflet')).toHaveLength(1)
  })

  it('C inconnue : « ? », ni coche ni reflet', () => {
    dom()
    const el = badge.jouerBadge({ cas: 'inconnue' }) as unknown as Element
    expect(classes(el)).toContain('badge-inconnue')
    expect(textes(el, 'badge-question')).toEqual(['?'])
    expect(parClasse(el, 'badge-coche')).toHaveLength(0)
    expect(parClasse(el, 'badge-reflet')).toHaveLength(0)
  })

  it('après une amorce (suite) : les coins ne sont pas rejoués', () => {
    dom()
    const el = badge.jouerBadge({ cas: 'nouvelle', suite: true }) as unknown as Element
    expect(classes(el)).toContain('badge-suite')
    expect(parClasse(el, 'badge-coin')).toHaveLength(0)
    expect(parClasse(el, 'badge-coche')).toHaveLength(1)
  })

  it.each(['nouvelle', 'doublon', 'inconnue'] as const)('mouvement réduit (%s) : signe seul, sans coins ni reflet', (cas) => {
    dom({ reduit: true })
    const el = badge.jouerBadge({ cas, total: 2 }) as unknown as Element
    expect(classes(el).slice(0, 2)).toEqual(['anim-badge', 'anim-badge-reduit'])
    expect(parClasse(el, 'badge-coin')).toHaveLength(0)
    expect(parClasse(el, 'badge-reflet')).toHaveLength(0)
    expect(parClasse(el, cas === 'inconnue' ? 'badge-question' : 'badge-coche')).toHaveLength(1)
  })
})

describe('enchaînement lecture → résultat (animationResultat)', () => {
  let res: typeof import('./animationResultat')
  beforeEach(async () => {
    res = await import('./animationResultat')
  })

  const racines = (corps: Element[]) => corps.map((e) => classes(e)[0])

  it.each(['pop', 'badge'] as const)('%s : réponse rapide → animation du cas directement, sans amorce', (style) => {
    vi.useFakeTimers()
    const { corps } = dom()
    res.amorcer(style)
    vi.advanceTimersByTime(res.DELAI_AMORCE - 50)
    expect(corps).toHaveLength(0) // rien d'annoncé avant le résultat
    const el = res.conclure('nouvelle') as unknown as Element
    expect(racines(corps)).toEqual([`anim-${style}`])
    expect(classes(el)).not.toContain('badge-suite')
    vi.advanceTimersByTime(1000)
    expect(corps).toHaveLength(0)
  })

  it.each(['pop', 'badge'] as const)('%s : réponse lente → amorce neutre à 400 ms, puis le cas (fondu de l’amorce)', (style) => {
    vi.useFakeTimers()
    const { corps } = dom()
    res.amorcer(style)
    vi.advanceTimersByTime(res.DELAI_AMORCE)
    expect(racines(corps)).toEqual(['anim-amorce'])
    expect(corps[0].attributs['aria-hidden']).toBe('true')
    // L'amorce n'annonce rien : ni coche, ni pastille, ni « ? ».
    for (const c of ['badge-coche', 'pop-pastille', 'pop-question', 'badge-question']) expect(parClasse(corps[0], c)).toHaveLength(0)
    const amorce = corps[0]
    const el = res.conclure('doublon', { total: 4 }) as unknown as Element
    expect(classes(amorce)).toContain('anim-sortie')
    if (style === 'badge') expect(classes(el)).toContain('badge-suite')
    vi.advanceTimersByTime(200)
    expect(corps).toEqual([el]) // amorce retirée après son fondu
    vi.advanceTimersByTime(1000)
    expect(corps).toHaveLength(0)
  })

  it('déclenchement unique : un seul résultat par lecture, rien sans lecture', () => {
    const { corps } = dom()
    expect(res.conclure('nouvelle')).toBeNull() // code saisi à la main, ou néon choisi
    res.amorcer('pop')
    expect(res.enAttente()).toBe(true)
    expect(res.conclure('inconnue')).not.toBeNull()
    expect(res.enAttente()).toBe(false)
    expect(res.conclure('nouvelle')).toBeNull() // ajout fait ensuite depuis le formulaire : pas d'animation de scan
    expect(corps).toHaveLength(1)
  })

  it('échec (hors ligne, Wiki injoignable, +1 refusé) : l’amorce s’efface, aucun cas annoncé', () => {
    vi.useFakeTimers()
    const { corps } = dom()
    res.amorcer('badge')
    vi.advanceTimersByTime(res.DELAI_AMORCE + 10)
    expect(corps).toHaveLength(1)
    res.abandonner()
    vi.advanceTimersByTime(200)
    expect(corps).toHaveLength(0)
    expect(res.conclure('nouvelle')).toBeNull()
  })

  it('échec avant 400 ms : jamais d’amorce', () => {
    vi.useFakeTimers()
    const { corps } = dom()
    res.amorcer('pop')
    res.abandonner()
    vi.advanceTimersByTime(5000)
    expect(corps).toHaveLength(0)
  })

  it('résultat qui n’arrive jamais : l’amorce s’efface au plafond', () => {
    vi.useFakeTimers()
    const { corps } = dom()
    res.amorcer('pop')
    vi.advanceTimersByTime(res.PLAFOND_AMORCE - 1)
    expect(corps).toHaveLength(1)
    vi.advanceTimersByTime(200)
    expect(corps).toHaveLength(0)
    expect(res.enAttente()).toBe(false)
  })

  it('nouvelle lecture pendant une attente : l’attente précédente est remplacée, une seule amorce', () => {
    vi.useFakeTimers()
    const { corps } = dom()
    res.amorcer('pop')
    vi.advanceTimersByTime(res.DELAI_AMORCE + 10)
    res.amorcer('pop')
    vi.advanceTimersByTime(res.DELAI_AMORCE + 200)
    expect(racines(corps)).toEqual(['anim-amorce'])
  })

  it('mouvement réduit : amorce et cas en fondu', () => {
    vi.useFakeTimers()
    const { corps } = dom({ reduit: true })
    res.amorcer('pop')
    vi.advanceTimersByTime(res.DELAI_AMORCE)
    expect(classes(corps[0])).toContain('anim-amorce-reduit')
    const el = res.conclure('nouvelle') as unknown as Element
    expect(classes(el)).toContain('anim-pop-reduit')
  })

  it('réglage de Preview : seuls « pop » et « badge » sont reconnus ; stockage bloqué → néon', () => {
    const valeurs: Record<string, string> = {}
    vi.stubGlobal('localStorage', { getItem: (k: string) => valeurs[k] ?? null })
    expect(res.styleAnimationScan()).toBeNull()
    valeurs[res.CLE_STYLE] = 'badge'
    expect(res.styleAnimationScan()).toBe('badge')
    valeurs[res.CLE_STYLE] = 'autre'
    expect(res.styleAnimationScan()).toBeNull()
    vi.stubGlobal('localStorage', {
      getItem: () => {
        throw new Error('bloqué')
      },
    })
    expect(res.styleAnimationScan()).toBeNull()
  })
})
