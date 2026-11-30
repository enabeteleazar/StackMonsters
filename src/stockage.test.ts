import { afterEach, describe, expect, it, vi } from 'vitest'
import { ecrire, effacer, lire } from './stockage'

/** Stockage en mémoire, ou qui lève une erreur à chaque accès (navigation privée de Safari, stockage plein). */
function stockageMemoire(): Storage {
  const m = new Map<string, string>()
  return {
    get length() {
      return m.size
    },
    key: (i) => [...m.keys()][i] ?? null,
    getItem: (k) => m.get(k) ?? null,
    setItem: (k, v) => void m.set(k, String(v)),
    removeItem: (k) => void m.delete(k),
    clear: () => m.clear(),
  }
}
const stockageEnPanne = (): Storage => {
  const erreur = () => {
    throw new DOMException('refusé', 'SecurityError')
  }
  return { length: 0, key: erreur, getItem: erreur, setItem: erreur, removeItem: erreur, clear: erreur }
}

afterEach(() => vi.unstubAllGlobals())

describe('stockage', () => {
  it('lit, écrit et efface, dans localStorage par défaut et dans sessionStorage sur demande', () => {
    vi.stubGlobal('localStorage', stockageMemoire())
    vi.stubGlobal('sessionStorage', stockageMemoire())
    expect(lire('a')).toBeNull()
    expect(ecrire('a', '1')).toBe(true)
    expect(lire('a')).toBe('1')
    expect(lire('a', 'session')).toBeNull()
    ecrire('a', '2', 'session')
    expect(lire('a', 'session')).toBe('2')
    effacer('a')
    expect(lire('a')).toBeNull()
    expect(lire('a', 'session')).toBe('2')
  })

  it('ne lève jamais d’exception quand le stockage est indisponible', () => {
    vi.stubGlobal('localStorage', stockageEnPanne())
    vi.stubGlobal('sessionStorage', stockageEnPanne())
    expect(lire('a')).toBeNull()
    expect(ecrire('a', '1')).toBe(false)
    expect(() => effacer('a')).not.toThrow()
    expect(lire('a', 'session')).toBeNull()
    expect(ecrire('a', '1', 'session')).toBe(false)
  })
})
