import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Réglages de la caméra et retour à la lecture (#47), avec des pistes vidéo simulées :
// téléphone Android complet (lampe, zoom, mise au point), iPhone sans réglage, navigateur sans getCapabilities.

type Reglages = Record<string, unknown>

function piste(capacites: Reglages | null) {
  const reglages: Reglages = {}
  const p = {
    reglages,
    stop: vi.fn(),
    getSettings: () => ({ ...reglages }),
    applyConstraints: vi.fn(async (c: MediaTrackConstraints) => {
      for (const jeu of c.advanced ?? []) Object.assign(reglages, jeu)
    }),
    ...(capacites ? { getCapabilities: () => capacites } : {}),
  }
  return p
}

const ANDROID = { torch: true, zoom: { min: 1, max: 8, step: 0.1 }, focusMode: ['manual', 'single-shot', 'continuous'] }
const IPHONE = { facingMode: ['environment'], width: { min: 1, max: 4032 } }

let scanner: typeof import('./scanner')

beforeEach(async () => {
  // Le bip est gardé au niveau du module : chaque test repart d'un module neuf.
  vi.resetModules()
  scanner = await import('./scanner')
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('détection des capacités', () => {
  it('Android : lampe, zoom ×1 / ×2 et mise au point continue', () => {
    expect(scanner.lireCapacites(piste(ANDROID))).toEqual({ lampe: true, zoom: [1, 2], miseAuPoint: true })
  })

  it('iPhone sans lampe ni zoom : rien à proposer', () => {
    expect(scanner.lireCapacites(piste(IPHONE))).toEqual(scanner.AUCUNE_CAPACITE)
  })

  it('navigateur sans getCapabilities, ou qui lève une erreur : rien à proposer', () => {
    expect(scanner.lireCapacites(piste(null))).toEqual(scanner.AUCUNE_CAPACITE)
    const fautive = { ...piste(null), getCapabilities: () => { throw new Error('non') } }
    expect(scanner.lireCapacites(fautive)).toEqual(scanner.AUCUNE_CAPACITE)
    expect(scanner.lireCapacites(undefined)).toEqual(scanner.AUCUNE_CAPACITE)
  })

  it('lampe seule, sans zoom', () => {
    expect(scanner.lireCapacites(piste({ torch: true }))).toEqual({ lampe: true, zoom: [], miseAuPoint: false })
    expect(scanner.lireCapacites(piste({ torch: [false, true] })).lampe).toBe(true)
    expect(scanner.lireCapacites(piste({ torch: false })).lampe).toBe(false)
  })

  it('zoom seul, sans lampe ; zoom trop faible ou absurde ignoré', () => {
    expect(scanner.lireCapacites(piste({ zoom: { min: 1, max: 5, step: 0.5 } }))).toEqual({ lampe: false, zoom: [1, 2], miseAuPoint: false })
    expect(scanner.niveauxZoom({ min: 1, max: 1.6, step: 0.1 })).toEqual([1, 1.6])
    expect(scanner.niveauxZoom({ min: 1, max: 1.1, step: 0.1 })).toEqual([])
    expect(scanner.niveauxZoom({ min: 1, max: 1 })).toEqual([])
    expect(scanner.niveauxZoom({ min: 'a', max: 2 })).toEqual([])
    expect(scanner.niveauxZoom(undefined)).toEqual([])
  })

  it('piste sans applyConstraints : rien de réglable, même si annoncé', () => {
    const p = { stop: () => {}, getCapabilities: () => ANDROID }
    expect(scanner.lireCapacites(p)).toEqual({ lampe: false, zoom: [], miseAuPoint: true })
  })
})

describe('confirmation de lecture', () => {
  it('une seule vibration et un seul son par lecture confirmée, même si le code reste dans le cadre', () => {
    const surCode = vi.fn()
    const retour = vi.fn()
    const confirmer = scanner.confirmateur(surCode, retour)
    const resultats = ['3017620422003', '3017620422003', '3017620422003', '3017620422003', '5449000000996'].map(confirmer)
    expect(resultats).toEqual([false, true, true, true, true])
    expect(retour).toHaveBeenCalledTimes(1)
    expect(surCode).toHaveBeenCalledTimes(1)
    expect(surCode).toHaveBeenCalledWith('3017620422003')
  })

  it('des lectures qui changent ne confirment rien', () => {
    const retour = vi.fn()
    const confirmer = scanner.confirmateur(vi.fn(), retour)
    ;['3017620422003', '5449000000996', '3017620422003'].forEach(confirmer)
    expect(retour).not.toHaveBeenCalled()
  })
})

type Simulation = {
  /** État pris par le contexte audio une fois la caméra ouverte (Safari : « interrupted »). */
  etatApresCamera?: string
  /** resume() sans réponse, comme Safari hors geste. */
  relanceMuette?: boolean
  audioSession?: { type: string }
  userActivation?: { hasBeenActive: boolean }
}

/** Navigateur simulé : BarcodeDetector natif, caméra, vibration, Web Audio et élément <audio>. */
function navigateur(
  p: ReturnType<typeof piste>,
  detect: () => Promise<{ rawValue: string; format?: string }[]>,
  sim: Simulation = {},
) {
  const vibrate = vi.fn((_motif: number | number[]) => true)
  const start = vi.fn((_tampon: unknown) => {})
  const resume = vi.fn()
  const lectures: { muted: boolean }[] = []
  const contextes: ContexteAudio[] = []
  class Detecteur {
    detect = detect
  }
  class ContexteAudio {
    state = 'suspended'
    destination = {}
    onstatechange: (() => void) | null = null
    constructor() {
      contextes.push(this)
    }
    resume = () => {
      resume()
      if (sim.relanceMuette) return new Promise<void>(() => {})
      this.state = 'running'
      return Promise.resolve()
    }
    decodeAudioData = (_: ArrayBuffer, ok: (b: object) => void) => ok(BIP)
    createBuffer = () => VIDE
    createBufferSource = () => {
      const source = { buffer: null as unknown, connect: () => {}, start: () => start(source.buffer) }
      return source
    }
  }
  class ElementAudio {
    muted = false
    currentTime = 0
    preload = ''
    constructor(public src: string) {}
    play = () => {
      lectures.push({ muted: this.muted })
      return Promise.resolve()
    }
    pause = () => {}
  }
  const flux = { getTracks: () => [p], getVideoTracks: () => [p] }
  vi.stubGlobal('window', {
    isSecureContext: true,
    BarcodeDetector: Detecteur,
    AudioContext: ContexteAudio,
    setTimeout: (f: () => void, ms: number) => setTimeout(f, ms),
    clearTimeout: (id: number) => clearTimeout(id),
  })
  vi.stubGlobal('Audio', ElementAudio)
  vi.stubGlobal('navigator', {
    mediaDevices: {
      getUserMedia: async () => {
        if (sim.etatApresCamera) contextes.forEach((c) => (c.state = sim.etatApresCamera!))
        return flux
      },
    },
    vibrate,
    ...(sim.audioSession ? { audioSession: sim.audioSession } : {}),
    ...(sim.userActivation ? { userActivation: sim.userActivation } : {}),
  })
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, arrayBuffer: async () => new ArrayBuffer(8) })))
  const video = { srcObject: null as unknown, play: async () => {} } as unknown as HTMLVideoElement
  /** Nombre de bips réellement joués par Web Audio (le son vide de déverrouillage ne compte pas). */
  const bips = () => start.mock.calls.filter(([t]) => t === BIP).length
  /** Lectures audibles de l'élément <audio> de repli. */
  const replis = () => lectures.filter((l) => !l.muted).length
  return { vibrate, start, resume, video, contextes, lectures, bips, replis }
}

const BIP = { nom: 'bip' }
const VIDE = { nom: 'vide' }

const options = (video: HTMLVideoElement, surCode = vi.fn()) => ({
  video,
  surCode,
  surEtat: () => {},
  surErreur: vi.fn(),
})

describe('scanner complet (piste simulée)', () => {
  it('Android : une vibration, un bip et un code, puis plus rien', async () => {
    vi.useFakeTimers()
    const p = piste(ANDROID)
    const nav = navigateur(p, async () => [{ rawValue: '3017620422003', format: 'ean_13' }])
    const surCode = vi.fn()
    const s = await scanner.demarrerScanner(options(nav.video, surCode))
    await vi.advanceTimersByTimeAsync(2000)
    expect(surCode).toHaveBeenCalledTimes(1)
    expect(nav.vibrate).toHaveBeenCalledTimes(1)
    expect(nav.vibrate).toHaveBeenCalledWith(scanner.MOTIF_VIBRATION)
    expect(nav.bips()).toBe(1)
    s.arreter()
  })

  it('amorce du badge (#51) : une seule par lecture, au même instant que la vibration, avant l’ouverture du résultat', async () => {
    vi.useFakeTimers()
    const p = piste(ANDROID)
    const nav = navigateur(p, async () => [{ rawValue: '3017620422003', format: 'ean_13' }])
    const poses: { className: string }[] = []
    let posesALaVibration = -1
    nav.vibrate.mockImplementation(() => {
      posesALaVibration = poses.length
      return true
    })
    vi.stubGlobal('document', {
      body: { appendChild: (e: { className: string }) => poses.push(e) },
      createElement: () => ({
        className: '',
        style: { setProperty: () => {} },
        setAttribute: () => {},
        appendChild: () => {},
        remove: () => {},
      }),
    })
    let posesAuCode = -1
    const s = await scanner.demarrerScanner(options(nav.video, vi.fn(() => (posesAuCode = poses.length))))
    await vi.advanceTimersByTimeAsync(2000)
    expect(poses).toHaveLength(1)
    expect(poses[0].className).toBe('anim-amorce')
    expect(posesALaVibration).toBe(1)
    expect(posesAuCode).toBe(1)
    s.arreter()
  })

  it('aucune lecture confirmée : aucune animation', async () => {
    vi.useFakeTimers()
    const p = piste(ANDROID)
    const nav = navigateur(p, async () => [])
    const appendChild = vi.fn()
    vi.stubGlobal('document', {
      body: { appendChild },
      createElement: () => ({ style: { setProperty: () => {} }, setAttribute: () => {}, appendChild: () => {} }),
    })
    const s = await scanner.demarrerScanner(options(nav.video))
    await vi.advanceTimersByTimeAsync(2000)
    expect(appendChild).not.toHaveBeenCalled()
    expect(nav.vibrate).not.toHaveBeenCalled()
    s.arreter()
  })

  it('Android : mise au point continue demandée, lampe et zoom réglés sans s’effacer l’un l’autre', async () => {
    const p = piste(ANDROID)
    const nav = navigateur(p, () => new Promise(() => {}))
    const s = await scanner.demarrerScanner(options(nav.video))
    expect(s.capacites).toEqual({ lampe: true, zoom: [1, 2], miseAuPoint: true })
    expect(p.reglages.focusMode).toBe('continuous')
    expect(await s.lampe(true)).toBe(true)
    expect(await s.zoom(2)).toBe(true)
    expect(p.applyConstraints).toHaveBeenLastCalledWith({
      advanced: [{ focusMode: 'continuous' }, { torch: true }, { zoom: 2 }],
    })
    expect(await s.lampe(false)).toBe(false)
    expect(p.reglages.torch).toBe(false)
    s.arreter()
  })

  it('arrêt : la lampe allumée est éteinte, puis la caméra libérée', async () => {
    const p = piste(ANDROID)
    const nav = navigateur(p, () => new Promise(() => {}))
    const s = await scanner.demarrerScanner(options(nav.video))
    await s.lampe(true)
    p.applyConstraints.mockClear()
    s.arreter()
    expect(p.applyConstraints).toHaveBeenCalledWith({ advanced: [{ torch: false }] })
    expect(p.stop).toHaveBeenCalledTimes(1)
    expect(p.applyConstraints.mock.invocationCallOrder[0]).toBeLessThan(p.stop.mock.invocationCallOrder[0])
    expect(nav.video.srcObject).toBeNull()
    // Un réglage demandé après l'arrêt ne rallume rien.
    expect(await s.lampe(true)).toBe(false)
    expect(p.reglages.torch).toBe(false)
  })

  it('iPhone sans lampe ni zoom : aucun réglage proposé ni appliqué, caméra libérée à l’arrêt', async () => {
    const p = piste(IPHONE)
    const nav = navigateur(p, () => new Promise(() => {}))
    const s = await scanner.demarrerScanner(options(nav.video))
    expect(s.capacites).toEqual(scanner.AUCUNE_CAPACITE)
    expect(await s.lampe(true)).toBe(false)
    expect(await s.zoom(2)).toBe(false)
    s.arreter()
    expect(p.applyConstraints).not.toHaveBeenCalled()
    expect(p.stop).toHaveBeenCalledTimes(1)
  })

  it('scanner arrêté pendant l’analyse d’une image : ni code, ni vibration, ni bip', async () => {
    vi.useFakeTimers()
    const p = piste(ANDROID)
    // Première image lue tout de suite ; la seconde, qui confirmerait le code, arrive après l'arrêt.
    let rendre: (v: { rawValue: string }[]) => void = () => {}
    let appels = 0
    const nav = navigateur(p, () =>
      ++appels === 1 ? Promise.resolve([{ rawValue: '3017620422003' }]) : new Promise((ok) => (rendre = ok)),
    )
    const surCode = vi.fn()
    const s = await scanner.demarrerScanner(options(nav.video, surCode))
    await vi.advanceTimersByTimeAsync(200)
    expect(appels).toBe(2)
    s.arreter()
    rendre([{ rawValue: '3017620422003' }])
    await vi.advanceTimersByTimeAsync(1000)
    expect(surCode).not.toHaveBeenCalled()
    expect(nav.vibrate).not.toHaveBeenCalled()
    expect(nav.bips()).toBe(0)
  })
})

describe('vibration (Android)', () => {
  it('motif bien perceptible : deux impulsions, au moins 150 ms de vibration', () => {
    const motif = scanner.MOTIF_VIBRATION
    expect(motif.length).toBe(3)
    expect(motif[0] + motif[2]).toBeGreaterThanOrEqual(150)
    expect(Math.min(...motif)).toBeGreaterThanOrEqual(50)
  })

  it('vibre quand l’utilisateur a déjà touché la page', () => {
    const nav = navigateur(piste(ANDROID), async () => [], { userActivation: { hasBeenActive: true } })
    expect(scanner.vibrer()).toBe(true)
    expect(nav.vibrate).toHaveBeenCalledWith([80, 60, 80])
  })

  it('aucun appel sans activation de l’utilisateur (Chrome le refuserait)', () => {
    const nav = navigateur(piste(ANDROID), async () => [], { userActivation: { hasBeenActive: false } })
    expect(scanner.vibrer()).toBe(false)
    expect(nav.vibrate).not.toHaveBeenCalled()
  })

  it('navigateur sans vibration (Safari) : rien, sans erreur', () => {
    navigateur(piste(IPHONE), async () => [])
    vi.stubGlobal('navigator', {})
    expect(scanner.vibrer()).toBe(false)
  })
})

describe('bip (iPhone)', () => {
  it('au toucher : session ambiante, contexte relancé et son vide joué, sans attendre', () => {
    const audioSession = { type: 'auto' }
    const nav = navigateur(piste(IPHONE), async () => [], { audioSession })
    scanner.preparerSon()
    expect(audioSession.type).toBe('ambient')
    expect(nav.resume).toHaveBeenCalledTimes(1)
    expect(nav.start).toHaveBeenCalledWith(VIDE)
    // Repli <audio> déverrouillé par une lecture muette, jamais audible à ce moment.
    expect(nav.lectures).toEqual([{ muted: true }])
  })

  it('son de lecture (#50) : Web Audio et repli <audio> chargent le même enregistrement d’ouverture de canette', () => {
    navigateur(piste(IPHONE), async () => [], { audioSession: { type: 'auto' } })
    const urls: string[] = []
    const Element = (globalThis as unknown as { Audio: new (src: string) => object }).Audio
    vi.stubGlobal(
      'Audio',
      class extends (Element as new (src: string) => object) {
        constructor(src: string) {
          super(src)
          urls.push(src)
        }
      },
    )
    scanner.preparerSon()
    const appels = vi.mocked(fetch).mock.calls
    expect(appels).toHaveLength(1)
    expect(String(appels[0][0])).toMatch(/ouverture-canette.*\.m4a$/)
    expect(urls).toEqual([String(appels[0][0])])
  })

  it('caméra ouverte : contexte « interrupted » relancé après l’obtention du flux, puis bip Web Audio', async () => {
    vi.useFakeTimers()
    const nav = navigateur(piste(IPHONE), async () => [{ rawValue: '3017620422003', format: 'ean_13' }], {
      audioSession: { type: 'auto' },
      etatApresCamera: 'interrupted',
    })
    scanner.preparerSon()
    nav.resume.mockClear()
    const s = await scanner.demarrerScanner(options(nav.video))
    expect(nav.resume).toHaveBeenCalled()
    expect(nav.contextes[0].state).toBe('running')
    await vi.advanceTimersByTimeAsync(2000)
    expect(nav.bips()).toBe(1)
    expect(nav.replis()).toBe(0)
    s.arreter()
  })

  it('fin d’interruption (« suspended ») : relance automatique', () => {
    const nav = navigateur(piste(IPHONE), async () => [], { audioSession: { type: 'auto' } })
    scanner.preparerSon()
    const c = nav.contextes[0]
    nav.resume.mockClear()
    c.state = 'suspended'
    c.onstatechange?.()
    expect(nav.resume).toHaveBeenCalledTimes(1)
    expect(c.state).toBe('running')
  })

  it('Web Audio resté muet (relance sans réponse) : l’élément <audio> sonne à sa place', async () => {
    vi.useFakeTimers()
    const nav = navigateur(piste(IPHONE), async () => [{ rawValue: '3017620422003' }], {
      audioSession: { type: 'auto' },
      relanceMuette: true,
    })
    scanner.preparerSon()
    const s = await scanner.demarrerScanner(options(nav.video))
    await vi.advanceTimersByTimeAsync(2000)
    expect(nav.bips()).toBe(0)
    expect(nav.replis()).toBe(1)
    s.arreter()
  })

  it('sans session audio : pas de repli <audio> (il couperait la musique et ignorerait le mode silence)', async () => {
    vi.useFakeTimers()
    const nav = navigateur(piste(IPHONE), async () => [{ rawValue: '3017620422003' }], { relanceMuette: true })
    scanner.preparerSon()
    const s = await scanner.demarrerScanner(options(nav.video))
    await vi.advanceTimersByTimeAsync(2000)
    expect(nav.lectures).toEqual([])
    expect(nav.bips()).toBe(0)
    s.arreter()
  })

  it('hors geste (ouverture du scanner seule) : le repli n’est pas déverrouillé', async () => {
    const nav = navigateur(piste(IPHONE), () => new Promise(() => {}), { audioSession: { type: 'auto' } })
    const s = await scanner.demarrerScanner(options(nav.video))
    expect(nav.lectures).toEqual([])
    // Un toucher ultérieur dans l'écran du scanner le déverrouille.
    scanner.preparerSon()
    expect(nav.lectures).toEqual([{ muted: true }])
    s.arreter()
  })
})
