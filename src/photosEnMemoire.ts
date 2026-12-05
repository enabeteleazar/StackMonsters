// Photos déjà chargées (URL d'objet locales, clé : source + EAN + version), pour ne pas les retélécharger à chaque
// affichage. Le nombre gardé est borné (P-F-09) : parcourir un grand Wiki n'accumule plus les images en mémoire.
// Les moins récemment utilisées sont libérées d'abord, jamais une photo encore affichée par une vignette.

type Entree = { url: string; vignettes: number }

export class PhotosEnMemoire {
  // L'ordre d'insertion d'une Map sert d'ordre d'usage : la plus ancienne en tête.
  private readonly entrees = new Map<string, Entree>()

  constructor(
    private readonly maximum = 200,
    private readonly liberer: (url: string) => void = (url) => URL.revokeObjectURL(url),
  ) {}

  get taille(): number {
    return this.entrees.size
  }

  /** URL gardée pour cette clé (marquée comme récemment utilisée), ou undefined. */
  lire(cle: string): string | undefined {
    const e = this.entrees.get(cle)
    if (!e) return undefined
    this.entrees.delete(cle)
    this.entrees.set(cle, e)
    return e.url
  }

  /** Garde l'URL d'une photo qui vient d'être chargée ; renvoie celle à afficher (la première si deux vignettes ont
   * chargé la même photo en même temps : la seconde URL est alors libérée aussitôt). « retenue » : la vignette qui
   * l'a chargée l'affiche (comme retenir), sans risquer d'être libérée entre les deux appels. */
  ranger(cle: string, url: string, retenue = false): string {
    const deja = this.lire(cle)
    if (deja !== undefined) {
      if (deja !== url) this.liberer(url)
      if (retenue) this.retenir(cle)
      return deja
    }
    this.entrees.set(cle, { url, vignettes: retenue ? 1 : 0 })
    this.elaguer()
    return url
  }

  /** Une vignette affiche cette photo : elle ne sera pas libérée tant que la vignette ne l'a pas relâchée. */
  retenir(cle: string): void {
    const e = this.entrees.get(cle)
    if (e) e.vignettes++
  }

  relacher(cle: string): void {
    const e = this.entrees.get(cle)
    if (e && e.vignettes > 0) e.vignettes--
    this.elaguer()
  }

  /** Déconnexion : tout est libéré, même ce qui est affiché (l'écran change). */
  vider(): void {
    this.entrees.forEach((e) => this.liberer(e.url))
    this.entrees.clear()
  }

  private elaguer(): void {
    for (const [cle, e] of this.entrees) {
      if (this.entrees.size <= this.maximum) return
      if (e.vignettes === 0) {
        this.liberer(e.url)
        this.entrees.delete(cle)
      }
    }
  }
}
