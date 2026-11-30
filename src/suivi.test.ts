import { describe, expect, it } from 'vitest'
import { choixValide, DUREE_CHOIX, provenanceDe } from './suivi'

const T = Date.UTC(2026, 10, 9)
const enregistre = (choix: string, date: number) => JSON.stringify({ choix, date })

describe('choixValide', () => {
  it('garde un choix récent', () => {
    expect(choixValide(enregistre('oui', T), T + 1000)).toBe('oui')
    expect(choixValide(enregistre('non', T), T + 1000)).toBe('non')
  })

  it('redemande un refus après 6 mois et un accord après 13 mois', () => {
    expect(choixValide(enregistre('non', T), T + DUREE_CHOIX.non)).toBeNull()
    expect(choixValide(enregistre('oui', T), T + DUREE_CHOIX.non)).toBe('oui')
    expect(choixValide(enregistre('oui', T), T + DUREE_CHOIX.oui)).toBeNull()
  })

  it('redemande si la valeur est absente, ancienne ou illisible', () => {
    expect(choixValide(null, T)).toBeNull()
    expect(choixValide('oui', T)).toBeNull()
    expect(choixValide(enregistre('peut-etre', T), T)).toBeNull()
    expect(choixValide('{', T)).toBeNull()
  })
})

describe('provenanceDe', () => {
  const ICI = 'stackmonsters.fr'
  const CHROME = 'Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 Chrome/131.0 Mobile Safari/537.36'
  const p = (ua: string, referent = '', recherche = '') => provenanceDe(ua, referent, recherche, ICI)

  it('reconnaît TikTok : site référent, utm_source et navigateur intégré', () => {
    expect(p(CHROME, 'https://www.tiktok.com/@stackmonsters')).toBe('tiktok')
    expect(p(CHROME, 'https://vm.tiktok.com/ZMabc/')).toBe('tiktok')
    expect(p(CHROME, '', '?utm_source=TikTok&utm_medium=bio')).toBe('tiktok')
    for (const ua of [
      `${CHROME} musical_ly_2023409030 JsSdk/1.0 NetType/WIFI Channel/googleplay`,
      'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 BytedanceWebview/d8a21c6',
      'Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 Chrome/120.0 Mobile Safari/537.36 trill_340004 TikTok 34.0.4',
    ]) {
      expect(p(ua)).toBe('tiktok')
    }
  })

  it('priorité fixe : utm_source, puis site référent, puis navigateur intégré', () => {
    const TIKTOK_UA = `${CHROME} musical_ly_2023409030`
    const INSTA_UA = 'Mozilla/5.0 (iPhone) Instagram 312.0'
    expect(p(TIKTOK_UA, '', '?utm_source=instagram')).toBe('instagram') // l'utm l'emporte sur le navigateur
    expect(p(INSTA_UA, '', '?utm_source=tiktok')).toBe('tiktok') // dans les deux sens
    expect(p(INSTA_UA, 'https://www.tiktok.com/')).toBe('tiktok') // le référent l'emporte sur le navigateur
    expect(p(CHROME, 'https://l.facebook.com/', '?utm_source=tiktok')).toBe('tiktok') // l'utm sur le référent
    expect(p(INSTA_UA, '', '?utm_source=newsletter')).toBe('instagram') // utm inconnu : on passe à la suite
    expect(p(CHROME, 'https://www.google.com/', '?utm_source=newsletter')).toBe('other')
    expect(p(CHROME, '', '?utm_source=fb')).toBe('facebook')
    expect(p(CHROME, 'https://x.com/stackmonsters')).toBe('twitter')
    expect(p(CHROME, '', '?utm_source=x')).toBe('twitter')
  })

  it('garde les autres provenances', () => {
    expect(p('Mozilla/5.0 (iPhone) Instagram 312.0')).toBe('instagram')
    expect(p(CHROME, 'https://l.facebook.com/l.php')).toBe('facebook')
    expect(p(CHROME, 'https://t.co/abc')).toBe('twitter')
    expect(p(CHROME, 'https://www.google.com/')).toBe('other')
    expect(p(CHROME, `https://${ICI}/wiki`)).toBe('direct')
    expect(p(CHROME)).toBe('direct')
    expect(p(CHROME, 'pas une url')).toBe('direct')
  })
})

// Provenance des visites : cas limites (non-régressions de la recette 0.7.1, N8 ; fusionnés en 0.7.3, I-35).
const ICI = 'stackmonsters.fr'
const CHROME = 'Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 Chrome/131.0 Mobile Safari/537.36'
const SAFARI = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 Version/18.1 Mobile/15E148 Safari/604.1'
const p = (ua: string, referent = '', recherche = '') => provenanceDe(ua, referent, recherche, ICI)

describe('N8 provenance : priorité utm_source > référent > navigateur', () => {
  it('utm_source reconnu l’emporte sur un référent et un navigateur différents', () => {
    expect(p(`${CHROME} musical_ly_2023`, 'https://l.facebook.com/', '?utm_source=instagram')).toBe('instagram')
    expect(p('Mozilla/5.0 Instagram 312.0', 'https://www.tiktok.com/', '?utm_source=facebook')).toBe('facebook')
    expect(p(CHROME, 'https://t.co/abc', '?utm_source=tiktok')).toBe('tiktok')
  })

  it('utm_source inconnu ou vide : on passe au référent, puis au navigateur', () => {
    expect(p(CHROME, 'https://www.tiktok.com/', '?utm_source=newsletter')).toBe('tiktok')
    expect(p(`${CHROME} BytedanceWebview/d8a`, '', '?utm_source=')).toBe('tiktok')
    expect(p(`${CHROME} FBAN/FBIOS`, '', '?utm_source=%20')).toBe('facebook')
  })

  it('casse et espaces de utm_source ignorés', () => {
    expect(p(CHROME, '', '?utm_source=%20TIKTOK%20')).toBe('tiktok')
    expect(p(CHROME, '', '?utm_source=Instagram_Story')).toBe('instagram')
  })

  it('référents des plateformes, sous-domaines compris', () => {
    expect(p(SAFARI, 'https://lm.facebook.com/l.php?u=x')).toBe('facebook')
    expect(p(SAFARI, 'https://m.facebook.com/')).toBe('facebook')
    expect(p(SAFARI, 'https://l.instagram.com/?u=x')).toBe('instagram')
    expect(p(SAFARI, 'https://vt.tiktok.com/ZS/')).toBe('tiktok')
    expect(p(SAFARI, 'https://t.co/xyz')).toBe('twitter')
    expect(p(SAFARI, 'https://x.com/stackmonsters')).toBe('twitter')
  })

  it('pas de faux positifs sur des domaines voisins', () => {
    expect(p(SAFARI, 'https://box.com/')).toBe('other')
    expect(p(SAFARI, 'https://netflix.com/')).toBe('other')
    expect(p(SAFARI, 'https://mafb.co/')).toBe('other')
  })

  it('accès direct, référent interne, référent illisible', () => {
    expect(p(SAFARI)).toBe('direct')
    expect(p(SAFARI, 'https://stackmonsters.fr/wiki')).toBe('direct')
    expect(p(SAFARI, 'pas une url')).toBe('direct')
  })

  it('valeurs courantes des liens partagés depuis les applis (BUG-05)', () => {
    // Liens copiés depuis Instagram et Facebook : utm_source=ig / ig_web_copy_link, fb / facebook.
    expect(p(SAFARI, '', '?utm_source=fb')).toBe('facebook')
    expect(p(SAFARI, '', '?utm_source=ig')).toBe('instagram')
    for (const v of ['IG', ' ig ', 'ig_web_copy_link', 'ig-story', 'insta', 'Insta', 'instagram_bio'])
      expect(p(SAFARI, 'https://www.tiktok.com/', `?utm_source=${encodeURIComponent(v)}`), v).toBe('instagram')
    for (const v of ['fb', 'FB', 'fb_ad', 'fb-groupe', 'facebook'])
      expect(p(SAFARI, 'https://www.tiktok.com/', `?utm_source=${v}`), v).toBe('facebook')
    for (const v of ['tt', 'TT', 'tt_bio', 'tiktok']) expect(p(SAFARI, '', `?utm_source=${v}`), v).toBe('tiktok')
    expect(p(SAFARI, 'https://ig.me/m/stackmonsters')).toBe('instagram')
  })

  it('alias sans faux positifs (BUG-05)', () => {
    for (const v of ['big', 'pig', 'igloo', 'instance', 'fbi', 'fbx', 'ttl', 'butt', 'newsletter'])
      expect(p(SAFARI, '', `?utm_source=${v}`), v).toBe('direct')
    expect(p(SAFARI, 'https://big.com/')).toBe('other')
    expect(p(SAFARI, 'https://tt.com/')).toBe('other')
  })
})
