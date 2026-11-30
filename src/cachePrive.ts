// Cache hors ligne des données privées (liste et photos de la collection), tenu par public/sw.js (#38).
// Le service worker range chaque réponse sous « adresse + ?sm-session=<empreinte du jeton> » : une autre session
// du même navigateur ne la retrouve jamais. Ce module, côté page, vide ce cache au changement de compte et le
// rattache au nouveau jeton quand le jeton tourne (même compte), pour que le hors ligne survive à la rotation.

/** Nom du cache privé : identique à PRIVE dans public/sw.js. */
export const CACHE_PRIVE = 'sm-prive'
/** Ancien cache commun à toutes les sessions (avant #38) : toujours supprimé avec le cache privé. */
const ANCIEN_CACHE = 'sm-donnees'
/** Paramètre ajouté à la clé par public/sw.js. */
export const PARAM_SESSION = 'sm-session'

const disponible = (): boolean => typeof caches !== 'undefined'

/** SHA-256 hexadécimal du jeton : même calcul que empreinte() dans public/sw.js. */
export async function empreinteJeton(valeur: string): Promise<string> {
  const octets = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(valeur)))
  return Array.from(octets, (o) => o.toString(16).padStart(2, '0')).join('')
}

/** Vide toutes les données privées gardées hors ligne (déconnexion, session refusée, nouveau compte). */
export async function viderCachePrive(): Promise<void> {
  if (!disponible()) return
  try {
    await Promise.all([caches.delete(CACHE_PRIVE), caches.delete(ANCIEN_CACHE)])
  } catch {
    /* stockage bloqué : rien n'a pu y être écrit non plus */
  }
}

/**
 * Rotation du jeton (même compte) : les entrées de l'ancien jeton passent sous le nouveau, et toute entrée qui
 * n'appartient pas au nouveau jeton est supprimée. Ne lit jamais le contenu des réponses.
 */
export async function rattacherCachePrive(ancien: string, nouveau: string): Promise<void> {
  if (!disponible() || !nouveau) return
  try {
    const [hAncien, hNouveau] = await Promise.all([ancien ? empreinteJeton(ancien) : '', empreinteJeton(nouveau)])
    const cache = await caches.open(CACHE_PRIVE)
    for (const req of await cache.keys()) {
      const u = new URL(req.url)
      const h = u.searchParams.get(PARAM_SESSION)
      if (h === hNouveau) continue
      if (hAncien && h === hAncien) {
        u.searchParams.set(PARAM_SESSION, hNouveau)
        const res = await cache.match(req, { ignoreVary: true })
        // Une réponse déjà obtenue avec le nouveau jeton est plus récente : elle n'est pas écrasée.
        if (res && !(await cache.match(u.toString(), { ignoreVary: true }))) await cache.put(u.toString(), res)
      }
      await cache.delete(req, { ignoreVary: true })
    }
    await caches.delete(ANCIEN_CACHE)
  } catch {
    /* au pire, le hors ligne attend la prochaine lecture en ligne */
  }
}
