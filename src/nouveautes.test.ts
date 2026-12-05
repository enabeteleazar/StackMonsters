import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { lireChangelog, nombreElements, NOUVEAUTES, pourLecteur, typeRubrique, type Nouveautes } from './nouveautes'

const tous = (n: Nouveautes) => n.versions.flatMap((v) => v.rubriques.flatMap((r) => r.elements))
const texteDe = (n: Nouveautes) => JSON.stringify(n)
const version = (n: Nouveautes, numero: string) => n.versions.find((v) => v.numero === numero)!

describe('Nouveautés : lecture de CHANGELOG.md', () => {
  it('le bundle embarque CHANGELOG.md tel quel (aucune double saisie)', () => {
    const fichier = readFileSync(resolve(__dirname, '../CHANGELOG.md'), 'utf8')
    expect(NOUVEAUTES).toEqual(lireChangelog(fichier))
  })

  it('versions dans l’ordre du fichier, avec dates et résumé', () => {
    expect(NOUVEAUTES.intro).toMatch(/de la plus récente à la plus ancienne/)
    expect(NOUVEAUTES.versions.map((v) => v.numero)).toEqual(['0.7.4', '0.7.3', '0.7.2', '0.7.1', '0.7.0'])
    const [v074, v073, v072, v071, v070] = NOUVEAUTES.versions
    // 0.7.4 publiée le 05/12/2026 (correctif SM-039, SM-040, SM-041) : dernière version, plus aucune version en cours.
    expect(v074).toMatchObject({ date: '5 décembre 2026', dateIso: '2026-12-05', enCours: false, publiee: true })
    expect(v074.resume).toMatch(/^Correctif du lecteur de code-barres/)
    // Correctif SM-039/040/041 : trois éléments dans la rubrique du lecteur de code-barres.
    expect(v074.rubriques.map((r) => [r.titre, r.type, r.elements.length])).toEqual([['Lecteur de code-barres', 'nouveaute', 3]])
    expect(NOUVEAUTES.versions.filter((v) => v.enCours)).toEqual([])
    expect(v073).toMatchObject({ date: '5 décembre 2026', dateIso: '2026-12-05', enCours: false, publiee: true })
    expect(v073.resume).toMatch(/^Le lecteur de code-barres n'ajoute plus rien/)
    expect(v073.rubriques.map((r) => [r.titre, r.type])).toEqual([
      ['Lecteur de code-barres', 'nouveaute'],
      ['Rapidité', 'nouveaute'],
      ['Fiabilité et sécurité', 'correction'],
      ['Coulisses (sans effet visible)', 'coulisses'],
    ])
    expect(NOUVEAUTES.versions.filter((v) => !v.enCours)[0]).toBe(v074)
    expect(v072.date).toBe('30 novembre 2026')
    expect(v072.dateIso).toBe('2026-11-30')
    expect(v072.publiee).toBe(true)
    expect(v072.enCours).toBe(false)
    expect(v072.resume).toMatch(/^Cette version regroupe/)
    expect(v071.publiee).toBe(false)
    expect(v071.rubriques).toEqual([])
    expect(v071.resume).toContain('**0.7.2**')
    expect(v070.dateIso).toBe('2026-11-23')
  })

  it('titre en gras avant « : », tickets retirés du texte, sous-liste en détails', () => {
    const v072 = version(NOUVEAUTES, '0.7.2')
    const lecteur = v072.rubriques.find((r) => r.titre === 'Lecteur de code-barres')!
    expect(lecteur.elements[0]).toEqual({
      type: 'nouveaute', titre: 'Lampe', tickets: ['#47'], details: [],
      texte: 'Un bouton allume le flash du téléphone pour scanner dans un endroit sombre.',
    })
    // Gras au milieu de la phrase : pas de titre, le gras reste dans le texte.
    expect(lecteur.elements[1].titre).toBeUndefined()
    expect(lecteur.elements[1].texte).toMatch(/^\*\*Zoom\*\* ×1/)
    const badge = lecteur.elements.find((e) => e.tickets.includes('#51'))!
    expect(badge.details).toHaveLength(3)
    expect(badge.details[0]).toBe('coche verte : **nouvelle canette** ajoutée à la collection ;')
    expect(tous(NOUVEAUTES).every((e) => !/\(#\d/.test(e.texte))).toBe(true)
  })

  it('types : compatibilité iOS « à savoir » (pas une correction), coulisses à part', () => {
    expect(typeRubrique('Compatibilité')).toBe('a-savoir')
    expect(typeRubrique('Coulisses (sans effet visible)')).toBe('coulisses')
    expect(typeRubrique('Fiabilité et sécurité')).toBe('correction')
    expect(typeRubrique('Corrections')).toBe('correction')
    expect(typeRubrique('Wiki des canettes')).toBe('nouveaute')
    const ios = tous(NOUVEAUTES).find((e) => e.texte.includes('iOS 16.4'))!
    expect(ios.type).toBe('a-savoir')
    // Correctif rangé dans une rubrique de nouveautés.
    expect(tous(NOUVEAUTES).find((e) => e.tickets.includes('#32'))!.type).toBe('correction')
    const coulisses = (numero: string) => tous({ versions: [version(NOUVEAUTES, numero)] }).filter((e) => e.type === 'coulisses')
    expect(coulisses('0.7.2').map((e) => e.tickets)).toEqual([[], ['#25'], ['#31']])
    expect(coulisses('0.7.3').map((e) => e.titre)).toEqual(['Administration déplacée', 'Fusion de fiches du Wiki', undefined])
    expect(tous(NOUVEAUTES).filter((e) => e.type === 'coulisses')).toHaveLength(6)
  })
})

describe('Nouveautés : rubrique Coulisses réservée à l’administration', () => {
  it('masquée pour un membre : ni élément ni rubrique Coulisses', () => {
    const membre = pourLecteur(NOUVEAUTES, false)
    expect(tous(membre).some((e) => e.type === 'coulisses')).toBe(false)
    expect(membre.versions.flatMap((v) => v.rubriques).some((r) => r.type === 'coulisses')).toBe(false)
    expect(texteDe(membre)).not.toMatch(/Coulisses|Vite 8|Notification de test|#25|#31|Administration déplacée|Fusion de fiches|tableau de bord/)
    expect(nombreElements(version(membre, '0.7.3'))).toBe(nombreElements(version(NOUVEAUTES, '0.7.3')) - 3)
    // Le reste est intact : nouveautés, corrections et « à savoir » sont visibles par tous.
    expect(nombreElements(version(membre, '0.7.2'))).toBe(nombreElements(version(NOUVEAUTES, '0.7.2')) - 3)
    expect(tous(membre).some((e) => e.type === 'a-savoir')).toBe(true)
    expect(tous(membre).some((e) => e.type === 'correction')).toBe(true)
  })

  it('visible pour un admin', () => {
    const admin = pourLecteur(NOUVEAUTES, true)
    expect(version(admin, '0.7.3').rubriques.find((r) => r.type === 'coulisses')!.elements.map((e) => e.titre))
      .toEqual(['Administration déplacée', 'Fusion de fiches du Wiki', undefined])
    const coulisses = version(admin, '0.7.2').rubriques.find((r) => r.type === 'coulisses')!
    expect(coulisses.titre).toBe('Coulisses (sans effet visible)')
    expect(coulisses.elements.map((e) => e.texte)).toEqual([
      expect.stringMatching(/^Outils de construction/),
      expect.stringMatching(/contact@stackmonsters\.fr/),
      expect.stringMatching(/^Notification de test/),
    ])
  })

  it('une rubrique entièrement « coulisses » disparaît pour un membre, la version reste', () => {
    const n = lireChangelog('## 1.0 — 1 janvier 2027\n\n### Coulisses\n- Interne.\n')
    expect(pourLecteur(n, false).versions).toEqual([{ ...n.versions[0], rubriques: [] }])
    expect(nombreElements(pourLecteur(n, true).versions[0])).toBe(1)
  })
})

describe('Nouveautés : version « en cours »', () => {
  it('reconnue dans le CHANGELOG, sans être publiée', () => {
    const n = lireChangelog('## 2.0 — en cours\n\nEn préparation.\n\n## 1.0 — 1 janvier 2027\n\n### Wiki\n- Ajout.\n')
    expect(n.versions.map((v) => [v.numero, v.enCours, v.publiee])).toEqual([['2.0', true, false], ['1.0', false, true]])
    expect(n.versions[0].resume).toBe('En préparation.')
  })
})
