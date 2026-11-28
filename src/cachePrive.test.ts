import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CACHE_PRIVE, empreinteJeton, rattacherCachePrive, viderCachePrive } from './cachePrive'

/** CacheStorage minimal : un cache = une table adresse → corps (les tests tournent sans navigateur). */
function fauxCaches() {
  const tables = new Map<string, Map<string, string>>()
  const ouvrir = (nom: string) => {
    if (!tables.has(nom)) tables.set(nom, new Map())
    const t = tables.get(nom)!
    const adresse = (r: Request | string) => (typeof r === 'string' ? r : r.url)
    return {
      keys: async () => [...t.keys()].map((u) => new Request(u)),
      match: async (r: Request | string) => (t.has(adresse(r)) ? new Response(t.get(adresse(r))) : undefined),
      put: async (r: Request | string, res: Response) => void t.set(adresse(r), await res.text()),
      delete: async (r: Request | string) => t.delete(adresse(r)),
    }
  }
  const stockage = { open: async (nom: string) => ouvrir(nom), delete: async (nom: string) => tables.delete(nom) }
  return { tables, stockage }
}

const sha = (j: string) => createHash('sha256').update(j).digest('hex')
const cle = (j: string) => `http://local/api/cans?sm-session=${sha(j)}`

afterEach(() => vi.unstubAllGlobals())

describe('cache privé hors ligne (#38)', () => {
  it('empreinte : SHA-256 hexadécimal, même calcul que le service worker', async () => {
    expect(await empreinteJeton('jeton-a')).toBe(sha('jeton-a'))
    const sw = readFileSync('public/sw.js', 'utf8')
    expect(sw).toContain(`const PRIVE = '${CACHE_PRIVE}'`)
    expect(sw).toContain("crypto.subtle.digest('SHA-256'")
    expect(sw).toContain("u.searchParams.set('sm-session'")
  })

  it('vider : supprime le cache privé et l’ancien cache commun, garde la coquille', async () => {
    const { tables, stockage } = fauxCaches()
    vi.stubGlobal('caches', stockage)
    for (const nom of [CACHE_PRIVE, 'sm-donnees', 'sm-abc123']) await (await stockage.open(nom)).put('http://local/x', new Response('x'))
    await viderCachePrive()
    expect([...tables.keys()]).toEqual(['sm-abc123'])
  })

  it('rotation du jeton : les données suivent le nouveau jeton, celles d’une autre session disparaissent', async () => {
    const { tables, stockage } = fauxCaches()
    vi.stubGlobal('caches', stockage)
    const c = await stockage.open(CACHE_PRIVE)
    await c.put(cle('ancien'), new Response('liste de A'))
    await c.put(cle('autre'), new Response('liste de B'))
    await rattacherCachePrive('ancien', 'nouveau')
    expect([...tables.get(CACHE_PRIVE)!.entries()]).toEqual([[cle('nouveau'), 'liste de A']])
  })

  it('rotation : une réponse déjà obtenue avec le nouveau jeton n’est pas écrasée', async () => {
    const { tables, stockage } = fauxCaches()
    vi.stubGlobal('caches', stockage)
    const c = await stockage.open(CACHE_PRIVE)
    await c.put(cle('nouveau'), new Response('récente'))
    await c.put(cle('ancien'), new Response('ancienne'))
    await rattacherCachePrive('ancien', 'nouveau')
    expect([...tables.get(CACHE_PRIVE)!.entries()]).toEqual([[cle('nouveau'), 'récente']])
  })

  it('sans Cache API (ancien navigateur, stockage bloqué) : aucune erreur', async () => {
    vi.stubGlobal('caches', undefined)
    await expect(viderCachePrive()).resolves.toBeUndefined()
    await expect(rattacherCachePrive('a', 'b')).resolves.toBeUndefined()
  })
})
