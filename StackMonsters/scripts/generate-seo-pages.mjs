import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'

const root = process.cwd()
const dist = resolve(root, 'dist')
const data = JSON.parse(readFileSync(resolve(root, 'src/data/informations-legales.json'), 'utf8'))
const template = readFileSync(join(dist, 'index.html'), 'utf8')
const siteRoot = data.site.url.endsWith('/') ? data.site.url.slice(0, -1) : data.site.url

function escapeHtml(value) {
  return String(value).replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
}

function replaceOne(html, pattern, replacement, label) {
  const matches = html.match(pattern)
  if (!matches || matches.length !== 1) {
    throw new Error('SEO prerender: balise ' + label + ' absente ou présente plusieurs fois.')
  }
  return html.replace(pattern, replacement)
}

for (const page of data.seo.pages) {
  const canonical = siteRoot + page.path
  let html = template
  html = replaceOne(html, /<title>[^<]*<\/title>/, '<title>' + escapeHtml(page.title) + '</title>', 'title')
  html = replaceOne(html, /<meta name="description" content="[^"]*">/, '<meta name="description" content="' + escapeHtml(page.description) + '">', 'description')
  html = replaceOne(html, /<link rel="canonical" href="[^"]*">/, '<link rel="canonical" href="' + escapeHtml(canonical) + '">', 'canonical')
  html = replaceOne(html, /<meta property="og:title" content="[^"]*">/, '<meta property="og:title" content="' + escapeHtml(page.title) + '">', 'og:title')
  html = replaceOne(html, /<meta property="og:description" content="[^"]*">/, '<meta property="og:description" content="' + escapeHtml(page.ogDescription) + '">', 'og:description')
  html = replaceOne(html, /<meta property="og:url" content="[^"]*">/, '<meta property="og:url" content="' + escapeHtml(canonical) + '">', 'og:url')
  html = replaceOne(html, /<meta name="twitter:title" content="[^"]*">/, '<meta name="twitter:title" content="' + escapeHtml(page.title) + '">', 'twitter:title')
  html = replaceOne(html, /<meta name="twitter:description" content="[^"]*">/, '<meta name="twitter:description" content="' + escapeHtml(page.description) + '">', 'twitter:description')

  const output = page.path === '/' ? join(dist, 'index.html') : join(dist, page.path.slice(1), 'index.html')
  mkdirSync(dirname(output), { recursive: true })
  writeFileSync(output, html)
  console.log('SEO statique généré : ' + page.path)
}
