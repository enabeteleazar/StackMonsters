import { rattacherCachePrive, viderCachePrive } from './cachePrive'
import * as stockage from './stockage'
import { API_URL, CLE_JETON } from './config'
import type {
  Canette, EtatEchanges, FicheWiki, MessageEchange, MiseEnRelation, ModifFicheWiki, PropositionWiki, ReponseWiki,
  ResultatRechercheWiki, TriWiki, PublicationCommunaute, NotificationCommunaute,
} from './types'

/** Levée quand le service répond 401 : jeton absent ou refusé. */
export class NonAutorise extends Error {
  constructor() {
    super('Accès refusé')
  }
}

export class ErreurAPI extends Error {
  constructor(
    readonly status: number,
    readonly detail: string,
    /** Secondes avant de pouvoir réessayer (en-tête Retry-After d'une réponse 429). */
    readonly attente: number | null = null,
  ) {
    super(`${status} ${detail}`)
  }
}

function blobEnDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const lecteur = new FileReader()
    lecteur.onload = () => {
      if (typeof lecteur.result === 'string') resolve(lecteur.result)
      else reject(new Error('Impossible de lire la photo du Wiki'))
    }
    lecteur.onerror = () => reject(lecteur.error ?? new Error('Impossible de lire la photo du Wiki'))
    lecteur.readAsDataURL(blob)
  })
}

/** Remplace le jeton s'il a plus d'un jour ; sans effet hors ligne ou si le serveur le garde. */
export async function renouvelerJeton(): Promise<void> {
  try {
    const ancien = jeton.lire()
    const { token } = await api.renouveler()
    if (token) {
      jeton.ecrire(token)
      // Même compte : ses données hors ligne suivent le nouveau jeton (#38).
      await rattacherCachePrive(ancien, token)
    }
  } catch {
    /* l'ancien jeton reste valable ; nouvel essai à la prochaine ouverture */
  }
}

export const jeton = {
  lire: (): string => stockage.lire(CLE_JETON) ?? '',
  // Stockage indisponible : le jeton sera redemandé au prochain chargement.
  ecrire: (valeur: string) => void stockage.ecrire(CLE_JETON, valeur),
  /** Nouvelle session (connexion par code) : les données hors ligne d'une session précédente sont d'abord vidées. */
  ouvrir: async (valeur: string) => {
    await viderCachePrive()
    jeton.ecrire(valeur)
  },
  effacer: () => {
    stockage.effacer(CLE_JETON)
    // Verrouiller vide aussi les données privées hors ligne : la collection ne reste pas lisible (#38).
    // La coquille de l'appli (sans donnée personnelle) reste en cache pour l'ouverture hors ligne.
    void viderCachePrive()
  },
}

async function requete<T>(chemin: string, init?: RequestInit): Promise<T> {
  const r = await fetch(API_URL + chemin, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${jeton.lire()}`,
      ...(init?.headers ?? {}),
    },
  })
  if (r.status === 401) throw new NonAutorise()
  if (!r.ok) {
    const corps = await r.text().catch(() => '')
    let detail = corps.slice(0, 120)
    try {
      const json: { detail?: unknown } = JSON.parse(corps)
      if (typeof json.detail === 'string') detail = json.detail
    } catch {
      // Certaines erreurs de proxy ne renvoient pas de JSON.
    }
    const attente = Number(r.headers.get('Retry-After'))
    throw new ErreurAPI(r.status, detail, Number.isFinite(attente) && attente > 0 ? attente : null)
  }
  return r.status === 204 ? (undefined as T) : ((await r.json()) as T)
}

export const api = {
  liste: () => requete<Canette[]>('/cans'),
  communaute: () => requete<PublicationCommunaute[]>('/public/communaute'),
  etatLikeCommunaute: (userId: number, ean: string) =>
    requete<{ aime: boolean }>(`/communaute/${userId}/${encodeURIComponent(ean)}/like`),
  basculerLikeCommunaute: (userId: number, ean: string) =>
    requete<{ aime: boolean; aime_count: number }>(`/communaute/${userId}/${encodeURIComponent(ean)}/like`, { method: 'POST' }),
  notificationsCommunaute: () =>
    requete<{ notifications: NotificationCommunaute[]; non_lues: number }>('/communaute/notifications'),
  marquerNotificationsCommunauteLues: () =>
    requete<{ non_lues: number }>('/communaute/notifications/lues', { method: 'POST' }),
  communautePhoto: (userId: number, ean: string, version: string) => photoCommunauteLocale(userId, ean, version),
  communautePhotoBlob: (userId: number, ean: string, version: string) => photoCommunauteBlob(userId, ean, version),
  /** Échanges : notifications de mise en relation et conversations ouvertes (repère aussi les nouvelles paires). */
  echanges: () => requete<EtatEchanges>('/echanges'),
  /** « Échange » : demande (chercheur) ou acceptation (possesseur). */
  accepterEchange: (id: number) => requete<MiseEnRelation>(`/echanges/${id}/accepter`, { method: 'POST' }),
  annulerEchange: (id: number) => requete<MiseEnRelation>(`/echanges/${id}/annuler`, { method: 'POST' }),
  messages: (id: number, apres = 0) =>
    requete<MiseEnRelation & { messages: MessageEchange[] }>(`/echanges/${id}/messages?apres=${apres}`),
  envoyerMessage: (id: number, texte: string) =>
    requete<MessageEchange>(`/echanges/${id}/messages`, { method: 'POST', body: JSON.stringify({ texte }) }),
  /** « Valider l'échange » : appliqué (-1 / +1) quand les deux ont validé. */
  validerEchange: (id: number) => requete<MiseEnRelation>(`/echanges/${id}/valider`, { method: 'POST' }),
  /** Signale l'autre membre : la conversation se ferme et la paire n'est plus proposée. */
  signalerMembre: (id: number, motif: string, detail: string) =>
    requete<MiseEnRelation>(`/echanges/${id}/signaler`, { method: 'POST', body: JSON.stringify({ motif, detail }) }),
  /** Message d'accueil (#34) : pour un compte qui ne l'a pas encore vu, s'il est actif. */
  accueil: () => requete<{ accueil: { titre: string; texte: string } | null }>('/accueil'),
  accueilVu: () => requete<void>('/accueil/vu', { method: 'POST' }),
  /** Dernier message du propriétaire pas encore vu par ce compte. */
  annonce: () => requete<{ annonce: { id: number; titre: string; texte: string; cree: number } | null }>('/annonce'),
  annonceVue: (id: number) => requete<void>(`/annonce/${id}/vue`, { method: 'POST' }),
  /** Notifications système : clé publique, abonnement de l'appareil. */
  pushCle: () => requete<{ cle: string | null }>('/push/cle'),
  pushAbonner: (a: { endpoint: string; p256dh: string; auth: string }) =>
    requete<void>('/push/abonnement', { method: 'POST', body: JSON.stringify(a) }),
  pushDesabonner: (a: { endpoint: string; p256dh: string; auth: string }) =>
    requete<void>('/push/desabonnement', { method: 'POST', body: JSON.stringify(a) }),
  /** nouvelle : création seule (scan, SM-035) ; 409 si la canette est déjà dans la collection, rien n'est modifié. */
  enregistrer: (c: Canette, o: { nouvelle?: boolean } = {}) =>
    requete<Canette>(o.nouvelle ? '/cans?nouvelle=1' : '/cans', { method: 'PUT', body: JSON.stringify(c) }),
  /** attendu : quantité affichée quand l'utilisateur a décidé (SM-035) ; 409 si elle a changé, rien n'est compté. */
  ajuster: (ean: string, delta: number, attendu?: number) =>
    requete<Canette>(`/cans/${encodeURIComponent(ean)}/nb`, {
      method: 'PATCH',
      body: JSON.stringify(attendu === undefined ? { delta } : { delta, attendu }),
    }),
  /** Ajoute un exemplaire sans écraser les autres données ; la photo personnelle est facultative. */
  ajouterExemplaire: (ean: string, a: { attendu: number; ajout: string; pays_ajout: string; photo?: string }) =>
    requete<Canette>(`/cans/${encodeURIComponent(ean)}/ajout`, {
      method: 'PATCH',
      body: JSON.stringify(a),
    }),
  lire: (ean: string) => requete<Canette>(`/cans/${encodeURIComponent(ean)}`),
  /** Retire toutes les canettes de la collection ; renvoie leur nombre. */
  viderCollection: () =>
    requete<{ retirees: number }>('/cans', { method: 'DELETE', body: JSON.stringify({ confirmation: 'vider' }) }),
  supprimer: (ean: string) =>
    requete<void>(`/cans/${encodeURIComponent(ean)}`, { method: 'DELETE' }),
  demande: (email: string) =>
    requete<{ ok: boolean }>('/auth/demande', { method: 'POST', body: JSON.stringify({ email }) }),
  verification: (email: string, code: string) =>
    requete<{ token: string; email: string; suppression_prevue_le?: string | null }>('/auth/verification', {
      method: 'POST',
      body: JSON.stringify({ email, code }),
    }),
  /** suppression_prevue_le : compte en attente de suppression (#3), seul l'écran d'annulation est disponible. */
  moi: () =>
    requete<{
      email: string
      partage_doubles?: boolean
      partage_photos?: boolean
      nom_public?: string
      suppression_prevue_le?: string | null
      /** P-F-02 : ce que les Réglages affichent, sans /health ni /stats. */
      proprietaire?: boolean
      version?: string
      references?: number
    }>('/auth/moi'),
  /** Réglage du compte : partager ou non ses doubles (interrupteur général). */
  reglerPartageDoubles: (actif: boolean) =>
    requete<{ partage_doubles: boolean }>('/auth/partage-doubles', { method: 'PATCH', body: JSON.stringify({ echange: actif }) }),
  reglerCommunaute: (partage_photos: boolean, nom_public: string) =>
    requete<{ partage_photos: boolean; nom_public: string }>('/auth/communaute', { method: 'PATCH', body: JSON.stringify({ partage_photos, nom_public }) }),
  deconnexion: () => requete<void>('/auth/deconnexion', { method: 'POST' }),
  /** Révoque toutes les sessions du compte (tous les appareils), celle-ci comprise. */
  deconnexionPartout: () => requete<void>('/auth/deconnexion-partout', { method: 'POST' }),
  /** Rotation du jeton (au plus une fois par jour) : null si le jeton actuel reste valable. */
  renouveler: () => requete<{ token: string | null }>('/auth/renouveler', { method: 'POST' }),
  /** « confirmation » : l'adresse du compte, saisie par l'utilisateur ; vérifiée aussi par le serveur.
   * Programme l'effacement dans 30 jours (#3) et révoque toutes les sessions. */
  supprimerCompte: (confirmation: string) =>
    requete<{ suppression_prevue_le: string } | undefined>('/auth/compte', {
      method: 'DELETE',
      body: JSON.stringify({ confirmation }),
    }),
  /** Pendant le délai de grâce : annule la suppression programmée, le compte redevient actif. */
  annulerSuppression: () => requete<{ suppression_prevue_le: null }>('/auth/annuler-suppression', { method: 'POST' }),
  sante: () => requete<{ status: string; version: string; references: number }>('/health'),
  wiki: () => requete<ReponseWiki>('/wiki'),
  /** Fiche dont c'est le code principal ou secondaire (null si aucune) : le scan ne lit plus tout le catalogue. */
  wikiParCode: (code: string) => requete<{ fiche: FicheWiki | null }>(`/wiki/code/${encodeURIComponent(code)}`),
  /** Saveurs déjà connues dans le Wiki, les plus fréquentes d'abord (suggestions des formulaires). */
  wikiSaveurs: () => requete<string[]>('/wiki/saveurs'),
  /** Échanges : noter (ou ne plus noter) une canette du Wiki comme recherchée. */
  wikiChercher: (ean: string, cherche: boolean) =>
    requete<FicheWiki>(`/wiki/${encodeURIComponent(ean)}/recherche`, { method: cherche ? 'POST' : 'DELETE' }),
  /** Recherche paginée côté serveur dans le catalogue partagé. */
  wikiRecherche: (p: {
    q?: string
    categorie?: string
    region?: string
    tri?: TriWiki
    page?: number
    signalees?: boolean
    a_verifier?: boolean
    sans_categorie?: boolean
    variante?: string
    nouveautes?: boolean
    je_cherche?: boolean
    doubles?: boolean
    par_page?: number
    public?: boolean
  }) => {
    const params = new URLSearchParams()
    for (const [cle, valeur] of Object.entries(p)) if (valeur) params.set(cle, String(valeur))
    const publicMode = p.public === true
    params.delete('public')
    return requete<ResultatRechercheWiki>(`${publicMode ? '/public/wiki/recherche' : '/wiki/recherche'}?${params}`)
  },
  wikiModifier: (ean: string, f: ModifFicheWiki) =>
    requete<FicheWiki>(`/wiki/${encodeURIComponent(ean)}`, { method: 'PUT', body: JSON.stringify(f) }),
  wikiSupprimer: (ean: string) =>
    requete<void>(`/wiki/${encodeURIComponent(ean)}`, { method: 'DELETE' }),
  wikiPhotoRemplacer: (ean: string, photo: string) =>
    requete<FicheWiki>(`/wiki/${encodeURIComponent(ean)}/photo`, { method: 'PUT', body: JSON.stringify({ photo }) }),
  /** Donne le code-barres scanné à une fiche du Wiki qui n'avait qu'un code interne. */
  wikiAssocierCode: (eanInterne: string, ean: string) =>
    requete<FicheWiki>(`/wiki/${encodeURIComponent(eanInterne)}/code-barres`, {
      method: 'POST',
      body: JSON.stringify({ ean }),
    }),
  wikiRetirerCode: (ean: string, code: string) =>
    requete<FicheWiki>(`/wiki/${encodeURIComponent(ean)}/code-barres/${encodeURIComponent(code)}`, { method: 'DELETE' }),
  /** Propose une canette au catalogue : créée « à vérifier » (acceptée d'emblée pour le propriétaire). */
  wikiProposer: (p: PropositionWiki) =>
    requete<FicheWiki>('/wiki/propositions', { method: 'POST', body: JSON.stringify(p) }),
  /** Propriétaire : accepte ou refuse une fiche. */
  wikiModerer: (ean: string, decision: 'acceptee' | 'refusee', motif = '') =>
    requete<FicheWiki>(`/wiki/${encodeURIComponent(ean)}/moderation`, {
      method: 'POST',
      body: JSON.stringify({ decision, motif }),
    }),
  /** Signale une erreur sur une fiche ; le motif est transmis sans lien avec le compte. */
  wikiSignaler: (ean: string, motif: string) =>
    requete<{ ok: boolean }>(`/wiki/${encodeURIComponent(ean)}/signalement`, {
      method: 'POST',
      body: JSON.stringify({ motif }),
    }),
  /** Propriétaire : classe un signalement (corrigé ou rejeté) et récupère la fiche à jour. */
  wikiSignalementTraite: (id: number) =>
    requete<FicheWiki>(`/wiki/signalements/${id}/traite`, { method: 'POST' }),
  wikiPhotoRetirer: (ean: string) =>
    requete<FicheWiki>(`/wiki/${encodeURIComponent(ean)}/photo`, { method: 'DELETE' }),
  wikiPhoto: (ean: string, version: string) => photoLocale('wiki', ean, version),
  wikiPhotoPublique: (ean: string, version: string) => photoPubliqueLocale(ean, version),
  wikiPhotoData: (ean: string, version: string) => photoEnDataUrl('wiki', ean, version),
  photo: (ean: string, version: string) => photoLocale('cans', ean, version),
}

async function photoBlob(espace: 'wiki' | 'cans', ean: string, version: string): Promise<Blob> {
  const r = await fetch(`${API_URL}/${espace}/${encodeURIComponent(ean)}/photo?v=${encodeURIComponent(version)}`, {
    headers: { Authorization: `Bearer ${jeton.lire()}` },
  })
  if (r.status === 401) throw new NonAutorise()
  if (!r.ok) throw new ErreurAPI(r.status, 'photo indisponible')
  return r.blob()
}

/** Une <img> ne peut pas envoyer l'en-tête Authorization : on charge l'image puis on la sert par URL locale. */
const photoLocale = async (espace: 'wiki' | 'cans', ean: string, version: string): Promise<string> =>
  URL.createObjectURL(await photoBlob(espace, ean, version))

const photoEnDataUrl = async (espace: 'wiki' | 'cans', ean: string, version: string): Promise<string> =>
  blobEnDataUrl(await photoBlob(espace, ean, version))


async function photoCommunauteBlob(userId: number, ean: string, version: string): Promise<Blob> {
  const r = await fetch(`${API_URL}/public/communaute/${userId}/${encodeURIComponent(ean)}/photo?v=${encodeURIComponent(version)}`, { cache: 'no-store' })
  if (r.status === 401) throw new NonAutorise()
  if (!r.ok) throw new ErreurAPI(r.status, 'photo indisponible')
  return r.blob()
}

async function photoCommunauteLocale(userId: number, ean: string, version: string): Promise<string> {
  return URL.createObjectURL(await photoCommunauteBlob(userId, ean, version))
}

async function photoPubliqueLocale(ean: string, version: string): Promise<string> {
  const r = await fetch(`${API_URL}/public/wiki/${encodeURIComponent(ean)}/photo?v=${encodeURIComponent(version)}`)
  if (!r.ok) throw new ErreurAPI(r.status, 'photo indisponible')
  return URL.createObjectURL(await r.blob())
}
