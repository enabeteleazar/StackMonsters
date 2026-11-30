import { describe, expect, it } from 'vitest'
import { PhotosEnMemoire } from './photosEnMemoire'

const nouveau = (maximum: number) => {
  const liberees: string[] = []
  return { cache: new PhotosEnMemoire(maximum, (u) => liberees.push(u)), liberees }
}

describe('PhotosEnMemoire', () => {
  it('borne le nombre de photos gardées et libère les moins récemment utilisées', () => {
    const { cache, liberees } = nouveau(2)
    cache.ranger('a', 'blob:a')
    cache.ranger('b', 'blob:b')
    expect(cache.lire('a')).toBe('blob:a') // « a » redevient la plus récente
    cache.ranger('c', 'blob:c')
    expect(liberees).toEqual(['blob:b'])
    expect(cache.lire('b')).toBeUndefined()
    expect(cache.taille).toBe(2)
  })

  it('ne libère jamais une photo encore affichée, puis la libère une fois relâchée', () => {
    const { cache, liberees } = nouveau(1)
    cache.ranger('a', 'blob:a')
    cache.retenir('a')
    cache.ranger('b', 'blob:b', true) // chargée par une vignette qui l'affiche aussitôt
    expect(liberees).toEqual([])
    expect(cache.taille).toBe(2) // dépassement toléré tant que « a » est affichée
    cache.relacher('a')
    expect(liberees).toEqual(['blob:a'])
    expect(cache.lire('b')).toBe('blob:b')
  })

  it('une photo rangée sans vignette qui l’affiche peut être libérée tout de suite', () => {
    const { cache, liberees } = nouveau(1)
    cache.ranger('a', 'blob:a', true)
    cache.ranger('b', 'blob:b') // vignette démontée avant la fin du chargement
    expect(liberees).toEqual(['blob:b'])
  })

  it('deux chargements simultanés de la même photo : une seule URL gardée, l’autre libérée', () => {
    const { cache, liberees } = nouveau(5)
    expect(cache.ranger('a', 'blob:1')).toBe('blob:1')
    expect(cache.ranger('a', 'blob:2')).toBe('blob:1')
    expect(liberees).toEqual(['blob:2'])
  })

  it('vider libère tout', () => {
    const { cache, liberees } = nouveau(5)
    cache.ranger('a', 'blob:a')
    cache.retenir('a')
    cache.ranger('b', 'blob:b')
    cache.vider()
    expect(liberees.sort()).toEqual(['blob:a', 'blob:b'])
    expect(cache.taille).toBe(0)
  })
})
