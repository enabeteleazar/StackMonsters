import { describe, expect, it, vi } from 'vitest'
import {
  canetteDepuisFiche, commeNouvelle, creerVerrou, decider, estConflit, identification, libelles, messageAjout,
} from './carteScan'
import type { FicheWiki } from './types'

const fiche = (ean = '5060337500401', autres: Partial<FicheWiki> = {}): FicheWiki => ({
  ean, nom: 'Monster Mango Loco', volume: '500 ml', categorie: 'Juice', flavor: 'Mango', status: '', region: 'Europe',
  variante: 'Standard', description: 'texte', photo: 'v1', codes: [], ...autres,
})

const attendre = () => new Promise<void>((r) => setTimeout(r, 0))

describe('carte de scan : verrou des appuis (cas 6, clics multiples)', () => {
  it('trois appuis rapprochés ne lancent qu’une requête', async () => {
    const verrou = creerVerrou()
    let fin!: (v: number) => void
    const action = vi.fn(() => new Promise<number>((r) => (fin = r)))
    const issues = [decider(verrou, action), decider(verrou, action), decider(verrou, action)]
    expect(action).toHaveBeenCalledTimes(1)
    fin(2)
    const [a, b, c] = await Promise.all(issues)
    expect(a).toEqual({ statut: 'ok', valeur: 2 })
    expect(b).toEqual({ statut: 'ignore' })
    expect(c).toEqual({ statut: 'ignore' })
  })

  it('après un succès, le verrou reste pris : aucun deuxième ajout', async () => {
    const verrou = creerVerrou()
    const action = vi.fn(async () => 1)
    await decider(verrou, action)
    expect(await decider(verrou, action)).toEqual({ statut: 'ignore' })
    expect(action).toHaveBeenCalledTimes(1)
    expect(verrou.pris).toBe(true)
  })

  it('après un échec, le verrou est libéré : l’utilisateur peut décider de nouveau', async () => {
    const verrou = creerVerrou()
    const erreur = Object.assign(new Error('409'), { status: 409 })
    const issue = await decider(verrou, () => Promise.reject(erreur))
    expect(issue).toEqual({ statut: 'echec', erreur })
    expect(verrou.pris).toBe(false)
    await attendre()
    expect((await decider(verrou, async () => 'ok')).statut).toBe('ok')
  })
})

describe('carte de scan : conflits', () => {
  it('reconnaît une réponse 409 (déjà possédée, quantité changée), pas les autres', () => {
    expect(estConflit({ status: 409 })).toBe(true)
    expect(estConflit({ status: 404 })).toBe(false)
    expect(estConflit(new TypeError('Failed to fetch'))).toBe(false)
    expect(estConflit(null)).toBe(false)
  })
})

describe('carte de scan : libellés (tutoiement, cas A et B)', () => {
  it('nouvelle canette : « Ajouter », sans badge ni quantité', () => {
    expect(libelles('nouvelle', 1)).toEqual({ badge: null, quantite: null, principal: 'Ajouter' })
  })

  it('canette possédée : badge, nombre d’exemplaires et « Ajouter quand même »', () => {
    expect(libelles('possedee', 1)).toEqual({
      badge: 'Déjà dans ta collection', quantite: '1 exemplaire', principal: 'Ajouter quand même',
    })
    expect(libelles('possedee', 3).quantite).toBe('3 exemplaires')
  })

  it('notifications après un ajout validé', () => {
    expect(messageAjout('possedee', 'Mango', 2)).toBe('Exemplaire ajouté · Mango × 2')
    expect(messageAjout('nouvelle', 'Mango', 1)).toBe('Ajoutée à ta collection · Mango')
    expect(messageAjout('nouvelle', 'Mango', 1, 'Pleine')).toBe('Ajoutée à ta collection · Pleine')
    expect(messageAjout('nouvelle', '', 1)).toBe('Ajoutée à ta collection · Canette')
  })
})

describe('carte de scan : identification', () => {
  it('« Monster » et la gamme, puis volume, variante, saveur et région', () => {
    expect(identification(fiche())).toEqual({ marque: 'Monster · Juice', details: ['500 ml', 'Standard', 'Mango', 'Europe'] })
  })

  it('sans gamme : « Monster » seul ; valeurs vides et répétitions écartées', () => {
    expect(identification(fiche(undefined, { categorie: '', variante: '', flavor: '500 ML', region: '' }))).toEqual({
      marque: 'Monster', details: ['500 ml'],
    })
  })

  it('gamme déjà préfixée par Monster : pas de répétition', () => {
    expect(identification(fiche(undefined, { categorie: 'Monster Ultra' })).marque).toBe('Monster Ultra')
  })
})

describe('carte de scan : canette proposée', () => {
  it('depuis une fiche : un exemplaire, champs du Wiki, sans photo jointe d’avance', () => {
    const c = canetteDepuisFiche(fiche())
    expect(c).toMatchObject({ ean: '5060337500401', nom: 'Monster Mango Loco', nb: 1, variante: 'Standard', photo: null })
  })

  it('canette disparue de la collection : repart sans quantité, état ni notes (cas 10 : autre code, autre fiche)', () => {
    const c = commeNouvelle({ ...canetteDepuisFiche(fiche('5060337500418')), nb: 4, etat: 'Pleine', notes: 'x' })
    expect(c).toMatchObject({ ean: '5060337500418', nb: 1, notes: '', etat: 'Vide' })
  })
})
