import { normaliserLecture } from './codeBarres'
import { LECTURES_CONFIRMATION } from './config'
import urlSon from './assets/ouverture-canette.wav?url'
import { jouerNeon } from './neon'
import { amorcer, styleAnimationScan } from './animationResultat'

/**
 * Lecture de code-barres, un seul chemin de code.
 *
 * Le navigateur fournit BarcodeDetector (Chrome Android) : on l'utilise.
 * Sinon (iOS Safari, Firefox) on charge un polyfill fondé sur zxing-wasm,
 * c'est-à-dire ZXing compilé depuis le C++ vers WebAssembly — nettement
 * plus rapide et plus tolérant que l'ancienne implémentation JavaScript,
 * ce qui compte sur une canette, dont le code-barres est courbé.
 *
 * Le fichier .wasm est servi par le site lui-même, jamais par un CDN.
 *
 * Réglages de la caméra (#47) : lampe, zoom et mise au point continue ne sont proposés que si la piste vidéo
 * les annonce (getCapabilities). Rien d'inactif n'est affiché : Safari sur iPhone n'en annonce qu'une partie.
 * Retour à la lecture confirmée : une vibration (si le navigateur sait vibrer) et le son d'ouverture
 * d'une canette (« pschitt » enregistré, #50), servi par le site ; les fonctions gardent le nom « bip » (jouerBip…).
 */

const FORMATS = ['ean_13', 'ean_8', 'upc_a', 'upc_e'] as const

/** Ce que la caméra sait faire, d'après la piste vidéo elle-même. */
export type Capacites = {
  lampe: boolean
  /** Niveaux de zoom proposés (en général ×1 et ×2) ; vide si le zoom n'est pas réglable. */
  zoom: number[]
  miseAuPoint: boolean
}

export const AUCUNE_CAPACITE: Capacites = { lampe: false, zoom: [], miseAuPoint: false }

export type Scanner = {
  arreter: () => void
  capacites: Capacites
  /** Allume ou éteint la lampe ; rend l'état obtenu. */
  lampe: (allumee: boolean) => Promise<boolean>
  /** Règle le zoom ; rend vrai si la caméra l'a accepté. */
  zoom: (niveau: number) => Promise<boolean>
}

const scannerVide = (): Scanner => ({
  arreter: () => {},
  capacites: AUCUNE_CAPACITE,
  lampe: async () => false,
  zoom: async () => false,
})

/** Le strict nécessaire d'une piste vidéo : permet les tests avec une piste simulée. */
export type PisteVideo = {
  stop: () => void
  getCapabilities?: () => object
  getSettings?: () => object
  applyConstraints?: (c: MediaTrackConstraints) => Promise<void>
}

type Plage = { min: number; max: number; step?: number }

const estPlage = (v: unknown): v is Plage =>
  typeof v === 'object' && v !== null && Number.isFinite((v as Plage).min) && Number.isFinite((v as Plage).max)

/** Niveaux de zoom proposés : le plus faible (×1 en général) et ×2, ou le maximum s'il est plus bas. */
export function niveauxZoom(plage: unknown): number[] {
  if (!estPlage(plage) || plage.max <= plage.min) return []
  const pas = plage.step && plage.step > 0 ? plage.step : 0.1
  const bas = Math.max(plage.min, 1)
  const brut = Math.min(plage.max, 2)
  const haut = Math.round((plage.min + Math.round((brut - plage.min) / pas) * pas) * 100) / 100
  // Moins d'un quart de grossissement : un bouton qui ne change presque rien serait trompeur.
  return haut - bas >= 0.25 ? [bas, haut] : []
}

export function lireCapacites(piste: PisteVideo | undefined): Capacites {
  let c: Record<string, unknown> = {}
  try {
    c = (piste?.getCapabilities?.() ?? {}) as Record<string, unknown>
  } catch {
    c = {}
  }
  // La lampe est annoncée par un booléen (Chrome) ou par la liste des valeurs possibles (spécification récente).
  const lampe = c.torch === true || (Array.isArray(c.torch) && c.torch.includes(true))
  const miseAuPoint = Array.isArray(c.focusMode) && c.focusMode.includes('continuous')
  return { lampe: lampe && !!piste?.applyConstraints, zoom: piste?.applyConstraints ? niveauxZoom(c.zoom) : [], miseAuPoint }
}

/**
 * Réglages appliqués à la piste. Chaque appel les renvoie tous, un par jeu « advanced » : un réglage refusé par la
 * caméra n'empêche pas les autres, et régler le zoom ne fait pas oublier la lampe (applyConstraints remplace tout).
 */
export function regleur(piste: PisteVideo, capacites: Capacites) {
  const reglages: { focusMode?: string; zoom?: number; torch?: boolean } = {}
  if (capacites.miseAuPoint) reglages.focusMode = 'continuous'
  const appliquer = async () => {
    if (!piste.applyConstraints || !Object.keys(reglages).length) return false
    const advanced = Object.entries(reglages).map(([cle, valeur]) => ({ [cle]: valeur })) as MediaTrackConstraintSet[]
    try {
      await piste.applyConstraints({ advanced })
      return true
    } catch {
      return false
    }
  }
  const reel = (cle: string): unknown => {
    try {
      return (piste.getSettings?.() as Record<string, unknown> | undefined)?.[cle]
    } catch {
      return undefined
    }
  }
  return {
    appliquer,
    lampe: async (allumee: boolean) => {
      if (!capacites.lampe) return false
      reglages.torch = allumee
      const ok = await appliquer()
      const obtenu = reel('torch')
      return typeof obtenu === 'boolean' ? obtenu : ok && allumee
    },
    zoom: async (niveau: number) => {
      if (!capacites.zoom.length) return false
      reglages.zoom = niveau
      return appliquer()
    },
    /** À l'arrêt : lampe éteinte d'abord, puis la caméra est libérée (ce qui coupe aussi la lampe sur Android). */
    eteindre: () => {
      if (!reglages.torch) return
      reglages.torch = false
      piste.applyConstraints?.({ advanced: [{ torch: false } as MediaTrackConstraintSet] }).catch(() => {})
    },
  }
}

/* ---------- Retour à la lecture : vibration et bip ---------- */

/**
 * Motif de vibration : deux impulsions nettes. 40 ms passaient inaperçues sur beaucoup d'Android (moteur trop lent
 * à démarrer). Safari sur iPhone n'a pas d'API Vibration : rien à faire.
 */
export const MOTIF_VIBRATION = [80, 60, 80]

/** Au-delà, une relance du son hors geste est tenue pour refusée (Safari peut la laisser sans réponse). */
const DELAI_RELANCE_MS = 300

/** Safari ajoute l'état « interrupted » (caméra ouverte, appel…) aux états standard du contexte audio. */
type EtatSon = AudioContextState | 'interrupted'

let contexteSon: AudioContext | null = null
let tamponSon: Promise<AudioBuffer | null> | null = null
/** Repli : élément <audio> déverrouillé pendant un geste, joué si Web Audio ne repart pas. */
let elementSon: HTMLAudioElement | null = null
let repliDebloque = false

const etat = (c: AudioContext) => c.state as EtatSon

/**
 * Session audio « ambiante » (Safari 16.4 et plus) : son coupé par le mode silence, et qui se mêle à la musique en
 * cours au lieu de l'interrompre. Rend faux si le navigateur ne la connaît pas.
 */
function sessionAmbiante() {
  const session = (navigator as unknown as { audioSession?: { type: string } }).audioSession
  if (!session) return false
  if (session.type !== 'ambient') session.type = 'ambient'
  return true
}

/** Relance le contexte s'il n'est pas en marche. Pendant un geste, Safari l'accepte ; hors geste, au mieux. */
function relancer(c: AudioContext) {
  const e = etat(c)
  if (e === 'running' || e === 'closed') return
  try {
    c.resume().catch(() => {})
  } catch {
    /* relance refusée */
  }
}

function contexteAudio(): AudioContext | null {
  if (contexteSon && etat(contexteSon) !== 'closed') return contexteSon
  const Contexte = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
  if (!Contexte) return null
  const c = new Contexte()
  contexteSon = c
  tamponSon = null
  // Fin d'interruption (caméra prise, appel terminé) : Safari repasse en « suspended » ; on relance aussitôt.
  c.onstatechange = () => {
    if (etat(c) === 'suspended') relancer(c)
  }
  return c
}

/**
 * Prépare le bip. À appeler pendant un geste de l'utilisateur, de façon synchrone et avant tout await (toucher le
 * bouton « Scanner », toucher l'écran du scanner) : Safari ne laisse jouer le son qu'à un contexte audio ouvert ou
 * relancé pendant un geste. Sans effet si le navigateur n'a pas Web Audio.
 * Web Audio plutôt qu'un élément <audio> : sur iPhone il se tait quand le bouton silence est activé.
 * `geste` faux : appel hors geste (ouverture du scanner) ; le repli <audio> n'est alors pas déverrouillé.
 */
export function preparerSon(geste = true) {
  try {
    const ambiante = sessionAmbiante()
    const contexte = contexteAudio()
    if (contexte) {
      relancer(contexte)
      // Un son vide joué pendant le geste déverrouille la sortie audio de Safari, même si resume() tarde.
      try {
        const vide = contexte.createBufferSource()
        vide.buffer = contexte.createBuffer(1, 1, 22050)
        vide.connect(contexte.destination)
        vide.start(0)
      } catch {
        /* déverrouillage impossible : le repli prendra le relais */
      }
      tamponSon ??= fetch(urlSon)
        .then((r) => (r.ok ? r.arrayBuffer() : Promise.reject(new Error(String(r.status)))))
        .then((octets) => new Promise<AudioBuffer>((ok, ko) => contexte.decodeAudioData(octets, ok, ko)))
        .catch(() => {
          tamponSon = null
          return null
        })
    }
    // Repli seulement sous session ambiante : sans elle, un élément <audio> couperait la musique sur iPhone
    // et sonnerait malgré le mode silence.
    if (ambiante && geste) preparerRepli()
  } catch {
    /* pas de son : la lecture reste valable */
  }
}

function preparerRepli() {
  if (repliDebloque || typeof Audio === 'undefined') return
  if (!elementSon) {
    elementSon = new Audio(urlSon)
    elementSon.preload = 'auto'
  }
  const el = elementSon
  // Lecture muette pendant le geste : l'élément est ensuite autorisé à sonner hors geste (Safari).
  el.muted = true
  try {
    Promise.resolve(el.play())
      .then(() => {
        el.pause()
        el.currentTime = 0
        repliDebloque = true
      })
      .catch(() => {})
  } catch {
    /* repli indisponible */
  }
}

/**
 * Hors geste, au mieux : à appeler après l'ouverture de la caméra, qui peut laisser le contexte audio « interrupted »
 * ou « suspended » sur iPhone.
 */
export function relancerSon() {
  if (contexteSon) relancer(contexteSon)
}

const attendre = (ms: number) => new Promise<void>((ok) => setTimeout(ok, ms))

/** Vrai si le contexte est en marche, après une relance au besoin (bornée dans le temps). */
async function enMarche(c: AudioContext) {
  if (etat(c) === 'running') return true
  if (etat(c) === 'closed') return false
  await Promise.race([c.resume().catch(() => {}), attendre(DELAI_RELANCE_MS)])
  return etat(c) === 'running'
}

async function jouerRepli() {
  const el = elementSon
  if (!el || !sessionAmbiante()) return
  el.muted = false
  el.currentTime = 0
  await el.play()
}

export async function jouerBip() {
  const contexte = contexteSon
  const tampon = await tamponSon
  if (contexte && tampon && (await enMarche(contexte))) {
    const source = contexte.createBufferSource()
    source.buffer = tampon
    source.connect(contexte.destination)
    source.start()
    return
  }
  // Web Audio muet (contexte resté interrompu, tampon non chargé) : l'élément <audio> sonne à sa place.
  await jouerRepli()
}

/**
 * Vibre si le navigateur le permet. Chrome refuse vibrate() tant que l'utilisateur n'a pas touché la page : on ne
 * tente pas l'appel dans ce cas (il serait refusé avec un avertissement). Rend vrai si la vibration est acceptée.
 */
export function vibrer() {
  try {
    if (typeof navigator.vibrate !== 'function') return false
    const activation = (navigator as unknown as { userActivation?: { hasBeenActive: boolean } }).userActivation
    if (activation && !activation.hasBeenActive) return false
    return navigator.vibrate(MOTIF_VIBRATION)
  } catch {
    return false
  }
}

/** Une vibration et un bip : appelé une seule fois par lecture confirmée (voir confirmateur). */
export function retourLecture() {
  vibrer()
  jouerBip().catch(() => {})
}

type Options = {
  video: HTMLVideoElement
  surCode: (ean: string) => void
  surEtat: (message: string) => void
  surErreur: (message: string) => void
  /** Retour sensoriel à la lecture confirmée ; par défaut néon vert, vibration et bip. */
  retour?: () => void
}

export const moteurNatif = () => 'BarcodeDetector' in window

type Detecteur = { detect: (source: CanvasImageSource) => Promise<{ rawValue: string; format?: string }[]> }

async function construireDetecteur(): Promise<Detecteur> {
  if (moteurNatif()) {
    // @ts-expect-error API non typée dans lib.dom
    return new window.BarcodeDetector({ formats: FORMATS })
  }
  const polyfill = await import('barcode-detector/pure')
  const wasm = await import('../node_modules/zxing-wasm/dist/reader/zxing_reader.wasm?url')
  polyfill.setZXingModuleOverrides({
    locateFile: (chemin: string, prefixe: string) =>
      chemin.endsWith('.wasm') ? wasm.default : prefixe + chemin,
  })
  return new polyfill.BarcodeDetector({ formats: [...FORMATS] }) as unknown as Detecteur
}

/**
 * Valide un code lu LECTURES_CONFIRMATION fois d'affilée. Une fois confirmé, il ne se déclenche plus :
 * une seule vibration, un seul bip et un seul surCode par lecture, même si des images arrivent encore.
 */
export function confirmateur(surCode: (ean: string) => void, retour: () => void = () => {}) {
  let dernier: string | null = null
  let compte = 0
  let confirme = false
  return (ean: string) => {
    if (confirme) return true
    if (ean !== dernier) {
      dernier = ean
      compte = 1
      return false
    }
    compte += 1
    if (compte < LECTURES_CONFIRMATION) return false
    confirme = true
    retour()
    surCode(ean)
    return true
  }
}

export async function demarrerScanner(o: Options): Promise<Scanner> {
  // D'abord le contexte : en http:// (hors localhost), le navigateur masque navigator.mediaDevices,
  // et le message « indisponible sur ce navigateur » induirait en erreur.
  if (!window.isSecureContext) {
    o.surErreur('La caméra exige une adresse https://')
    return scannerVide()
  }
  if (!navigator.mediaDevices?.getUserMedia) {
    o.surErreur('Caméra indisponible sur ce navigateur')
    return scannerVide()
  }

  // Android (Chrome) accepte le son après une première interaction avec le site ; sur iPhone, le contexte a été
  // préparé au toucher du bouton « Scanner » (voir preparerSon) : ici, hors geste, on ne fait que le compléter.
  preparerSon(false)

  let flux: MediaStream | null = null
  try {
    flux = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 } },
      audio: false,
    })
  } catch {
    o.surErreur('Accès caméra refusé')
    return scannerVide()
  }

  o.video.srcObject = flux
  await o.video.play().catch(() => {})
  // Sur iPhone, prendre la caméra peut interrompre le contexte audio préparé au toucher : on le relance.
  relancerSon()

  o.surEtat(moteurNatif() ? 'Cadre le code-barres' : 'Préparation du lecteur…')
  let detecteur: Detecteur
  try {
    detecteur = await construireDetecteur()
  } catch (e) {
    flux.getTracks().forEach((t) => t.stop())
    o.surErreur(`Lecteur indisponible — ${(e as Error).message}`)
    return scannerVide()
  }
  o.surEtat('Cadre le code-barres')

  // Capacités lues une fois la vidéo lancée : certains Android n'annoncent la lampe qu'à ce moment.
  const piste = flux.getVideoTracks()[0] as PisteVideo | undefined
  const capacites = lireCapacites(piste)
  const reglage = piste ? regleur(piste, capacites) : null
  if (capacites.miseAuPoint) void reglage?.appliquer()

  // Retour par défaut : néon vert sur le pourtour de l'écran (#51), vibration et bip, au même instant.
  // PROTOTYPE #51 (réglage temporaire de Preview) : Pop ou Badge choisi, l'animation attend le RÉSULTAT du scan
  // (voir src/animationResultat.ts) ; seuls le son et la vibration partent à la lecture.
  const confirmer = confirmateur(
    o.surCode,
    o.retour ??
      (() => {
        const style = styleAnimationScan()
        if (style) amorcer(style)
        else jouerNeon()
        retourLecture()
      }),
  )
  const debut = Date.now()
  let actif = true
  let minuteur: number | undefined
  let conseille = false

  const scruter = async () => {
    if (!actif) return
    try {
      const codes = await detecteur.detect(o.video)
      // Scanner arrêté pendant l'analyse de l'image : aucune lecture ne doit plus aboutir.
      if (!actif) return
      if (codes.length) {
        o.surEtat('Ne bouge plus…')
        if (confirmer(normaliserLecture(codes[0].rawValue, codes[0].format))) return
      } else if (!conseille && Date.now() - debut > 8000) {
        conseille = true
        o.surEtat('Éloigne un peu, et aplatis le code face à toi')
      }
    } catch {
      /* image ignorée */
    }
    minuteur = window.setTimeout(scruter, 120)
  }
  scruter()

  return {
    capacites,
    lampe: async (allumee) => (actif && reglage ? reglage.lampe(allumee) : false),
    zoom: async (niveau) => (actif && reglage ? reglage.zoom(niveau) : false),
    arreter: () => {
      if (!actif) return
      actif = false
      window.clearTimeout(minuteur)
      reglage?.eteindre()
      flux?.getTracks().forEach((t) => t.stop())
      o.video.srcObject = null
    },
  }
}
