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

/** Navigateur simulé : BarcodeDetector natif, caméra, vibration et Web Audio. */
function navigateur(p: ReturnType<typeof piste>, detect: () => Promise<{ rawValue: string; format?: string }[]>) {
  const vibrate = vi.fn(() => true)
  const start = vi.fn()
  class Detecteur {
    detect = detect
  }
  class ContexteAudio {
    state = 'running'
    destination = {}
    resume = async () => {}
    decodeAudioData = (_: ArrayBuffer, ok: (b: object) => void) => ok({})
    createBufferSource = () => ({ buffer: null, connect: () => {}, start })
  }
  const flux = { getTracks: () => [p], getVideoTracks: () => [p] }
  vi.stubGlobal('window', {
    isSecureContext: true,
    BarcodeDetector: Detecteur,
    AudioContext: ContexteAudio,
    setTimeout: (f: () => void, ms: number) => setTimeout(f, ms),
    clearTimeout: (id: number) => clearTimeout(id),
  })
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: async () => flux }, vibrate })
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, arrayBuffer: async () => new ArrayBuffer(8) })))
  const video = { srcObject: null as unknown, play: async () => {} } as unknown as HTMLVideoElement
  return { vibrate, start, video }
}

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
    expect(nav.start).toHaveBeenCalledTimes(1)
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
    expect(nav.start).not.toHaveBeenCalled()
  })
})
