import { describe, expect, it } from 'vitest'
import { dateSuppression, dateSuppressionSiDemandee } from './suppression'

describe('suppression du compte (délai de grâce)', () => {
  it('annonce la date 30 jours plus tard, au format JJ/MM/AAAA', () => {
    expect(dateSuppressionSiDemandee(new Date('2026-11-28T10:00:00Z'))).toBe('28/12/2026')
    expect(dateSuppressionSiDemandee(new Date('2026-02-01T12:00:00Z'))).toBe('03/03/2026')
  })

  it('affiche la date du serveur en heure de Paris', () => {
    expect(dateSuppression('2026-12-28T10:00:00.123456+00:00')).toBe('28/12/2026')
    // 23 h 30 UTC le 31/12 : déjà le 1er janvier à Paris.
    expect(dateSuppression('2026-12-31T23:30:00+00:00')).toBe('01/01/2027')
  })
})
