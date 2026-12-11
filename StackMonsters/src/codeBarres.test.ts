import { describe, expect, it } from 'vitest'
import {
  codeInhabituel, estCodeInterne, normaliserCodeBarres, normaliserLecture, prefixeEntreprise, upcEVersUpcA,
} from './codeBarres'

describe('normaliserCodeBarres', () => {
  it('garde un EAN-13 et un EAN-8 valides', () => {
    expect(normaliserCodeBarres('3017620422003')).toBe('3017620422003')
    expect(normaliserCodeBarres('96385074')).toBe('96385074')
  })

  it('complète un UPC-A à 13 chiffres', () => {
    expect(normaliserCodeBarres('036000291452')).toBe('0036000291452')
  })

  it('refuse une mauvaise clé, une mauvaise longueur ou autre chose que des chiffres', () => {
    expect(normaliserCodeBarres('3017620422004')).toBeNull()
    expect(normaliserCodeBarres('036000291453')).toBeNull()
    expect(normaliserCodeBarres('30176204220034')).toBeNull()
    expect(normaliserCodeBarres('30176204220A3')).toBeNull()
    expect(normaliserCodeBarres('')).toBeNull()
  })
})

describe('estCodeInterne', () => {
  it('reconnaît les codes inventés à préfixe 20, pas les vrais codes', () => {
    expect(estCodeInterne('2095190704584')).toBe(true)
    expect(estCodeInterne('3017620422003')).toBe(false)
    expect(estCodeInterne('96385074')).toBe(false)
    expect(estCodeInterne('LOCAL-ABC')).toBe(false)
  })
})

describe('upcEVersUpcA', () => {
  it.each([
    ['04252614', '042100005264'],
    ['01234505', '012000003455'],
    ['01234531', '012300000451'],
    ['01234546', '012340000056'],
    ['01234558', '012345000058'],
  ])('développe %s', (upcE, upcA) => {
    expect(upcEVersUpcA(upcE)).toBe(upcA)
  })

  it('refuse un code qui n’est pas un UPC-E', () => {
    expect(upcEVersUpcA('96385074')).toBeNull()
  })
})

describe('normaliserLecture', () => {
  it('distingue un UPC-E d’un EAN-8 grâce au format du lecteur', () => {
    expect(normaliserLecture('04252614', 'upc_e')).toBe('0042100005264')
    expect(normaliserLecture('96385074', 'ean_8')).toBe('96385074')
  })

  it('laisse un code illisible tel quel pour que le formulaire le signale', () => {
    expect(normaliserLecture('123', 'ean_13')).toBe('123')
  })
})

describe('SM-040 : code qui ne ressemble pas à une Monster', () => {
  // Codes réels de Monster (préfixes 5060337 et 0070847) et un code d'un autre fabricant (3017620).
  const wiki = [
    { ean: '5060337500401', codes: ['0070847811169'] },
    { ean: '2000000000015', codes: [] }, // code interne : ne compte pas
  ]

  it('préfixe : 7 premiers chiffres de la forme à 13 chiffres ; rien pour un EAN-8 ou un code invalide', () => {
    expect(prefixeEntreprise('5060337500401')).toBe('5060337')
    expect(prefixeEntreprise('070847811169')).toBe('0070847') // UPC-A complété
    expect(prefixeEntreprise('96385074')).toBeNull()
    expect(prefixeEntreprise('5060337500402')).toBeNull()
  })

  it('pas d’avertissement si un code du Wiki (principal ou secondaire) a le même préfixe', () => {
    expect(codeInhabituel('5060337501552', wiki)).toBe(false)
    expect(codeInhabituel('070847000017', wiki)).toBe(false) // UPC-A, préfixe d'un code secondaire
  })

  it('avertissement si aucun code du Wiki n’a ce préfixe, y compris une étiquette en 20…', () => {
    expect(codeInhabituel('3017620422003', wiki)).toBe(true)
    expect(codeInhabituel('2000000000022', wiki)).toBe(true)
  })

  it('dans le doute, aucun avertissement : EAN-8, code invalide, Wiki sans code réel', () => {
    expect(codeInhabituel('96385074', wiki)).toBe(false)
    expect(codeInhabituel('3017620422004', wiki)).toBe(false)
    expect(codeInhabituel('3017620422003', [{ ean: '2000000000015', codes: [] }])).toBe(false)
    expect(codeInhabituel('3017620422003', [])).toBe(false)
  })
})
