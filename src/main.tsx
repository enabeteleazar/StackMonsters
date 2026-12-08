import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import '@fontsource/oswald/latin-400.css'
import '@fontsource/oswald/latin-500.css'
import '@fontsource/oswald/latin-600.css'
import '@fontsource/oswald/latin-700.css'
import '@fontsource/bebas-neue/latin-400.css'
import App from './App'
import SiteVitrine from './components/SiteVitrine'
import Consentement from './components/Consentement'
import SeulementMobile from './components/SeulementMobile'
import './styles.css'
import { initSuivi } from './suivi'

const estPwaInstallee = window.matchMedia('(display-mode: standalone)').matches ||
  (navigator as Navigator & { standalone?: boolean }).standalone === true
const afficherApplication = window.location.pathname === '/app' || window.location.pathname === '/app/' ||
  (window.location.pathname === '/' && estPwaInstallee)

createRoot(document.getElementById('racine')!).render(
  <StrictMode>
    {afficherApplication ? <App /> : <SiteVitrine />}
    <Consentement />
  </StrictMode>,
)

// Écran réservé aux ordinateurs (index.html), dans l'univers de l'accueil public.
const ordinateur = document.getElementById('seulement-mobile')
if (ordinateur && afficherApplication) createRoot(ordinateur).render(<SeulementMobile />)

// Sur ordinateur, la politique de confidentialité (lien du pied de page) reste lisible : elle seule
// remplace l'écran « Site développé pour mobile » (voir styles.css).
const suivreConfidentialite = () =>
  document.documentElement.classList.toggle('voir-confidentialite', window.location.hash === '#confidentialite')
suivreConfidentialite()
window.addEventListener('hashchange', suivreConfidentialite)

initSuivi()

// PWA : le service worker met l'appli et la dernière collection en cache.
if ('serviceWorker' in navigator && import.meta.env.PROD) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {})
  })
}
