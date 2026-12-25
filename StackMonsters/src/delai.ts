/**
 * Appelle `appel` jusqu'à `essais` fois, avec une pause qui double après chaque échec (2 s, puis 4 s par défaut).
 * Rejette avec la dernière erreur, ou tout de suite si `abandonner(erreur)` est vrai (session refusée, par exemple).
 */
export async function reessayer<T>(
  appel: () => Promise<T>,
  { essais = 3, pause = 2000, abandonner = () => false }: { essais?: number; pause?: number; abandonner?: (e: unknown) => boolean } = {},
): Promise<T> {
  for (let i = 1; ; i++) {
    try {
      return await appel()
    } catch (e) {
      if (i >= essais || abandonner(e)) throw e
      await new Promise((r) => setTimeout(r, pause * 2 ** (i - 1)))
    }
  }
}

/**
 * Résultat de la promesse, ou `secours` si elle n'a pas répondu dans le délai (ou a échoué) : pour qu'un appel lent
 * ne bloque pas l'interface (message d'accueil, #34 : au-delà de 3 s, on continue sans).
 */
export function avecDelai<T, S>(promesse: Promise<T>, ms: number, secours: S): Promise<T | S> {
  return new Promise((resoudre) => {
    const minuterie = setTimeout(() => resoudre(secours), ms)
    promesse.then(
      (valeur) => {
        clearTimeout(minuterie)
        resoudre(valeur)
      },
      () => {
        clearTimeout(minuterie)
        resoudre(secours)
      },
    )
  })
}
