import { useEffect, useMemo, useState, lazy, Suspense } from 'react'
import { ArrowRight, BookOpen, Check, Crown, ExternalLink, Info, Layers3, Menu, Rocket, Star, Trophy, X, Mail, ShieldCheck, Search, ChevronDown } from 'lucide-react'
import './SiteVitrine.css'
import informations from '../data/informations-legales.json'
const Confidentialite = lazy(() => import('./Confidentialite'))

type Page = 'accueil' | 'top-des-canettes' | 'tier-list' | 'a-propos' | 'confidentialite'
type Can = { id: string; name: string; brand: string; color: string }

const canettes: Can[] = [
  { id: 'monster-original', name: 'Original', brand: 'Monster', color: '#8acb21' },
  { id: 'ultra-white', name: 'Ultra White', brand: 'Monster', color: '#dce4df' },
  { id: 'mango-loco', name: 'Mango Loco', brand: 'Monster', color: '#ef9b27' },
  { id: 'pipeline-punch', name: 'Pipeline Punch', brand: 'Monster', color: '#d95b91' },
  { id: 'red-bull', name: 'Energy Drink', brand: 'Red Bull', color: '#1766bd' },
  { id: 'rockstar', name: 'Original', brand: 'Rockstar', color: '#e9b91d' },
  { id: 'ultra-paradise', name: 'Ultra Paradise', brand: 'Monster', color: '#47b77b' },
  { id: 'pacific-punch', name: 'Pacific Punch', brand: 'Monster', color: '#bb334b' },
]
const tiers = [
  { id: 'S', name: 'Indispensable', color: '#ef6b70' },
  { id: 'A', name: 'Excellent', color: '#f3a64c' },
  { id: 'B', name: 'Très bon', color: '#e6d65c' },
  { id: 'C', name: 'À découvrir', color: '#91c96a' },
  { id: 'D', name: 'Moins mon style', color: '#75a9d8' },
]
const topItems = [
  { rank: 1, name: 'Ultra White', brand: 'Monster Ultra', color: '#e1e9e2', note: 'La référence sans sucre' },
  { rank: 2, name: 'Mango Loco', brand: 'Monster Juice', color: '#ed9d2c', note: 'Un profil fruité et généreux' },
  { rank: 3, name: 'Original', brand: 'Monster Energy', color: '#8acb21', note: 'Le grand classique' },
  { rank: 4, name: 'Pipeline Punch', brand: 'Monster Juice', color: '#d95b91', note: 'Une recette aux notes tropicales' },
  { rank: 5, name: 'Energy Drink', brand: 'Red Bull', color: '#1766bd', note: 'Un incontournable du rayon' },
]

function PhotoSlot({ label = 'Photo réelle de canette à ajouter', small = false }: { label?: string; small?: boolean }) {
  return <span className={small ? 'sv-photo-slot sv-photo-slot-small' : 'sv-photo-slot'} role="img" aria-label={label}><span aria-hidden="true">PHOTO</span></span>
}

function AppButton() {
  return <a className="sv-app-button" href="/app">Accéder à l’application <ExternalLink size={16} /></a>
}

export default function SiteVitrine() {
  const [page, setPage] = useState<Page>(() => {
    const path = window.location.pathname.replace(/\/$/, '') || '/'
    if (path === '/top-des-canettes') return 'top-des-canettes'
    if (path === '/tier-list') return 'tier-list'
    if (path === '/a-propos') return 'a-propos'
    if (path === '/confidentialite') return 'confidentialite'
    return 'accueil'
  })
  const [mobileMenu, setMobileMenu] = useState(false)
  const [assignations, setAssignations] = useState<Record<string, string>>({})
  const [selectedTier, setSelectedTier] = useState('S')
  const [copied, setCopied] = useState(false)
  const [rechercheWiki, setRechercheWiki] = useState('')
  const [filtreWiki, setFiltreWiki] = useState('Toutes')

  const choisirPage = (next: Page) => {
    const path = next === 'accueil' ? '/' : `/${next}`
    window.history.pushState({}, '', path)
    setPage(next)
    setMobileMenu(false)
    window.scrollTo({ top: 0, behavior: 'smooth' })
  }

  useEffect(() => {
    const onPopState = () => {
      const path = window.location.pathname.replace(/\/$/, '') || '/'
      setPage(path === '/top-des-canettes' ? 'top-des-canettes' : path === '/tier-list' ? 'tier-list' : path === '/a-propos' ? 'a-propos' : path === '/confidentialite' ? 'confidentialite' : 'accueil')
      setMobileMenu(false)
    }
    window.addEventListener('popstate', onPopState)
    return () => window.removeEventListener('popstate', onPopState)
  }, [])

  useEffect(() => {
    const chemin = window.location.pathname.replace(/\/+$/, '') || '/'
    const current = informations.seo.pages.find((entry) => entry.path === chemin) ?? informations.seo.pages[0]
    const url = `https://stackmonsters.fr${chemin}`
    document.title = current.title
    const metas: Array<[string, string, string]> = [
      ['name', 'description', current.description],
      ['property', 'og:title', current.title],
      ['property', 'og:description', current.ogDescription],
      ['property', 'og:url', url],
      ['name', 'twitter:title', current.title],
      ['name', 'twitter:description', current.description],
    ]
    for (const [attribute, key, value] of metas) {
      const element = document.querySelector<HTMLMetaElement>(`meta[${attribute}="${key}"]`)
      if (element) element.content = value
    }
    const canonical = document.querySelector<HTMLLinkElement>('link[rel="canonical"]')
    if (canonical) canonical.href = url
  }, [page])

  const disponibles = useMemo(() => canettes.filter((c) => !assignations[c.id]), [assignations])
  const partager = async () => {
    const texte = tiers.map((t) => `${t.id} — ${canettes.filter((c) => assignations[c.id] === t.id).map((c) => c.brand + ' ' + c.name).join(', ') || '—'}`).join('\n')
    try {
      await navigator.clipboard.writeText('Ma Tier List StackMonsters\n' + texte)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 2200)
    } catch {
      setCopied(false)
    }
  }

  const navigation: { id: Page; label: string; icon: typeof Trophy }[] = [
    { id: 'accueil', label: 'Accueil', icon: Rocket },
    { id: 'top-des-canettes', label: 'Top des canettes', icon: Trophy },
    { id: 'tier-list', label: 'Tier List', icon: Layers3 },
    { id: 'a-propos', label: 'À propos', icon: Info },
  ]

  return <div className="sv-site">
    <header className="sv-header">
      <a className="sv-brand" href="/" onClick={(e) => { e.preventDefault(); choisirPage('accueil') }} aria-label="StackMonsters, accueil">
        <img className="sv-brand-logo" src="/images/logo-badge.svg" alt="" /><span>STACK<em>MONSTERS</em></span>
      </a>
      <button className="sv-menu-toggle" type="button" onClick={() => setMobileMenu(!mobileMenu)} aria-label={mobileMenu ? 'Fermer le menu' : 'Ouvrir le menu'} aria-expanded={mobileMenu} aria-controls="sv-navigation">{mobileMenu ? <X /> : <Menu />}</button>
      <nav id="sv-navigation" className={mobileMenu ? 'sv-nav sv-nav-open' : 'sv-nav'} aria-label="Navigation principale">
        {navigation.map((item) => <button type="button" key={item.id} className={page === item.id ? 'sv-nav-link active' : 'sv-nav-link'} aria-current={page === item.id ? 'page' : undefined} onClick={() => choisirPage(item.id)}>{item.label}</button>)}
      </nav>
      <AppButton />
    </header>

    <main>
      {page === 'accueil' && <div className="sv-page sv-home">
        <section className="sv-wiki-intro">
          <div className="sv-wiki-banner">
            <div className="sv-wiki-banner-copy">
              <span className="sv-eyebrow"><span /> LE CATALOGUE DES COLLECTIONNEURS</span>
              <h1>Wiki <em>Monster</em></h1>
              <p>Découvre les canettes de la communauté et explore un univers qui ne tient qu’en 473 ml.</p>
            </div>
            <img src="/images/monster-mega-detouree.webp" alt="Canette Monster Energy" />
          </div>
          <label className="sv-wiki-search">
            <Search size={21} aria-hidden="true" />
            <input value={rechercheWiki} onChange={e => setRechercheWiki(e.target.value)} placeholder="Rechercher une canette..." aria-label="Rechercher une canette" />
            {rechercheWiki && <button type="button" onClick={() => setRechercheWiki('')} aria-label="Effacer la recherche"><X size={17}/></button>}
          </label>
          <div className="sv-wiki-filters" aria-label="Filtrer les canettes">
            {['Toutes', 'Monster', 'Java', 'Ultra', 'Juiced'].map(filter => <button key={filter} type="button" className={filtreWiki===filter?'active':''} onClick={() => setFiltreWiki(filter)}>{filter}<ChevronDown size={14}/></button>)}
          </div>
        </section>

        <section className="sv-wiki-content">
          <div className="sv-wiki-catalog">
            <div className="sv-wiki-section-head"><div><span className="sv-eyebrow">LE WIKI COMMUNAUTAIRE</span><h2>À explorer</h2></div><span className="sv-wiki-count">CATALOGUE</span></div>
            <div className="sv-wiki-cards">
              {[
                {name:'Monster Energy',sub:'Original',category:'Monster',badge:'Monster',color:'#8acb21',variants:'8 variantes',kind:'monster'},
                {name:'Monster Ultra',sub:'Ultra White',category:'Ultra',badge:'Ultra',color:'#dce4df',variants:'6 variantes',kind:'ultra'},
                {name:'Java Monster',sub:'Mean Bean',category:'Java',badge:'Java',color:'#d5a13c',variants:'4 variantes',kind:'java'},
                {name:'Juiced Monster',sub:'Mango Loco',category:'Juiced',badge:'Juiced',color:'#27a9c5',variants:'5 variantes',kind:'juiced'}
              ].filter(item => (filtreWiki==='Toutes'||item.category===filtreWiki) && (item.name+' '+item.sub).toLowerCase().includes(rechercheWiki.toLowerCase())).map(item =>
                <button className="sv-wiki-card" type="button" key={item.category} onClick={() => {setRechercheWiki(item.name);setFiltreWiki(item.category)}}>
                  <span className="sv-wiki-card-art" style={{'--can-color':item.color} as React.CSSProperties}>
                    <span className="sv-wiki-can"><i>M</i><small>{item.category==='Java'?'COFFEE':item.category==='Juiced'?'JUICE':'ENERGY'}</small></span>
                    <span className="sv-wiki-badge">{item.badge}</span>
                  </span>
                  <span className="sv-wiki-card-info"><b>{item.name}</b><span>{item.sub}</span><small>{item.variants}</small></span><ArrowRight size={19}/>
                </button>
              )}
              {[
                {name:'Monster Energy',sub:'Original',category:'Monster',badge:'Monster',color:'#8acb21',variants:'8 variantes'},
                {name:'Monster Ultra',sub:'Ultra White',category:'Ultra',badge:'Ultra',color:'#dce4df',variants:'6 variantes'},
                {name:'Java Monster',sub:'Mean Bean',category:'Java',badge:'Java',color:'#d5a13c',variants:'4 variantes'},
                {name:'Juiced Monster',sub:'Mango Loco',category:'Juiced',badge:'Juiced',color:'#27a9c5',variants:'5 variantes'}
              ].filter(item => (filtreWiki==='Toutes'||item.category===filtreWiki) && (item.name+' '+item.sub).toLowerCase().includes(rechercheWiki.toLowerCase())).length===0 && <p className="sv-wiki-empty">Aucune canette ne correspond à ta recherche.</p>}
            </div>
            <a className="sv-wiki-more" href="/app">Explorer tout le Wiki <ArrowRight size={17}/></a>
          </div>

          <aside className="sv-wiki-detail">
            <div className="sv-wiki-detail-top"><button type="button" onClick={() => {setRechercheWiki('');setFiltreWiki('Toutes')}}><ArrowRight size={16}/> Retour</button><span>MONSTER</span></div>
            <div className="sv-wiki-product">
              <div className="sv-wiki-product-can"><img src="/images/monster-mega-detouree.webp" alt="Monster Energy Original" /></div>
              <div className="sv-wiki-product-copy"><h2>Monster<br/>Energy</h2><div className="sv-wiki-rating"><Star size={18} fill="currentColor"/> <b>Fiche communautaire</b></div><p>La canette iconique. Retrouve ses informations, ses variantes et les exemplaires à ajouter à ta collection.</p></div>
            </div>
            <div className="sv-wiki-specs"><div><span>◉</span><small>Origine</small><b>États-Unis</b></div><div><span>▣</span><small>Contenance</small><b>473 ml</b></div><div><span>◇</span><small>Gamme</small><b>Energy</b></div></div>
            <div className="sv-wiki-variants-head"><b>Variantes</b><a href="/app">Voir tout <ArrowRight size={15}/></a></div>
            <div className="sv-wiki-variants">{['Original','Zero Sugar','Ultra','Juiced'].map((name,i)=><div key={name}><span className={'sv-wiki-variant-can v'+i}><i>M</i></span><small>{name}</small></div>)}</div>
            <a className="sv-wiki-detail-cta" href="/app">Voir la fiche dans l’application <ArrowRight size={16}/></a>
          </aside>
        </section>
        <section className="sv-wiki-bottom"><div><span className="sv-eyebrow">TA COLLECTION COMMENCE ICI</span><h2>Chaque canette a<br/><em>son histoire.</em></h2></div><a className="sv-primary" href="/app">Rejoindre StackMonsters <ArrowRight size={18}/></a></section>
      </div>}

      {page === 'top-des-canettes' && <div className="sv-page">
        <section className="sv-page-hero"><span className="sv-eyebrow">À découvrir</span><h1>Le <em>Top des canettes</em></h1><p>Une sélection de canettes pour explorer de nouvelles saveurs, retrouver des classiques et enrichir ta collection.</p></section>
        <section className="sv-top-list"><div className="sv-list-head"><span>NOTRE SÉLECTION DE DÉPART</span><span className="sv-demo-label">APERÇU MVP</span></div>{topItems.map((item)=><article className="sv-top-item" key={item.rank}><span className="sv-rank">{String(item.rank).padStart(2,'0')}</span><PhotoSlot label={`Photo de ${item.brand} ${item.name} à ajouter`}/><div className="sv-top-name"><b>{item.name}</b><span>{item.brand}</span><small>{item.note}</small></div><span className="sv-top-tag">{item.rank === 1 ? 'À tester' : item.rank < 4 ? 'Classique' : 'À découvrir'}</span></article>)}</section>
        <p className="sv-note">Cette première version présente une sélection éditoriale. À terme, le classement évoluera automatiquement selon les canettes les plus ajoutées aux collections des membres StackMonsters.</p>
        <div className="sv-centered"><a className="sv-primary" href="/app">Ajouter des canettes à ma collection <ArrowRight size={18}/></a></div>
      </div>}

      {page === 'tier-list' && <div className="sv-page">
        <section className="sv-page-hero"><span className="sv-eyebrow">À toi de classer</span><h1>Crée ta <em>Tier List</em></h1><p>Place les canettes dans tes catégories, compose ton classement et partage tes préférences avec les autres collectionneurs.</p></section>
        <section className="sv-tier-workspace"><div className="sv-tier-board">{tiers.map(t=><div className="sv-tier-row" key={t.id}><button className={selectedTier===t.id?'sv-tier-label selected':'sv-tier-label'} style={{'--tier-color':t.color} as React.CSSProperties} onClick={()=>setSelectedTier(t.id)}><b>{t.id}</b><span>{t.name}</span></button><div className="sv-tier-drop" onDragOver={e=>e.preventDefault()} onDrop={e=>{const id=e.dataTransfer.getData('text/plain');if(id)setAssignations(a=>({...a,[id]:t.id}))}}>{canettes.filter(c=>assignations[c.id]===t.id).map(c=><button className="sv-tier-can" key={c.id} onClick={()=>setAssignations(a=>({...a,[c.id]:''}))} title="Retirer de la catégorie"><PhotoSlot label={`Photo de ${c.brand} ${c.name} à ajouter`} small/><span>{c.name}</span></button>)}</div></div>)}</div>
          <aside className="sv-tier-pool"><h3>Canettes à classer</h3><p>Sélectionne une catégorie puis touche une canette, ou glisse-la dans une ligne.</p><div className="sv-pool-grid">{disponibles.map(c=><button key={c.id} className="sv-pool-can" draggable onDragStart={e=>e.dataTransfer.setData('text/plain',c.id)} onClick={()=>setAssignations(a=>({...a,[c.id]:selectedTier}))}><PhotoSlot label={`Photo de ${c.brand} ${c.name} à ajouter`} small/><span>{c.brand}<b>{c.name}</b></span></button>)}</div></aside>
        </section>
        <div className="sv-tier-actions"><button className="sv-secondary" onClick={()=>setAssignations({})}>Réinitialiser</button><button className="sv-primary" onClick={partager}>{copied?<><Check size={17}/> Copié !</>:<>Copier ma Tier List <ArrowRight size={17}/></>}</button></div>
        <p className="sv-note">La Tier List MVP fonctionne dans ton navigateur. La sauvegarde de compte et le partage public seront ajoutés dans une prochaine étape.</p>
      </div>}

      {page === 'a-propos' && <div className="sv-page sv-about">
        <section className="sv-page-hero"><span className="sv-eyebrow">Notre histoire</span><h1>Une passion.<br /><em>Des milliers de canettes.</em></h1><p>StackMonsters est un espace imaginé pour celles et ceux qui aiment découvrir, collectionner et conserver la trace de leurs canettes.</p></section>
        <section className="sv-about-grid"><article className="sv-about-card sv-about-main"><Crown size={30}/><h2>Pourquoi StackMonsters ?</h2><p>Parce qu’une collection mérite mieux que des photos éparpillées et des listes oubliées. Nous construisons un outil simple pour cataloguer ses trouvailles, suivre sa collection et explorer un catalogue commun.</p></article><article className="sv-about-card"><Layers3 size={28}/><h2>Collectionner</h2><p>Garde une trace de tes canettes et retrouve facilement celles que tu possèdes.</p></article><article className="sv-about-card"><BookOpen size={28}/><h2>Découvrir</h2><p>Explore le Wiki et repère les canettes que tu aimerais ajouter à ta collection.</p></article><article className="sv-about-card"><Star size={28}/><h2>Échanger</h2><p>Repère les canettes recherchées et organise tes échanges avec d’autres collectionneurs.</p></article></section>
        <section className="sv-bottom-cta"><div><span className="sv-eyebrow">L’aventure commence ici</span><h2>Bienvenue chez<br /><em>StackMonsters.</em></h2></div><a className="sv-primary" href="/app">Accéder à l’application <ArrowRight size={18}/></a></section>
      </div>}

      {page === 'confidentialite' && <Suspense fallback={<div className="sv-page" role="status">Chargement de la page…</div>}><Confidentialite integrated onRetour={() => choisirPage('accueil')} /></Suspense>}
    </main>
    <footer className="sv-footer">
      <a className="sv-brand" href="/" onClick={e=>{e.preventDefault();choisirPage('accueil')}}><img className="sv-brand-logo" src="/images/logo-badge.svg" alt="" /><span>STACK<em>MONSTERS</em></span></a>
      <span>La passion des canettes, collectionnée ensemble. <a className="sv-credit" href="https://devstream-solutions.vercel.app" target="_blank" rel="noopener noreferrer">Site réalisé par Devstream Solution <ExternalLink size={12} /></a></span>
    </footer>
    <section className="sv-legal" aria-label="Informations légales et contact">
      <p className="sv-footer-signature"><strong>StackMonsters</strong> — Ta collection Monster, au même endroit.</p>
      <p className="sv-footer-instagram">
        Rejoins la communauté pour découvrir les coulisses du projet et ne rien manquer des nouveautés.
      </p>
      <nav className="sv-social-links" aria-label="Réseaux sociaux">
        {[
          { name: 'Facebook', url: import.meta.env.VITE_FACEBOOK_URL?.trim(), icon: 'facebook' },
          { name: 'Instagram', url: import.meta.env.VITE_INSTAGRAM_URL?.trim(), icon: 'instagram' },
          { name: 'TikTok', url: import.meta.env.VITE_TIKTOK_URL?.trim(), icon: 'tiktok' },
        ].map(({ name, url, icon }) => {
          const mark = icon === 'facebook'
            ? <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M13.5 21v-8h2.7l.4-3.1h-3.1v-2c0-.9.3-1.5 1.6-1.5h1.7V3.6c-.3 0-1.3-.1-2.5-.1-2.5 0-4.2 1.5-4.2 4.3v2.1H7.3V13h2.8v8z" fill="currentColor"/></svg>
            : icon === 'instagram'
              ? <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="5" fill="none" stroke="currentColor" strokeWidth="2"/><circle cx="12" cy="12" r="4" fill="none" stroke="currentColor" strokeWidth="2"/><circle cx="17.5" cy="6.8" r="1.2" fill="currentColor"/></svg>
              : <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M16.6 3c.3 2 1.4 3.2 3.4 3.4v3.1a8 8 0 0 1-3.4-.9v6.2c0 3.6-2.5 6-6 6a5.6 5.6 0 0 1-5.8-5.7c0-3.7 3.4-6.4 7.1-5.6v3.4c-1.8-.6-3.7.4-3.7 2.2a2.3 2.3 0 0 0 2.4 2.3c1.5 0 2.5-.9 2.5-2.8V3z" fill="currentColor"/></svg>;
          return url
            ? <a key={name} href={url} target="_blank" rel="noopener noreferrer" aria-label={name} title={name}>{mark}</a>
            : <span key={name} aria-label={name} title={name}>{mark}</span>;
        })}
      </nav>
      <p>© {new Date().getFullYear()} StackMonsters. Tous droits réservés.</p>
      <p>
        StackMonsters est un projet indépendant, non affilié à Monster Energy et non édité par la marque.
        Photo (détourée) :{' '}
        <a href="https://commons.wikimedia.org/wiki/File:Monster_Energy_Mega_can.jpg" target="_blank" rel="noopener noreferrer">DYVER</a>
        ,{' '}
        <a href="https://creativecommons.org/licenses/by-sa/4.0/" target="_blank" rel="noopener noreferrer">CC BY-SA 4.0</a>
        . Son d'ouverture de canette : Joseph SARDIN –{' '}
        <a href="https://lasonotheque.org/" target="_blank" rel="noopener noreferrer">LaSonotheque.org</a>.
      </p>
      <nav className="sv-legal-links" aria-label="Informations complémentaires">
        <a href="/confidentialite" onClick={e=>{e.preventDefault();choisirPage('confidentialite')}}><ShieldCheck size={14}/> Confidentialité &amp; mentions légales</a>
        <a href="mailto:contact@stackmonsters.fr"><Mail size={14}/> contact@stackmonsters.fr</a>
      </nav>
    </section>
  </div>
}

function ScanLineIcon() { return <span className="sv-scan-icon">⌗</span> }
